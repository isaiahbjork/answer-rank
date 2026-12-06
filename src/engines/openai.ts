import type { EngineSettings, Prompt } from "../config.ts";
import { registrableDomain } from "../parse/domains.ts";
import { postJson, requireKey, type Fetch } from "./http.ts";
import { EngineError, type Answer, type Citation, type Engine, type Exchange, type Source } from "./types.ts";

/**
 * OpenAI Responses API with the web search tool. Bring your own key: this adapter is written against
 * OpenAI's documented request and response shapes and tested on fixtures built from those docs.
 * It has not been run against the live API in this repo.
 */
export function openaiRequest(settings: EngineSettings, prompt: Prompt) {
  const loc = prompt.location;
  return {
    model: settings.model,
    input: prompt.text,
    tools: [
      {
        type: "web_search",
        ...(loc
          ? {
              user_location: {
                type: "approximate",
                country: loc.country,
                ...(loc.city ? { city: loc.city } : {}),
                ...(loc.region ? { region: loc.region } : {}),
                ...(loc.timezone ? { timezone: loc.timezone } : {}),
              },
            }
          : {}),
      },
    ],
    include: ["web_search_call.action.sources"],
    ...(settings.max_tokens ? { max_output_tokens: settings.max_tokens } : {}),
  };
}

export function openaiEngine(
  settings: EngineSettings,
  opts: { fetch?: Fetch; env?: NodeJS.ProcessEnv } = {},
): Engine {
  return {
    id: "openai",
    model: settings.model,
    worstCaseUsd: 0.4,
    ready() {
      requireKey("OPENAI_API_KEY", opts.env);
    },
    async ask(prompt) {
      const key = requireKey("OPENAI_API_KEY", opts.env);
      const ex = await postJson(
        "https://api.openai.com/v1/responses",
        { authorization: `Bearer ${key}` },
        openaiRequest(settings, prompt),
        { provider: "OpenAI", ...(opts.fetch ? { fetch: opts.fetch } : {}) },
      );
      return [ex];
    },
    parse: parseOpenAI,
  };
}

interface OpenAIResponse {
  object?: string;
  model?: string;
  status?: string;
  output?: Array<{
    type: string;
    action?: { type?: string; query?: string; sources?: Array<{ url?: string; title?: string }> };
    content?: Array<{
      type: string;
      text?: string;
      annotations?: Array<{
        type: string;
        url?: string;
        title?: string;
        start_index?: number;
        end_index?: number;
      }>;
    }>;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
  };
}

export function parseOpenAI(exchanges: Exchange[]): Answer {
  const r = exchanges[0]?.response as OpenAIResponse | undefined;
  if (!r || r.object !== "response" || !Array.isArray(r.output))
    throw new EngineError("recorded OpenAI exchange is not a Responses API response");
  let text = "";
  const citations: Citation[] = [];
  const sources: Source[] = [];
  const searches: string[] = [];
  const seen = new Set<string>();
  for (const item of r.output) {
    if (item.type === "web_search_call") {
      if (item.action?.query) searches.push(item.action.query);
      for (const s of item.action?.sources ?? []) {
        if (!s.url || seen.has(s.url)) continue;
        seen.add(s.url);
        sources.push({
          url: s.url,
          ...(s.title ? { title: s.title } : {}),
          domain: registrableDomain(s.url),
        });
      }
    } else if (item.type === "message") {
      for (const part of item.content ?? []) {
        if (part.type !== "output_text" || typeof part.text !== "string") continue;
        const offset = text.length;
        text += part.text;
        for (const a of part.annotations ?? []) {
          if (a.type !== "url_citation" || !a.url) continue;
          const cited =
            a.start_index != null && a.end_index != null
              ? text.slice(offset + a.start_index, offset + a.end_index)
              : undefined;
          citations.push({
            url: a.url,
            ...(a.title ? { title: a.title } : {}),
            domain: registrableDomain(a.url),
            ...(cited ? { citedText: cited } : {}),
          });
        }
      }
    }
  }
  const u = r.usage ?? {};
  return {
    text: text.trim(),
    citations,
    sources,
    searches,
    usage: {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.input_tokens_details?.cached_tokens ?? 0,
      cacheWriteTokens: 0,
      searches: r.output.filter((o) => o.type === "web_search_call").length,
      costUsd: null,
    },
    model: r.model ?? "",
    stopReason: r.status ?? null,
  };
}
