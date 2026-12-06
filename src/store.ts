import Database from "better-sqlite3";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { AnalyzedAnswer } from "./analyze.ts";
import type { Study } from "./config.ts";
import type { RunMeta } from "./recording.ts";

const SCHEMA = `
CREATE TABLE runs (
  id TEXT PRIMARY KEY, study_id TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL, samples INTEGER NOT NULL, cost_usd REAL NOT NULL, max_usd REAL NOT NULL
);
CREATE TABLE prompts (
  study_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, country TEXT,
  PRIMARY KEY (study_id, id)
);
CREATE TABLE answers (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), engine TEXT NOT NULL, model TEXT NOT NULL,
  prompt_id TEXT NOT NULL, prompt_kind TEXT NOT NULL, sample INTEGER NOT NULL, started_at TEXT NOT NULL,
  text TEXT NOT NULL, error TEXT, stop_reason TEXT, ms INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL, searches INTEGER NOT NULL, cost_usd REAL,
  graded INTEGER NOT NULL, grade_cost_usd REAL NOT NULL
);
CREATE TABLE mentions (
  answer_id TEXT NOT NULL REFERENCES answers(id), brand TEXT NOT NULL, position INTEGER NOT NULL,
  unprompted_position INTEGER, count INTEGER NOT NULL, in_prompt INTEGER NOT NULL,
  sentiment TEXT, sentiment_verified INTEGER NOT NULL, label_check TEXT, quote TEXT,
  PRIMARY KEY (answer_id, brand)
);
CREATE TABLE citations (
  answer_id TEXT NOT NULL REFERENCES answers(id), seq INTEGER NOT NULL, url TEXT NOT NULL,
  domain TEXT NOT NULL, title TEXT, cited_text TEXT, PRIMARY KEY (answer_id, seq)
);
CREATE TABLE sources (
  answer_id TEXT NOT NULL REFERENCES answers(id), seq INTEGER NOT NULL, url TEXT NOT NULL,
  domain TEXT NOT NULL, title TEXT, PRIMARY KEY (answer_id, seq)
);
CREATE TABLE searches (answer_id TEXT NOT NULL REFERENCES answers(id), seq INTEGER NOT NULL, query TEXT NOT NULL);
CREATE TABLE untracked (answer_id TEXT NOT NULL REFERENCES answers(id), name TEXT NOT NULL);
-- The dashboard's share of voice, in SQL: only answers to questions that don't name the brand count.
CREATE VIEW share_of_voice AS
  SELECT a.engine, m.brand,
         sum(m.in_prompt = 0) AS named_when_not_asked,
         round(1.0 * sum(m.in_prompt = 0) / sum(sum(m.in_prompt = 0)) OVER (PARTITION BY a.engine), 4)
           AS share_of_voice,
         round(avg(m.unprompted_position), 2) AS avg_position,
         count(*) AS named_in_any_answer
  FROM mentions m JOIN answers a ON a.id = m.answer_id
  GROUP BY a.engine, m.brand;
`;

/** Rebuild the database from scratch: the recordings are the source of truth, the database is an index. */
export function writeDatabase(file: string, study: Study, runs: RunMeta[], answers: AnalyzedAnswer[]): void {
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const db = new Database(file);
  try {
    db.pragma("journal_mode = DELETE");
    db.exec(SCHEMA);
    const tx = db.transaction(() => {
      const run = db.prepare(
        "INSERT INTO runs VALUES (@id, @study_id, @started_at, @finished_at, @status, @samples, @cost_usd, @max_usd)",
      );
      for (const r of runs)
        run.run({
          id: r.id,
          study_id: r.study_id,
          started_at: r.started_at,
          finished_at: r.finished_at,
          status: r.status,
          samples: r.samples,
          cost_usd: r.cost_usd,
          max_usd: r.max_usd,
        });
      const prompt = db.prepare("INSERT INTO prompts VALUES (?, ?, ?, ?, ?)");
      for (const p of study.prompts) prompt.run(study.id, p.id, p.kind, p.text, p.location?.country ?? null);
      const ans =
        db.prepare(`INSERT INTO answers VALUES (@id, @run_id, @engine, @model, @prompt_id, @prompt_kind, @sample,
        @started_at, @text, @error, @stop_reason, @ms, @input_tokens, @output_tokens, @cache_read_tokens,
        @cache_write_tokens, @searches, @cost_usd, @graded, @grade_cost_usd)`);
      const men = db.prepare("INSERT INTO mentions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const cit = db.prepare("INSERT INTO citations VALUES (?, ?, ?, ?, ?, ?)");
      const src = db.prepare("INSERT INTO sources VALUES (?, ?, ?, ?, ?)");
      const sq = db.prepare("INSERT INTO searches VALUES (?, ?, ?)");
      const un = db.prepare("INSERT INTO untracked VALUES (?, ?)");
      for (const a of answers) {
        ans.run({
          id: a.id,
          run_id: a.runId,
          engine: a.engine,
          model: a.model,
          prompt_id: a.promptId,
          prompt_kind: a.promptKind,
          sample: a.sample,
          started_at: a.startedAt,
          text: a.text,
          error: a.error,
          stop_reason: a.stopReason,
          ms: a.ms,
          input_tokens: a.usage.inputTokens,
          output_tokens: a.usage.outputTokens,
          cache_read_tokens: a.usage.cacheReadTokens,
          cache_write_tokens: a.usage.cacheWriteTokens,
          searches: a.usage.searches,
          cost_usd: a.usage.costUsd,
          graded: a.graded ? 1 : 0,
          grade_cost_usd: a.gradeCostUsd,
        });
        for (const b of a.brands)
          men.run(
            a.id,
            b.brand,
            b.position,
            b.unpromptedPosition,
            b.count,
            b.inPrompt ? 1 : 0,
            b.sentiment,
            b.sentimentVerified ? 1 : 0,
            b.labelCheck,
            b.quote,
          );
        a.citations.forEach((c, i) =>
          cit.run(a.id, i, c.url, c.domain, c.title ?? null, c.citedText ?? null),
        );
        a.sources.forEach((s, i) => src.run(a.id, i, s.url, s.domain, s.title ?? null));
        a.searches.forEach((q, i) => sq.run(a.id, i, q));
        for (const n of a.untracked) un.run(a.id, n);
      }
    });
    tx();
  } finally {
    db.close();
  }
}

export function openReadOnly(file: string): Database.Database {
  return new Database(file, { readonly: true, fileMustExist: true });
}
