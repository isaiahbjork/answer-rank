import type { EngineSettings, Prompt } from "../config.ts";
import { registrableDomain } from "../parse/domains.ts";
import { postJson, requireKey, type Fetch } from "./http.ts";
import { EngineError, type Answer, type Citation, type Engine, type Exchange, type Source } from "./types.ts";

/**
 * Perplexity Sonar at POST /v1/sonar (Perplexity ended Sonar's Chat Completions support on 2026-09-27).
 * Bring your own key: written against Perplexity's documented shapes and tested on fixtures built from
 * those docs, not run live in this repo.
 * Answers mark sources as [1], [2]...; a marker n points at citations[n-1].
 */
export function perplexityRequest(settings: EngineSettings, prompt: Prompt) {
  return {
    model: settings.model,
    messages: [{ role: "user", content: prompt.text }],
    ...(prompt.location
      ? {
          web_search_options: {
            user_location: {
              country: prompt.location.country,
              ...(prompt.location.region ? { region: prompt.location.region } : {}),
              ...(prompt.location.city ? { city: prompt.location.city } : {}),
            },
          },
        }
      : {}),
    ...(settings.max_tokens ? { max_tokens: settings.max_tokens } : {}),
  };
}

export function perplexityEngine(
  settings: EngineSettings,
  opts: { fetch?: Fetch; env?: NodeJS.ProcessEnv } = {},
): Engine {
  return {
    id: "perplexity",
    model: settings.model,
    worstCaseUsd: 0.4,
    ready() {
      requireKey("PERPLEXITY_API_KEY", opts.env);
    },
    async ask(prompt) {
      const key = requireKey("PERPLEXITY_API_KEY", opts.env);
      const ex = await postJson(
        "https://api.perplexity.ai/v1/sonar",
        { authorization: `Bearer ${key}` },
        perplexityRequest(settings, prompt),
        { provider: "Perplexity", ...(opts.fetch ? { fetch: opts.fetch } : {}) },
      );
      return [ex];
    },
    parse: parsePerplexity,
  };
}

interface PerplexityResponse {
  model?: string;
  citations?: string[];
  search_results?: Array<{ title?: string; url?: string; date?: string }>;
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    num_search_queries?: number;
    cost?: { total_cost?: number };
  };
}

export function parsePerplexity(exchanges: Exchange[]): Answer {
  const r = exchanges[0]?.response as PerplexityResponse | undefined;
  const choice = r?.choices?.[0];
  if (!r || typeof choice?.message?.content !== "string")
    throw new EngineError("recorded Perplexity exchange has no message content");
  const text = choice.message.content;
  const urls = r.citations ?? r.search_results?.flatMap((s) => (s.url ? [s.url] : [])) ?? [];
  const titleOf = new Map(
    (r.search_results ?? []).flatMap((s) => (s.url && s.title ? [[s.url, s.title] as const] : [])),
  );
  const sources: Source[] = [
    ...new Set([...urls, ...(r.search_results ?? []).flatMap((s) => (s.url ? [s.url] : []))]),
  ].map((url) => ({
    url,
    ...(titleOf.get(url) ? { title: titleOf.get(url)! } : {}),
    domain: registrableDomain(url),
  }));
  const citations: Citation[] = [];
  for (const m of text.matchAll(/\[(\d{1,3})\]/g)) {
    const url = urls[Number(m[1]) - 1];
    if (!url) continue;
    // The cited text is the sentence the marker closes (markers can stack: "quieter [1][2]").
    const before = text.slice(0, m.index).replace(/(\s*\[\d{1,3}\])+\s*$/, "");
    const stops = [
      before.lastIndexOf(". "),
      before.lastIndexOf("? "),
      before.lastIndexOf("! "),
      before.lastIndexOf("\n"),
    ];
    const start = Math.max(...stops.map((i) => (i < 0 ? 0 : i + 1)));
    citations.push({
      url,
      ...(titleOf.get(url) ? { title: titleOf.get(url)! } : {}),
      domain: registrableDomain(url),
      citedText: before.slice(start).trim(),
    });
  }
  const u = r.usage ?? {};
  return {
    text: text.trim(),
    citations,
    sources,
    searches: [],
    usage: {
      inputTokens: u.prompt_tokens ?? 0,
      outputTokens: u.completion_tokens ?? 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      searches: u.num_search_queries ?? (sources.length ? 1 : 0),
      costUsd: typeof u.cost?.total_cost === "number" ? u.cost.total_cost : null,
    },
    model: r.model ?? "",
    stopReason: choice.finish_reason ?? null,
  };
}
