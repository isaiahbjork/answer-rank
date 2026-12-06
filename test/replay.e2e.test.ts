import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { loadStudy } from "../src/config.ts";
import { normalize } from "../src/grade.ts";
import { loadRuns } from "../src/recording.ts";
import { replay } from "../src/replay.ts";

/**
 * The recorded run, replayed with no network and no key. The headline numbers are pinned in
 * baseline/espresso-grinders.json, so any change to matching, parsing or the rollup that moves a
 * number shows up as a diff (update it on purpose with `npx vitest run -u`).
 */
const study = loadStudy("studies/espresso-grinders.yaml");
const dir = "recordings/espresso-grinders";

describe("the recorded Claude run", () => {
  const db = join(tmpdir(), `answer-rank-${process.pid}.db`);
  const r = replay(study, dir, db);

  it("is complete: every question, every sample, no errors, every answer graded", () => {
    expect(r.runs).toHaveLength(1);
    expect(r.answers).toHaveLength(study.prompts.length * study.samples);
    expect(r.rollup.errors).toBe(0);
    expect(r.rollup.graded).toBe(r.answers.length);
    expect(r.answers.every((a) => a.model === "claude-sonnet-5-5")).toBe(true);
  });

  it("re-scores to the pinned numbers", async () => {
    const summary = {
      answers: r.rollup.answers,
      costUsd: Number(r.rollup.costUsd.toFixed(4)),
      gradeCostUsd: Number(r.rollup.gradeCostUsd.toFixed(4)),
      searches: r.rollup.searches,
      brands: r.rollup.brands
        .filter((b) => b.mentioned > 0)
        .map((b) => ({
          brand: b.brand,
          mentioned: b.mentioned,
          unprompted: `${b.unpromptedMentioned}/${b.unpromptedAnswers}`,
          share: Number(b.shareOfVoice.toFixed(4)),
          firstRate: Number(b.firstRate.toFixed(4)),
          positive: b.sentiment.positive,
        })),
      firstPicks: Object.fromEntries(r.rollup.prompts.map((p) => [p.promptId, p.topPicks.join(", ")])),
      topDomains: r.rollup.domains
        .slice(0, 10)
        .map((d) => `${d.domain} ${d.citedAnswers}/${d.retrievedAnswers}`),
    };
    await expect(JSON.stringify(summary, null, 2) + "\n").toMatchFileSnapshot(
      "baseline/espresso-grinders.json",
    );
  });

  it("every sentiment label quotes a sentence that is in its answer", () => {
    for (const a of r.answers)
      for (const b of a.brands.filter((x) => x.sentimentVerified))
        expect(normalize(a.text)).toContain(normalize(b.quote!));
  });

  it("writes a SQLite file that answers share-of-voice questions in SQL", () => {
    expect(existsSync(db)).toBe(true);
    const conn = new Database(db, { readonly: true });
    const rows = conn
      .prepare(
        "SELECT brand, answers_mentioning FROM share_of_voice WHERE engine = 'claude' ORDER BY answers_mentioning DESC LIMIT 3",
      )
      .all() as Array<{ brand: string; answers_mentioning: number }>;
    const fromRollup = r.rollup.brands
      .filter((b) => b.engine === "claude")
      .sort((a, b) => b.mentioned - a.mentioned)
      .slice(0, 3)
      .map((b) => b.mentioned);
    expect(rows.map((x) => x.answers_mentioning)).toEqual(fromRollup);
    conn.close();
    rmSync(db, { force: true });
  });

  it("holds no credentials and none of the opaque encrypted blobs", () => {
    for (const run of loadRuns(dir)) {
      const raw =
        readFileSync(join(run.dir, "answers.jsonl"), "utf8") +
        readFileSync(join(run.dir, "grades.jsonl"), "utf8");
      expect(raw).not.toMatch(/sk-ant-|x-api-key|authorization|encrypted_content|encrypted_index/i);
    }
  });

  it("refuses to re-score answers against a reworded question", () => {
    const changed = {
      ...study,
      prompts: study.prompts.map((p, i) => (i === 0 ? { ...p, text: p.text + " Be brief." } : p)),
    };
    expect(() => replay(changed, dir)).toThrow(/give the new wording a new id/);
  });
});
