import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaude } from "../src/engines/claude.ts";
import { EngineError, type Engine, type Exchange } from "../src/engines/types.ts";
import { loadRuns } from "../src/recording.ts";
import { runStudy } from "../src/run.ts";
import { fixture, smallStudy } from "./helpers.ts";

function answered(): Exchange {
  const response = structuredClone(fixture("engines/claude-web-search.json")) as {
    content: Array<Record<string, unknown>>;
  };
  (response.content[2]!.content as Array<Record<string, unknown>>)[0]!.encrypted_content = "OPAQUE";
  return { request: { model: "claude-sonnet-5-5" }, response, status: 200, ms: 5 };
}

/** A test double for an engine: answers from the Claude fixture, with an encrypted blob that must not be written. */
function stubEngine(opts: { failOn?: string; error?: () => Error } = {}): Engine & { asked: string[] } {
  const asked: string[] = [];
  return {
    id: "claude",
    model: "claude-sonnet-5-5",
    worstCaseUsd: 0.1,
    asked,
    async ask(prompt) {
      asked.push(prompt.id);
      if (prompt.id === opts.failOn)
        throw opts.error?.() ?? new EngineError("Claude returned HTTP 529: Overloaded.", 529, true);
      return [answered()];
    },
    parse: parseClaude,
  };
}

describe("runner", () => {
  it("asks sample by sample, records every answer, and strips opaque blobs", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const engine = stubEngine();
    const meta = await runStudy(smallStudy(), "id: grinders\n", {
      engines: ["claude"],
      maxUsd: 5,
      outRoot: out,
      concurrency: 1,
      makeEngine: () => engine,
      now: () => new Date("2026-12-06T10:00:00Z"),
    });
    expect(engine.asked).toEqual([
      "best",
      "quiet",
      "encore-vs-opus",
      "best",
      "quiet",
      "encore-vs-opus",
      "best",
      "quiet",
      "encore-vs-opus",
    ]);
    expect(meta).toMatchObject({ id: "2026-12-06-100000z", status: "complete", answers: 9, errors: 0 });
    expect(meta.cost_usd).toBeCloseTo(9 * 0.039, 6);
    const [run] = loadRuns(out);
    expect(run!.answers.map((a) => a.id)[0]).toBe("2026-12-06-100000z/claude/best/1");
    expect(readFileSync(join(run!.dir, "answers.jsonl"), "utf8")).not.toContain("OPAQUE");
  });

  it("stops before a request that could pass the cap, leaving whole rounds", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const engine = stubEngine();
    const meta = await runStudy(smallStudy(), "", {
      engines: ["claude"],
      maxUsd: 0.2,
      outRoot: out,
      concurrency: 1,
      makeEngine: () => engine,
    });
    // Each answer costs $0.039 and the worst case is $0.10: after 3 answers ($0.117) a 4th could reach $0.217.
    expect(meta.status).toBe("stopped_at_cap");
    expect(engine.asked).toEqual(["best", "quiet", "encore-vs-opus"]);
    expect(meta.cost_usd).toBeLessThanOrEqual(0.2);
  });

  it("with requests in flight, waits for room under the cap instead of stopping early", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const engine = stubEngine();
    const meta = await runStudy(smallStudy(), "", {
      engines: ["claude"],
      maxUsd: 0.25,
      outRoot: out,
      concurrency: 4,
      makeEngine: () => engine,
    });
    // Two $0.10 reservations fit under $0.25, a third doesn't: it waits. After 4 answers ($0.156) the next could reach $0.256.
    expect(meta).toMatchObject({ status: "stopped_at_cap", answers: 4 });
    expect(meta.cost_usd).toBeLessThanOrEqual(0.25);
  });

  it("refuses to record over a run that already exists", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const opts = {
      engines: ["claude" as const],
      maxUsd: 5,
      outRoot: out,
      makeEngine: () => stubEngine(),
      now: () => new Date("2026-12-06T10:00:00Z"),
    };
    await runStudy(smallStudy({ samples: 1 }), "", opts);
    await expect(runStudy(smallStudy({ samples: 1 }), "", opts)).rejects.toThrow("already exists");
    expect(loadRuns(out)[0]!.answers).toHaveLength(3);
  });

  it("records nothing when an engine's key isn't set", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const engine = {
      ...stubEngine(),
      ready() {
        throw new EngineError("ANTHROPIC_API_KEY is not set.", undefined, false, true);
      },
    };
    await expect(
      runStudy(smallStudy(), "", { engines: ["claude"], maxUsd: 5, outRoot: out, makeEngine: () => engine }),
    ).rejects.toThrow("ANTHROPIC_API_KEY is not set");
    expect(readdirSync(out)).toEqual([]);
  });

  it("stops at the first answer when the key or model is wrong", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const engine = stubEngine({
      failOn: "best",
      error: () =>
        new EngineError("Claude returned HTTP 401: invalid x-api-key. Check ANTHROPIC_API_KEY.", 401),
    });
    const meta = await runStudy(smallStudy(), "", {
      engines: ["claude"],
      maxUsd: 5,
      outRoot: out,
      concurrency: 1,
      makeEngine: () => engine,
    });
    expect(meta).toMatchObject({ status: "stopped_on_error", answers: 1, errors: 1 });
    expect(engine.asked).toEqual(["best"]);
  });

  it("keeps the requests an answer completed before it failed, and what they cost", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const meta = await runStudy(smallStudy({ samples: 1 }), "", {
      engines: ["claude"],
      maxUsd: 5,
      outRoot: out,
      makeEngine: () =>
        stubEngine({
          failOn: "quiet",
          error: () => {
            const e = new EngineError("Claude returned HTTP 529: Overloaded.", 529, true);
            e.exchanges = [answered()];
            return e;
          },
        }),
    });
    expect(meta.cost_usd).toBeCloseTo(3 * 0.039, 6);
    const failed = loadRuns(out)[0]!.answers.find((a) => a.prompt_id === "quiet")!;
    expect(failed).toMatchObject({ error: "Claude returned HTTP 529: Overloaded." });
    expect(failed.exchanges).toHaveLength(1);
  });

  it("records a failed request as an error line and keeps going", async () => {
    const out = mkdtempSync(join(tmpdir(), "answer-rank-"));
    const meta = await runStudy(smallStudy({ samples: 1 }), "", {
      engines: ["claude"],
      maxUsd: 5,
      outRoot: out,
      makeEngine: () => stubEngine({ failOn: "quiet" }),
    });
    expect(meta).toMatchObject({ answers: 3, errors: 1, status: "complete" });
    const failed = loadRuns(out)[0]!.answers.find((a) => a.prompt_id === "quiet")!;
    expect(failed.error).toBe("Claude returned HTTP 529: Overloaded.");
  });

  it("refuses an engine the study has no settings for", async () => {
    await expect(
      runStudy(smallStudy(), "", { engines: ["gemini"], maxUsd: 1, outRoot: tmpdir() }),
    ).rejects.toThrow('the study has no settings for engine "gemini"');
  });
});
