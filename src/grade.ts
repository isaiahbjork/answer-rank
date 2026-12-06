import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { requireKey } from "./engines/http.ts";
import type { Exchange } from "./engines/types.ts";
import type { BrandMatcher } from "./parse/mentions.ts";
import { claudeCostUsd, claudePrice } from "./pricing.ts";

/**
 * Sentiment, and the brands nobody configured, come from one small structured call per answer
 * (claude-haiku-5-5). Mentions and positions do not: those are matched in code from the study's aliases.
 * Every label must quote a sentence that is really in the answer, or it is kept as "unverified".
 */

export const GRADER_MODEL = "claude-haiku-5-5";
const GRADER_MAX_TOKENS = 4_000;
export const GRADER_VERSION = "sentiment-v1";

export const SENTIMENTS = ["positive", "mixed", "neutral", "negative"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

const SYSTEM = `You label answers for a brand-visibility study.

List every brand the answer names: a company or maker (for a named product, its maker). For each one give:
- name: the brand exactly as written in the answer
- sentiment: how the answer presents that brand to someone deciding what to buy. positive: recommended or praised. negative: advised against, or its drawbacks lead. mixed: real praise and real criticism. neutral: named with no judgement (for example, only a price or a spec).
- quote: one sentence from the answer, copied character for character, that shows the sentiment.

List only brands the answer names. Do not add brands, and do not judge whether the answer is right.`;

const GradeSchema = z.object({
  brands: z.array(
    z.object({
      name: z.string(),
      sentiment: z.enum(SENTIMENTS),
      quote: z.string(),
    }),
  ),
});
export type GradeOutput = z.infer<typeof GradeSchema>;

const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["brands"],
  properties: {
    brands: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "sentiment", "quote"],
        properties: {
          name: { type: "string" },
          sentiment: { type: "string", enum: [...SENTIMENTS] },
          quote: { type: "string" },
        },
      },
    },
  },
} as const;

export function gradeRequest(question: string, answer: string): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: GRADER_MODEL,
    max_tokens: GRADER_MAX_TOKENS,
    system: SYSTEM,
    output_config: { effort: "low", format: { type: "json_schema", schema: JSON_SCHEMA } },
    messages: [
      {
        role: "user",
        content: `<question>${question}</question>\n<answer>\n${answer}\n</answer>`,
      },
    ],
  } as Anthropic.MessageCreateParamsNonStreaming;
}

/** The cap's estimate for one grading call: the whole prompt at about 3 characters a token, plus full output. */
export function gradeWorstCaseUsd(question: string, answer: string): number {
  const p = claudePrice(GRADER_MODEL)!;
  const input = (SYSTEM.length + question.length + answer.length) / 3 + 1_000;
  return (input * p.input + GRADER_MAX_TOKENS * p.output) / 1e6;
}

export async function gradeAnswer(question: string, answer: string, client?: Anthropic): Promise<Exchange> {
  const c = client ?? new Anthropic({ apiKey: requireKey("ANTHROPIC_API_KEY"), maxRetries: 4 });
  const request = gradeRequest(question, answer);
  const started = Date.now();
  const response = await c.messages.create(request);
  return { request, response, status: 200, ms: Date.now() - started };
}

/** Pure: the grader's structured output from a recorded exchange, plus what it cost. */
export function parseGrade(ex: Exchange): { output: GradeOutput; costUsd: number | null } {
  const msg = ex.response as Anthropic.Message;
  const text = msg.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? "";
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`grader output is not JSON (stop reason ${msg.stop_reason})`);
  }
  const u = msg.usage;
  return {
    output: GradeSchema.parse(json),
    costUsd: claudeCostUsd(msg.model, {
      input: u.input_tokens,
      output: u.output_tokens,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      searches: 0,
    }),
  };
}

/** Straight quotes, plain dashes, no Markdown emphasis, single spaces. Case is kept. */
function flatten(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** flatten(), lowercased: what quotes are compared on. */
export function normalize(s: string): string {
  return flatten(s).toLowerCase();
}

export interface BrandSentiment {
  brand: string;
  sentiment: Sentiment;
  quote: string;
  verified: boolean;
  /** Why an unverified label was dropped. */
  check: QuoteCheck;
}

export interface Graded {
  /** Tracked brands with a label. */
  sentiments: BrandSentiment[];
  /** Brands the grader found in the answer that match no tracked brand or alias. */
  untracked: string[];
}

function combine(labels: Sentiment[]): Sentiment {
  const set = new Set(labels);
  if (set.size === 1) return labels[0]!;
  if (set.has("mixed") || (set.has("positive") && set.has("negative"))) return "mixed";
  return set.has("positive") ? "positive" : "negative";
}

/**
 * Why a label's quote does or doesn't count for a brand. A quote has to be in the answer, and it has to
 * be about that brand: it names the brand, or the closest tracked brand named before it is that brand
 * ("It's the quietest of the three" under a heading that names it), or, before the answer names any
 * brand, the question named it.
 */
export type QuoteCheck = "ok" | "not-in-answer" | "other-brand";

export function checkQuote(
  brand: string,
  quote: string,
  answerText: string,
  question: string,
  matcher: BrandMatcher,
): QuoteCheck {
  const q = flatten(quote);
  const text = flatten(answerText);
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return "not-in-answer";
  if (matcher.brandsIn(q).includes(brand)) return "ok";
  const before = matcher.find(text).filter((m) => m.index < at);
  if (before.length) return before[before.length - 1]!.brand === brand ? "ok" : "other-brand";
  return matcher.brandsIn(question).includes(brand) ? "ok" : "other-brand";
}

/** Map the grader's output onto tracked brands and check every quote against the answer text. */
export function applyGrade(
  output: GradeOutput,
  answerText: string,
  question: string,
  matcher: BrandMatcher,
): Graded {
  const text = normalize(answerText);
  const byBrand = new Map<string, { labels: Sentiment[]; quote: string; check: QuoteCheck }>();
  const untracked = new Set<string>();
  for (const g of output.brands) {
    const tracked = matcher.brandsIn(g.name);
    if (tracked.length === 0) {
      if (text.includes(normalize(g.name)) && g.name.trim().length > 1) untracked.add(g.name.trim());
      continue;
    }
    for (const brand of tracked) {
      const check = checkQuote(brand, g.quote, answerText, question, matcher);
      const cur = byBrand.get(brand) ?? { labels: [], quote: g.quote, check };
      if (check === "ok") {
        if (cur.check !== "ok") Object.assign(cur, { quote: g.quote, check });
        cur.labels.push(g.sentiment);
      }
      byBrand.set(brand, cur);
    }
  }
  const sentiments: BrandSentiment[] = [...byBrand].map(([brand, v]) => ({
    brand,
    sentiment: v.labels.length ? combine(v.labels) : "neutral",
    quote: v.quote,
    verified: v.check === "ok" && v.labels.length > 0,
    check: v.check,
  }));
  return { sentiments, untracked: [...untracked].sort() };
}
