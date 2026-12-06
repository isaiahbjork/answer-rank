import type { AnalyzedAnswer, BrandInAnswer } from "./analyze.ts";
import type { EngineId, Study } from "./config.ts";
import type { Sentiment } from "./grade.ts";
import { domainMatches } from "./parse/domains.ts";
import { brandMatcher } from "./parse/mentions.ts";

/** Small seeded PRNG so bootstrap intervals are the same on every machine. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A 90% interval for a rate measured over prompts that each got several samples. Samples of one
 * prompt are not independent (they share the question), so the bootstrap resamples whole prompts.
 */
export function clusterInterval(
  clusters: Array<{ k: number; n: number }>,
  resamples = 2000,
  seed = 7,
): [number, number] {
  const use = clusters.filter((c) => c.n > 0);
  if (use.length === 0) return [0, 0];
  const rand = mulberry32(seed);
  const rates: number[] = [];
  for (let b = 0; b < resamples; b++) {
    let k = 0,
      n = 0;
    for (let i = 0; i < use.length; i++) {
      const c = use[Math.floor(rand() * use.length)]!;
      k += c.k;
      n += c.n;
    }
    rates.push(k / n);
  }
  rates.sort((a, b) => a - b);
  return [rates[Math.floor(0.05 * (resamples - 1))]!, rates[Math.ceil(0.95 * (resamples - 1))]!];
}

export function jaccard(a: string[], b: string[]): number {
  const A = new Set(a),
    B = new Set(b);
  const union = new Set([...A, ...B]).size;
  if (union === 0) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / union;
}

export interface BrandRow {
  engine: EngineId;
  brand: string;
  answers: number;
  mentioned: number;
  mentionRate: number;
  /** Answers to questions that did not name this brand, and how many named it anyway. */
  unpromptedAnswers: number;
  unpromptedMentioned: number;
  unpromptedRate: number;
  unpromptedInterval: [number, number];
  /** This brand's unprompted mentions as a share of all tracked brands' unprompted mentions. */
  shareOfVoice: number;
  /**
   * Mean position among the brands an answer names, over answers to questions that don't name this
   * brand. Brands the question names are skipped when counting, so "Encore or Opus?" can't put either first.
   */
  avgPosition: number | null;
  /** Of the answers to questions that don't name this brand, the share that name it first (same counting). */
  firstRate: number;
  /** Labels from answers to questions that don't name the brand. */
  sentiment: Record<Sentiment, number>;
  /** Answers that cite a page on one of this brand's own domains. */
  ownSiteCited: number;
}

export interface SampleRow {
  answerId: string;
  sample: number;
  brands: string[];
  error: string | null;
}

export interface PromptRow {
  engine: EngineId;
  promptId: string;
  kind: string;
  text: string;
  named: string[];
  samples: SampleRow[];
  /** brand -> number of samples that name it */
  counts: Record<string, number>;
  topPicks: string[];
  /** Share of samples whose first-named brand is the most common first-named brand. */
  topAgreement: number;
  /** Mean pairwise Jaccard similarity of the brand sets across samples (1 = identical lists). */
  overlap: number;
}

export interface DomainRow {
  engine: EngineId;
  domain: string;
  citedAnswers: number;
  citations: number;
  retrievedAnswers: number;
  prompts: string[];
  ownedBy: string | null;
}

export interface GapRow {
  engine: EngineId;
  brand: string;
  promptId: string;
  /** Samples of this question that name the brand, out of n. */
  k: number;
  n: number;
  rate: number;
  leaders: Array<{ brand: string; rate: number }>;
  domains: string[];
}

export interface Rollup {
  answers: number;
  errors: number;
  graded: number;
  /** What the priced answers cost. Engines with no price table report tokens only. */
  costUsd: number;
  /** Answers whose cost is unknown (no price table for that model). */
  unpriced: number;
  gradeCostUsd: number;
  searches: number;
  brands: BrandRow[];
  prompts: PromptRow[];
  domains: DomainRow[];
  gaps: GapRow[];
  untracked: Array<{ name: string; answers: number }>;
  /** Brand mentions in graded answers, by what happened to their sentiment label. */
  labels: { verified: number; noLabel: number; notInAnswer: number; otherBrand: number };
}

