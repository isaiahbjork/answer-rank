import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineId } from "./config.ts";
import type { Exchange } from "./engines/types.ts";

/**
 * A recording is a folder per run: run.json (what was run, when, totals), study.yaml (the study as it
 * was run) and answers.jsonl (one line per answer, every HTTP exchange it took). grades.jsonl holds the
 * sentiment grader's exchanges. Response bodies are kept as returned, minus opaque encrypted blobs
 * (search-result page contents, citation indexes, thinking signatures) that only matter when sending
 * a turn back to the API. Credentials travel in headers, and headers are never written.
 */

export interface AnswerRecord {
  id: string;
  engine: EngineId;
  model: string;
  prompt_id: string;
  sample: number;
  started_at: string;
  exchanges: Exchange[];
  error?: string;
}

export interface GradeRecord {
  answer_id: string;
  grader: string;
  graded_at: string;
  exchange: Exchange;
}

export interface RunMeta {
  id: string;
  study_id: string;
  started_at: string;
  finished_at: string | null;
  engines: Partial<Record<EngineId, string>>;
  samples: number;
  status: "complete" | "stopped_at_cap" | "stopped_on_error" | "running";
  answers: number;
  errors: number;
  cost_usd: number;
  max_usd: number;
}

const OPAQUE = /^(encrypted_[a-z_]+|signature)$/;

export function stripOpaque<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripOpaque) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (!OPAQUE.test(k)) out[k] = stripOpaque(v);
    return out as T;
  }
  return value;
}

export function runDir(studyDir: string, runId: string): string {
  return join(studyDir, runId);
}

export function startRun(dir: string, meta: RunMeta, studyYaml: string): void {
  if (existsSync(dir)) throw new Error(`${dir} already exists: a run with this id was recorded already`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "study.yaml"), studyYaml);
  writeMeta(dir, meta);
}

export function writeMeta(dir: string, meta: RunMeta): void {
  writeFileSync(join(dir, "run.json"), JSON.stringify(meta, null, 2) + "\n");
}

export function appendAnswer(dir: string, rec: AnswerRecord): void {
  appendFileSync(join(dir, "answers.jsonl"), JSON.stringify(stripOpaque(rec)) + "\n");
}

export function appendGrade(dir: string, rec: GradeRecord): void {
  appendFileSync(join(dir, "grades.jsonl"), JSON.stringify(stripOpaque(rec)) + "\n");
}

function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l, i) => {
      try {
        return JSON.parse(l) as T;
      } catch {
        throw new Error(`${file}:${i + 1} is not valid JSON`);
      }
    });
}

export interface LoadedRun {
  dir: string;
  meta: RunMeta;
  studyYaml: string;
  answers: AnswerRecord[];
  grades: GradeRecord[];
}

export function loadRun(dir: string): LoadedRun {
  const metaFile = join(dir, "run.json");
  if (!existsSync(metaFile)) throw new Error(`${dir} is not a recorded run (no run.json)`);
  return {
    dir,
    meta: JSON.parse(readFileSync(metaFile, "utf8")) as RunMeta,
    studyYaml: readFileSync(join(dir, "study.yaml"), "utf8"),
    answers: readJsonl<AnswerRecord>(join(dir, "answers.jsonl")),
    grades: readJsonl<GradeRecord>(join(dir, "grades.jsonl")),
  };
}

/** A study folder holds one sub-folder per run; runs come back oldest first. */
export function loadRuns(studyDir: string): LoadedRun[] {
  if (existsSync(join(studyDir, "run.json"))) return [loadRun(studyDir)];
  if (!existsSync(studyDir)) throw new Error(`no recordings at ${studyDir}`);
  const runs = readdirSync(studyDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(studyDir, d.name, "run.json")))
    .map((d) => loadRun(join(studyDir, d.name)))
    .sort((a, b) => a.meta.started_at.localeCompare(b.meta.started_at));
  if (runs.length === 0) throw new Error(`no recorded runs under ${studyDir}`);
  return runs;
}
