import { describe, expect, it } from "vitest";
import type { AnalyzedAnswer } from "../src/analyze.ts";
import { clusterInterval, jaccard, rollup } from "../src/rollup.ts";
import { smallStudy } from "./helpers.ts";

const study = smallStudy();

function ans(promptId: string, sample: number, brands: string[], cited: string[] = []): AnalyzedAnswer {
  const named = promptId === "encore-vs-opus" ? ["Baratza", "Fellow"] : [];
  const unprompted = brands.filter((b) => !named.includes(b));
  return {
    id: `r/claude/${promptId}/${sample}`,
    runId: "r",
    engine: "claude",
    model: "claude-sonnet-5-5",
    promptId,
    promptKind: promptId === "encore-vs-opus" ? "comparison" : "discovery",
    sample,
    startedAt: "2026-12-06T00:00:00Z",
    text: brands.join(", "),
    error: null,
    stopReason: "end_turn",
    ms: 1,
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      searches: 1,
      costUsd: 0.05,
    },
    brands: brands.map((b, i) => ({
      brand: b,
      position: i + 1,
      unpromptedPosition: named.includes(b) ? null : unprompted.indexOf(b) + 1,
      count: 1,
      inPrompt: named.includes(b),
      sentiment: "positive",
      sentimentVerified: true,
      labelCheck: "ok" as const,
      quote: b,
    })),
    citations: cited.map((d) => ({ url: `https://${d}/x`, domain: d })),
    sources: cited.map((d) => ({ url: `https://${d}/x`, domain: d })),
    searches: ["q"],
    graded: true,
    gradeCostUsd: 0.0002,
    untracked: [],
  };
}

const answers: AnalyzedAnswer[] = [
  ans("best", 1, ["Turin", "Baratza"], ["reviews.com", "baratza.com"]),
  ans("best", 2, ["Turin", "Eureka"], ["reviews.com"]),
  ans("best", 3, ["Baratza", "Turin"], ["shop.com"]),
  ans("quiet", 1, ["Eureka"], ["reviews.com"]),
  ans("quiet", 2, ["Eureka", "Turin"]),
  ans("quiet", 3, ["Eureka"]),
  ans("encore-vs-opus", 1, ["Baratza", "Fellow"]),
  ans("encore-vs-opus", 2, ["Fellow", "Baratza", "Turin"]),
  ans("encore-vs-opus", 3, ["Baratza", "Fellow"]),
];

describe("rollup", () => {
  const r = rollup(study, answers);
  const row = (b: string) => r.brands.find((x) => x.brand === b)!;

  it("counts a brand as unprompted only on questions that don't name it", () => {
    expect(row("Baratza")).toMatchObject({ mentioned: 5, unpromptedAnswers: 6, unpromptedMentioned: 2 });
    expect(row("Fellow")).toMatchObject({ mentioned: 3, unpromptedAnswers: 6, unpromptedMentioned: 0 });
    expect(row("Turin")).toMatchObject({ mentioned: 5, unpromptedAnswers: 9, unpromptedMentioned: 5 });
  });

  it("ranks positions only on questions that don't name the brand, skipping the brands they name", () => {
    // Baratza leads two answers to "Encore or Opus?", which names it; those don't count.
    expect(row("Baratza").firstRate).toBeCloseTo(1 / 6);
    // In "Fellow, Baratza, Turin" to that question, Turin is the first brand it wasn't asked about.
    expect(row("Turin").firstRate).toBeCloseTo(3 / 9);
    expect(row("Turin").avgPosition).toBeCloseTo((1 + 1 + 2 + 2 + 1) / 5);
    expect(row("Fellow")).toMatchObject({ firstRate: 0, avgPosition: null });
  });

  it("splits share of voice across unprompted mentions, summing to one", () => {
    const total = r.brands.reduce((t, b) => t + b.shareOfVoice, 0);
    expect(total).toBeCloseTo(1, 10);
    expect(row("Turin").shareOfVoice).toBeCloseTo(5 / 11);
  });

  it("measures how much samples of one question agree", () => {
    const best = r.prompts.find((p) => p.promptId === "best")!;
    expect(best.topPicks).toEqual(["Turin", "Turin", "Baratza"]);
    expect(best.topAgreement).toBeCloseTo(2 / 3);
    expect(best.counts).toEqual({ Turin: 3, Baratza: 2, Eureka: 1 });
    const quiet = r.prompts.find((p) => p.promptId === "quiet")!;
    expect(quiet.overlap).toBeCloseTo((1 / 2 + 1 + 1 / 2) / 3);
  });

  it("finds gaps: questions where a competitor is named and the brand isn't", () => {
    const gap = r.gaps.find((g) => g.brand === "Baratza" && g.promptId === "quiet")!;
    expect(gap.leaders).toEqual([{ brand: "Eureka", rate: 1 }]);
    expect(gap.domains).toEqual(["reviews.com"]);
    expect(r.gaps.some((g) => g.promptId === "encore-vs-opus" && g.brand === "Fellow")).toBe(false);
  });

  it("separates cited from retrieved domains and marks a brand's own site", () => {
    const d = r.domains.find((x) => x.domain === "baratza.com")!;
    expect(d).toMatchObject({ citedAnswers: 1, ownedBy: "Baratza" });
    expect(row("Baratza").ownSiteCited).toBe(1);
    expect(r.domains[0]!.domain).toBe("reviews.com");
  });
});

describe("statistics", () => {
  it("gives the same bootstrap interval on every run, bracketing the pooled rate", () => {
    const clusters = [
      { k: 5, n: 5 },
      { k: 0, n: 5 },
      { k: 3, n: 5 },
      { k: 4, n: 5 },
    ];
    const a = clusterInterval(clusters);
    expect(clusterInterval(clusters)).toEqual(a);
    expect(a[0]).toBeLessThan(12 / 20);
    expect(a[1]).toBeGreaterThan(12 / 20);
    expect(clusterInterval([{ k: 5, n: 5 }])).toEqual([1, 1]);
  });

  it("jaccard", () => {
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
    expect(jaccard([], [])).toBe(1);
  });
});