const EMPTY_SENTIMENT = (): Record<Sentiment, number> => ({ positive: 0, mixed: 0, neutral: 0, negative: 0 });

export function rollup(study: Study, all: AnalyzedAnswer[]): Rollup {
  const ok = all.filter((a) => !a.error);
  const engines = [...new Set(ok.map((a) => a.engine))];
  const brandDomains = new Map(study.brands.map((b) => [b.name, b.domains]));
  const matcher = brandMatcher(study.brands);
  // A question that names a brand counts as prompted for it, even in a sample whose answer leaves it out.
  const promptNamed = new Map(study.prompts.map((p) => [p.id, new Set(matcher.brandsIn(p.text))]));

  const brands: BrandRow[] = [];
  const prompts: PromptRow[] = [];
  const domains: DomainRow[] = [];
  const gaps: GapRow[] = [];

  for (const engine of engines) {
    const answers = ok.filter((a) => a.engine === engine);
    const unpromptedTotal = study.brands.reduce(
      (t, b) => t + answers.filter((a) => a.brands.some((x) => x.brand === b.name && !x.inPrompt)).length,
      0,
    );
    for (const b of study.brands) {
      const named = (a: AnalyzedAnswer) => a.brands.find((x) => x.brand === b.name);
      const mentioned = answers.filter((a) => named(a));
      const unprompted = answers.filter((a) => !promptNamed.get(a.promptId)?.has(b.name));
      const unpromptedHit = unprompted.filter((a) => named(a));
      const clusters = study.prompts
        .map((p) => unprompted.filter((a) => a.promptId === p.id))
        .map((group) => ({ k: group.filter((a) => named(a)).length, n: group.length }));
      // Over unprompted answers too: a comparison question tends to make every brand it names "mixed".
      const sentiment = EMPTY_SENTIMENT();
      for (const a of unpromptedHit) {
        const s = named(a)!.sentiment;
        if (s) sentiment[s]++;
      }
      const owned = brandDomains.get(b.name) ?? [];
      brands.push({
        engine,
        brand: b.name,
        answers: answers.length,
        mentioned: mentioned.length,
        mentionRate: answers.length ? mentioned.length / answers.length : 0,
        unpromptedAnswers: unprompted.length,
        unpromptedMentioned: unpromptedHit.length,
        unpromptedRate: unprompted.length ? unpromptedHit.length / unprompted.length : 0,
        unpromptedInterval: clusterInterval(clusters),
        shareOfVoice: unpromptedTotal ? unpromptedHit.length / unpromptedTotal : 0,
        avgPosition: unpromptedHit.length
          ? unpromptedHit.reduce((t, a) => t + (named(a)!.unpromptedPosition ?? 0), 0) / unpromptedHit.length
          : null,
        firstRate: unprompted.length
          ? unprompted.filter((a) => named(a)?.unpromptedPosition === 1).length / unprompted.length
          : 0,
        sentiment,
        ownSiteCited: owned.length
          ? answers.filter((a) => a.citations.some((c) => owned.some((d) => domainMatches(c.domain, d))))
              .length
          : 0,
      });
    }

    for (const p of study.prompts) {
      const group = all
        .filter((a) => a.engine === engine && a.promptId === p.id)
        .sort((x, y) => x.sample - y.sample);
      if (group.length === 0) continue;
      const good = group.filter((a) => !a.error);
      const counts: Record<string, number> = {};
      for (const a of good) for (const x of a.brands) counts[x.brand] = (counts[x.brand] ?? 0) + 1;
      const tops = good.map((a) => a.brands[0]?.brand ?? "(none)");
      const modal = Math.max(0, ...Object.values(tally(tops)));
      let pairs = 0,
        sum = 0;
      for (let i = 0; i < good.length; i++)
        for (let j = i + 1; j < good.length; j++) {
          pairs++;
          sum += jaccard(
            good[i]!.brands.map((x) => x.brand),
            good[j]!.brands.map((x) => x.brand),
          );
        }
      prompts.push({
        engine,
        promptId: p.id,
        kind: p.kind,
        text: p.text,
        named: [...(promptNamed.get(p.id) ?? [])],
        samples: group.map((a) => ({
          answerId: a.id,
          sample: a.sample,
          brands: a.brands.map((x) => x.brand),
          error: a.error,
        })),
        counts,
        topPicks: tops,
        topAgreement: good.length ? modal / good.length : 0,
        overlap: pairs ? sum / pairs : 1,
      });
    }

    const byDomain = new Map<
      string,
      { cited: Set<string>; n: number; retrieved: Set<string>; prompts: Set<string> }
    >();
    const entry = (d: string) => {
      let e = byDomain.get(d);
      if (!e) byDomain.set(d, (e = { cited: new Set(), n: 0, retrieved: new Set(), prompts: new Set() }));
      return e;
    };
    for (const a of answers) {
      for (const c of a.citations) {
        const e = entry(c.domain);
        e.cited.add(a.id);
        e.n++;
        e.prompts.add(a.promptId);
      }
      for (const s of a.sources) entry(s.domain).retrieved.add(a.id);
    }
    for (const [domain, e] of byDomain) {
      const owner = study.brands.find((b) => b.domains.some((d) => domainMatches(domain, d)));
      domains.push({
        engine,
        domain,
        citedAnswers: e.cited.size,
        citations: e.n,
        retrievedAnswers: e.retrieved.size,
        prompts: [...e.prompts].sort(),
        ownedBy: owner?.name ?? null,
      });
    }

    // Gaps: questions where a brand is named in under 40% of samples while a competitor is named in 60% or more.
    for (const b of study.brands) {
      for (const pr of prompts.filter((x) => x.engine === engine)) {
        const n = pr.samples.filter((s) => !s.error).length;
        if (!n || pr.named.includes(b.name)) continue;
        const rate = (pr.counts[b.name] ?? 0) / n;
        if (rate >= 0.4) continue;
        const leaders = Object.entries(pr.counts)
          .filter(([name, k]) => name !== b.name && k / n >= 0.6 && !pr.named.includes(name))
          .map(([name, k]) => ({ brand: name, rate: k / n }))
          .sort((x, y) => y.rate - x.rate || x.brand.localeCompare(y.brand));
        if (leaders.length === 0) continue;
        const cited = tally(
          answers
            .filter((a) => a.promptId === pr.promptId)
            .flatMap((a) => [...new Set(a.citations.map((c) => c.domain))]),
        );
        gaps.push({
          engine,
          brand: b.name,
          promptId: pr.promptId,
          k: pr.counts[b.name] ?? 0,
          n,
          rate,
          leaders,
          domains: Object.entries(cited)
            .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
            .slice(0, 4)
            .map(([d]) => d),
        });
      }
    }
  }

  domains.sort(
    (a, b) =>
      b.citedAnswers - a.citedAnswers ||
      b.retrievedAnswers - a.retrievedAnswers ||
      a.domain.localeCompare(b.domain),
  );
  const untrackedCounts = tally(ok.flatMap((a) => [...new Set(a.untracked)]));
  return {
    answers: all.length,
    errors: all.length - ok.length,
    graded: ok.filter((a) => a.graded).length,
    costUsd: all.reduce((t, a) => t + (a.usage.costUsd ?? 0), 0),
    unpriced: all.filter((a) => a.usage.costUsd === null).length,
    gradeCostUsd: all.reduce((t, a) => t + a.gradeCostUsd, 0),
    searches: all.reduce((t, a) => t + a.usage.searches, 0),
    brands,
    prompts,
    domains,
    gaps,
    untracked: Object.entries(untrackedCounts)
      .map(([name, answers]) => ({ name, answers }))
      .sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name)),
    labels: {
      verified: countLabels(ok, "ok"),
      noLabel: countLabels(ok, "no-label"),
      notInAnswer: countLabels(ok, "not-in-answer"),
      otherBrand: countLabels(ok, "other-brand"),
    },
  };
}

function countLabels(answers: AnalyzedAnswer[], check: NonNullable<BrandInAnswer["labelCheck"]>): number {
  return answers.reduce((t, a) => t + a.brands.filter((b) => b.labelCheck === check).length, 0);
}

function tally(xs: string[]): Record<string, number> {
  const t: Record<string, number> = {};
  for (const x of xs) t[x] = (t[x] ?? 0) + 1;
  return t;
}
