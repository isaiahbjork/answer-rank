import { parse as parseYaml } from "yaml";
import { parseStudy, type EngineId, type PromptKind, type Study } from "./config.ts";
import { parseExchanges, unfinished } from "./engines/index.ts";
import type { Citation, Source, Usage } from "./engines/types.ts";
import { applyGrade, parseGrade, type QuoteCheck, type Sentiment } from "./grade.ts";
import { brandMatcher } from "./parse/mentions.ts";
import type { LoadedRun } from "./recording.ts";

export interface BrandInAnswer {
  brand: string;
  /** 1 = the first tracked brand the answer names. */
  position: number;
  /** Same, counting only brands the question did not name. Null for a brand the question named. */
  unpromptedPosition: number | null;
  count: number;
  inPrompt: boolean;
  sentiment: Sentiment | null;
  sentimentVerified: boolean;
  /** For a graded answer: "ok", why the label was dropped, or "no-label" when the grader gave none. */
  labelCheck: QuoteCheck | "no-label" | null;
  quote: string | null;
}

export interface AnalyzedAnswer {
  id: string;
  runId: string;
  engine: EngineId;
  model: string;
  promptId: string;
  promptKind: PromptKind;
  sample: number;
  startedAt: string;
  text: string;
  error: string | null;
  stopReason: string | null;
  ms: number;
  usage: Usage;
  brands: BrandInAnswer[];
  citations: Citation[];
  sources: Source[];
  searches: string[];
  graded: boolean;
  gradeCostUsd: number;
  untracked: string[];
}

/** The study a run was made with (its own copy, so editing the live study never rewrites history). */
export function studyOfRun(run: LoadedRun): Study {
  return parseStudy(parseYaml(run.studyYaml), `${run.dir}/study.yaml`);
}

/** Turn recorded runs into analyzed answers. Pure: no network, same output every time. */
export function analyzeRuns(runs: LoadedRun[], study: Study): AnalyzedAnswer[] {
  const matcher = brandMatcher(study.brands);
  const prompts = new Map(study.prompts.map((p) => [p.id, p]));
  const out: AnalyzedAnswer[] = [];
  for (const run of runs) {
    const grades = new Map(run.grades.map((g) => [g.answer_id, g]));
    for (const rec of run.answers) {
      const prompt = prompts.get(rec.prompt_id);
      if (!prompt) continue; // a prompt since removed from the study
      const base = {
        id: rec.id,
        runId: run.meta.id,
        engine: rec.engine,
        promptId: rec.prompt_id,
        promptKind: prompt.kind,
        sample: rec.sample,
        startedAt: rec.started_at,
      };
      if (rec.error || rec.exchanges.length === 0) {
        // An answer that failed partway keeps the cost of the requests that did complete.
        const partial = rec.exchanges.length ? parseExchanges(rec.engine, rec.exchanges).usage : null;
        out.push({
          ...base,
          model: rec.model,
          text: "",
          error: rec.error ?? "no response recorded",
          stopReason: null,
          ms: rec.exchanges.reduce((t, e) => t + e.ms, 0),
          usage: partial ?? {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            searches: 0,
            costUsd: 0,
          },
          brands: [],
          citations: [],
          sources: [],
          searches: [],
          graded: false,
          gradeCostUsd: 0,
          untracked: [],
        });
        continue;
      }
      const answer = parseExchanges(rec.engine, rec.exchanges);
      const cutOff = unfinished(rec.engine, answer);
      if (cutOff) {
        // Not scored (it would count as an answer that named nobody), but what it cost still counts.
        out.push({
          ...base,
          model: answer.model || rec.model,
          text: answer.text,
          error: cutOff,
          stopReason: answer.stopReason,
          ms: rec.exchanges.reduce((t, e) => t + e.ms, 0),
          usage: answer.usage,
          brands: [],
          citations: [],
          sources: [],
          searches: answer.searches,
          graded: false,
          gradeCostUsd: 0,
          untracked: [],
        });
        continue;
      }
      const inPrompt = new Set(matcher.brandsIn(prompt.text));
      const mentions = matcher.find(answer.text);
      const order = matcher.brandsIn(answer.text);
      const unpromptedOrder = order.filter((b) => !inPrompt.has(b));
      const grade = grades.get(rec.id);
      const parsedGrade = grade ? parseGrade(grade.exchange) : null;
      const graded = parsedGrade ? applyGrade(parsedGrade.output, answer.text, prompt.text, matcher) : null;
      const brands: BrandInAnswer[] = order.map((brand, i) => {
        const s = graded?.sentiments.find((x) => x.brand === brand);
        return {
          brand,
          position: i + 1,
          unpromptedPosition: inPrompt.has(brand) ? null : unpromptedOrder.indexOf(brand) + 1,
          count: mentions.filter((m) => m.brand === brand).length,
          inPrompt: inPrompt.has(brand),
          sentiment: s?.verified ? s.sentiment : null,
          sentimentVerified: s?.verified ?? false,
          labelCheck: graded ? (s?.check ?? "no-label") : null,
          quote: s?.quote ?? null,
        };
      });
      out.push({
        ...base,
        model: answer.model || rec.model,
        text: answer.text,
        error: null,
        stopReason: answer.stopReason,
        ms: rec.exchanges.reduce((t, e) => t + e.ms, 0),
        usage: answer.usage,
        brands,
        citations: answer.citations,
        sources: answer.sources,
        searches: answer.searches,
        graded: !!graded,
        gradeCostUsd: parsedGrade?.costUsd ?? 0,
        untracked: graded?.untracked ?? [],
      });
    }
  }
  return out;
}
