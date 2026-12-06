import type Anthropic from "@anthropic-ai/sdk";
import { join } from "node:path";
import type { EngineId, EngineSettings, Prompt, Study } from "./config.ts";
import { makeEngine as defaultMakeEngine } from "./engines/index.ts";
import type { Engine } from "./engines/types.ts";
import { gradeAnswer, GRADER_MODEL, GRADER_VERSION, parseGrade } from "./grade.ts";
import {
  appendAnswer,
  appendGrade,
  loadRun,
  startRun,
  writeMeta,
  type AnswerRecord,
  type RunMeta,
} from "./recording.ts";
import { parseExchanges } from "./engines/index.ts";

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

export function runId(d: Date): string {
  return d.toISOString().slice(0, 16).replace(/:/g, "").replace("T", "-") + "z";
}

/**
 * Ask every question `samples` times on every engine and record each answer as it lands.
 * Work goes sample by sample (all questions once, then all again), so a run stopped by its spending
 * cap still covers every question. Before each request the cap is checked against what has been spent
 * plus a worst case for everything in flight.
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

  let spent = 0;
  let reserved = 0;
  const completed = await pool(tasks, opts.concurrency ?? 4, async ({ engine, prompt, sample }) => {
    if (spent + reserved + engine.worstCaseUsd > opts.maxUsd) {
      log(`stopping: $${spent.toFixed(2)} spent, the next answer could pass the $${opts.maxUsd} cap`);
      return false;
    }
    reserved += engine.worstCaseUsd;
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
      const cost = answer.usage.costUsd ?? engine.worstCaseUsd;
      spent += cost;
      meta.cost_usd = spent;
      log(`${engine.id} ${prompt.id} #${sample}: ${answer.usage.searches} searches, $${cost.toFixed(4)}`);
    } catch (e) {
      rec.error = (e as Error).message;
      meta.errors++;
      log(`${engine.id} ${prompt.id} #${sample}: ERROR ${rec.error}`);
    } finally {
      reserved -= engine.worstCaseUsd;
    }
    appendAnswer(dir, rec);
    meta.answers++;
    writeMeta(dir, meta);
    return true;
  });

  meta.status = completed ? "complete" : "stopped_at_cap";
  meta.finished_at = now().toISOString();
  meta.cost_usd = Math.round(spent * 1e6) / 1e6;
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
  let spent = 0;
  let graded = 0;
  await pool(todo, opts.concurrency ?? 4, async (rec) => {
    if (spent + 0.01 > opts.maxUsd) return false;
    const answer = parseExchanges(rec.engine, rec.exchanges);
    const prompt = prompts.get(rec.prompt_id);
    if (!prompt || !answer.text) return true;
    try {
      const exchange = await gradeAnswer(prompt.text, answer.text, opts.client);
      const { costUsd } = parseGrade(exchange);
      spent += costUsd ?? 0.01;
      appendGrade(dir, {
        answer_id: rec.id,
        grader: `${GRADER_MODEL}/${GRADER_VERSION}`,
        graded_at: new Date().toISOString(),
        exchange,
      });
      graded++;
    } catch (e) {
      log(`grade ${rec.id}: ERROR ${(e as Error).message}`);
    }
    return true;
  });
  log(`graded ${graded} answers for $${spent.toFixed(4)}`);
  return { graded, costUsd: spent };
}
