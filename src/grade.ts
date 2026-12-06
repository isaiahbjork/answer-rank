import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { requireKey } from "./engines/http.ts";
import type { Exchange } from "./engines/types.ts";
import type { BrandMatcher } from "./parse/mentions.ts";
import { claudeCostUsd } from "./pricing.ts";

/**
 * Sentiment, and the brands nobody configured, come from one small structured call per answer
 * (claude-haiku-5-5). Mentions and positions do not: those are matched in code from the study's aliases.
 * Every label must quote a sentence that is really in the answer, or it is kept as "unverified".
 */

export const GRADER_MODEL = "claude-haiku-5-5";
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
    max_tokens: 4000,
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

/** Lowercase, straight quotes, plain dashes, no Markdown emphasis, single spaces. */
export function normalize(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface BrandSentiment {
  brand: string;
  sentiment: Sentiment;
  quote: string;
  verified: boolean;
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

/** Map the grader's output onto tracked brands and check every quote against the answer text. */
export function applyGrade(output: GradeOutput, answerText: string, matcher: BrandMatcher): Graded {
  const text = normalize(answerText);
  const byBrand = new Map<string, { labels: Sentiment[]; quote: string; verified: boolean }>();
  const untracked = new Set<string>();
  for (const g of output.brands) {
    const quoteOk = g.quote.trim().length > 0 && text.includes(normalize(g.quote));
    const tracked = matcher.brandsIn(g.name);
    if (tracked.length === 0) {
      if (text.includes(normalize(g.name)) && g.name.trim().length > 1) untracked.add(g.name.trim());
      continue;
    }
    for (const brand of tracked) {
      const cur = byBrand.get(brand) ?? { labels: [], quote: g.quote, verified: true };
      if (quoteOk) cur.labels.push(g.sentiment);
      if (!quoteOk && cur.labels.length === 0) cur.verified = false;
      if (quoteOk && !cur.verified) {
        cur.verified = true;
        cur.quote = g.quote;
      }
      byBrand.set(brand, cur);
    }
  }
  const sentiments: BrandSentiment[] = [...byBrand].map(([brand, v]) => ({
    brand,
    sentiment: v.labels.length ? combine(v.labels) : "neutral",
    quote: v.quote,
    verified: v.verified && v.labels.length > 0,
  }));
  return { sentiments, untracked: [...untracked].sort() };
}
