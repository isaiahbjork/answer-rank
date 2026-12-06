import type Anthropic from "@anthropic-ai/sdk";
import { join } from "node:path";
import type { EngineId, EngineSettings, Prompt, Study } from "./config.ts";
import { makeEngine as defaultMakeEngine } from "./engines/index.ts";
import { EngineError, type Engine } from "./engines/types.ts";
import { gradeAnswer, GRADER_MODEL, GRADER_VERSION, gradeWorstCaseUsd, parseGrade } from "./grade.ts";
import {
  appendAnswer,
  appendGrade,
  loadRun,
  startRun,
  writeMeta,
  type AnswerRecord,
  type RunMeta,
} from "./recording.ts";
import { parseExchanges, unfinished } from "./engines/index.ts";

export interface RunOptions {
  engines: EngineId[];
  samples?: number;
  maxUsd: number;
  /** recordings/<study-id>; the run gets its own folder inside. */
  outRoot: string;
  concurrency?: number;
  prompts?: string[];
  makeEngine?: (id: EngineId, settings: EngineSettings) => Engine;
  log?: (line: string) => void;
  now?: () => Date;
}

/** A pool that runs `work` over `items` with at most `n` in flight, stopping when `work` returns false. */
async function pool<T>(items: T[], n: number, work: (item: T) => Promise<boolean>): Promise<boolean> {
  let next = 0;
  let stopped = false;
  async function worker() {
    while (!stopped && next < items.length) {
      const item = items[next++]!;
      if (!(await work(item))) stopped = true;
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return !stopped;
}

/** 2026-12-06T19:44:07Z -> 2026-12-06-194407z */
export function runId(d: Date): string {
  return d.toISOString().slice(0, 19).replace(/:/g, "").replace("T", "-") + "z";
}

/**
 * A spending budget shared by concurrent requests. Each request reserves its worst-case estimate before
 * it starts and settles at what it actually cost. When the reservations in flight leave no room, the next
 * request waits for one to settle; when even the spend so far leaves no room, the run stops.
 */
class Budget {
  spent = 0;
  private reserved = 0;
  private waiters: Array<() => void> = [];
  readonly cap: number;
  constructor(cap: number) {
    this.cap = cap;
  }

  /** Resolves true once `usd` fits, or false if it never can. */
  async reserve(usd: number): Promise<boolean> {
    for (;;) {
      if (this.spent + usd > this.cap) return false;
      if (this.spent + this.reserved + usd <= this.cap) {
        this.reserved += usd;
        return true;
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  settle(reservedUsd: number, actualUsd: number): void {
    this.reserved -= reservedUsd;
    this.spent += actualUsd;
    for (const wake of this.waiters.splice(0)) wake();
  }
}

/**
 * Ask every question `samples` times on every engine and record each answer as it lands.
 * Work goes sample by sample (all questions once, then all again), so a run stopped by its spending
 * cap still covers every question. Each request reserves its engine's worst-case estimate against the
 * cap before it starts (see Budget). A bad key, missing access or an unknown model stops the run at
 * the first answer instead of failing every one.
 */
export async function runStudy(study: Study, studyYaml: string, opts: RunOptions): Promise<RunMeta> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => new Date());
  const make = opts.makeEngine ?? defaultMakeEngine;
  const samples = opts.samples ?? study.samples;
  const engines: Engine[] = opts.engines.map((id) => {
    const settings = study.engines[id];
    if (!settings) throw new Error(`the study has no settings for engine "${id}" (add it under engines:)`);
    return make(id, settings);
  });
  const prompts: Prompt[] = opts.prompts
    ? opts.prompts.map((id) => {
        const p = study.prompts.find((x) => x.id === id);
        if (!p) throw new Error(`no prompt "${id}" in the study`);
        return p;
      })
    : study.prompts;

  // A missing key fails here, before anything is recorded.
  for (const engine of engines) engine.ready?.();

  const started = now();
  const meta: RunMeta = {
    id: runId(started),
    study_id: study.id,
    started_at: started.toISOString(),
    finished_at: null,
    engines: Object.fromEntries(engines.map((e) => [e.id, e.model])),
    samples,
    status: "running",
    answers: 0,
    errors: 0,
    cost_usd: 0,
    max_usd: opts.maxUsd,
  };
  const dir = join(opts.outRoot, meta.id);
  startRun(dir, meta, studyYaml);
  log(
    `run ${meta.id}: ${prompts.length} questions x ${samples} samples x ${engines.length} engine(s), cap $${opts.maxUsd}`,
  );

  const tasks: Array<{ engine: Engine; prompt: Prompt; sample: number }> = [];
  for (let s = 1; s <= samples; s++)
    for (const prompt of prompts) for (const engine of engines) tasks.push({ engine, prompt, sample: s });

  const budget = new Budget(opts.maxUsd);
  let stop: RunMeta["status"] | null = null;
  const completed = await pool(tasks, opts.concurrency ?? 4, async ({ engine, prompt, sample }) => {
    if (stop) return false;
    if (!(await budget.reserve(engine.worstCaseUsd))) {
      stop ??= "stopped_at_cap";
      log(
        `stopping: $${budget.spent.toFixed(2)} spent, and the next answer is estimated at up to $${engine.worstCaseUsd.toFixed(2)} (cap $${opts.maxUsd})`,
      );
      return false;
    }
    if (stop) {
      budget.settle(engine.worstCaseUsd, 0);
      return false;
    }
    let cost = 0;
    const rec: AnswerRecord = {
      id: `${meta.id}/${engine.id}/${prompt.id}/${sample}`,
      engine: engine.id,
      model: engine.model,
      prompt_id: prompt.id,
      sample,
      started_at: now().toISOString(),
      exchanges: [],
    };
    try {
      rec.exchanges = await engine.ask(prompt);
      const answer = parseExchanges(engine.id, rec.exchanges);
      // Engines with no price table count at their estimate, so the cap still holds.
      cost = answer.usage.costUsd ?? engine.worstCaseUsd;
      log(`${engine.id} ${prompt.id} #${sample}: ${answer.usage.searches} searches, $${cost.toFixed(4)}`);
    } catch (e) {
      rec.error = (e as Error).message;
      if (e instanceof EngineError && e.exchanges.length) {
        rec.exchanges = e.exchanges;
        cost = parseExchanges(engine.id, e.exchanges).usage.costUsd ?? engine.worstCaseUsd;
      }
      meta.errors++;
      log(`${engine.id} ${prompt.id} #${sample}: ERROR ${rec.error}`);
      if (e instanceof EngineError && e.fatal) {
        stop ??= "stopped_on_error";
        log(`stopping: ${engine.id} will fail the same way on every request`);
      }
    } finally {
      budget.settle(engine.worstCaseUsd, cost);
      meta.cost_usd = budget.spent;
    }
    appendAnswer(dir, rec);
    meta.answers++;
    writeMeta(dir, meta);
    return !stop;
  });

  meta.status = completed && !stop ? "complete" : (stop ?? "stopped_at_cap");
  meta.finished_at = now().toISOString();
  meta.cost_usd = Math.round(budget.spent * 1e6) / 1e6;
  writeMeta(dir, meta);
  log(
    `run ${meta.id} ${meta.status}: ${meta.answers} answers, ${meta.errors} errors, $${meta.cost_usd.toFixed(4)}`,
  );
  return meta;
}

/** Grade every answer in a run that has no grade yet. Recorded like the answers, so replays need no key. */
export async function gradeRun(
  dir: string,
  study: Study,
  opts: { maxUsd: number; client?: Anthropic; concurrency?: number; log?: (line: string) => void },
): Promise<{ graded: number; costUsd: number }> {
  const log = opts.log ?? (() => {});
  const run = loadRun(dir);
  const done = new Set(run.grades.map((g) => g.answer_id));
  const todo = run.answers.filter((a) => !a.error && a.exchanges.length && !done.has(a.id));
  const prompts = new Map(study.prompts.map((p) => [p.id, p]));
  const budget = new Budget(opts.maxUsd);
  let graded = 0;
  await pool(todo, opts.concurrency ?? 4, async (rec) => {
    const answer = parseExchanges(rec.engine, rec.exchanges);
    const prompt = prompts.get(rec.prompt_id);
    if (!prompt || unfinished(rec.engine, answer)) return true;
    const estimate = gradeWorstCaseUsd(prompt.text, answer.text);
    if (!(await budget.reserve(estimate))) {
      log(`stopping grading: $${budget.spent.toFixed(4)} spent of $${opts.maxUsd}`);
      return false;
    }
    let cost = 0;
    try {
      const exchange = await gradeAnswer(prompt.text, answer.text, opts.client);
      cost = parseGrade(exchange).costUsd ?? estimate;
      appendGrade(dir, {
        answer_id: rec.id,
        grader: `${GRADER_MODEL}/${GRADER_VERSION}`,
        graded_at: new Date().toISOString(),
        exchange,
      });
      graded++;
    } catch (e) {
      log(`grade ${rec.id}: ERROR ${(e as Error).message}`);
    } finally {
      budget.settle(estimate, cost);
    }
    return true;
  });
  log(`graded ${graded} answers for $${budget.spent.toFixed(4)}`);
  return { graded, costUsd: budget.spent };
}
