import Anthropic from "@anthropic-ai/sdk";
import type { EngineSettings, Prompt } from "../config.ts";
import { registrableDomain } from "../parse/domains.ts";
import { claudeCostUsd, claudePrice, WEB_SEARCH_USD } from "../pricing.ts";
import { requireKey } from "./http.ts";
import { EngineError, type Answer, type Citation, type Engine, type Exchange, type Source } from "./types.ts";

/**
 * `basic` (web_search_20250305) is the default because it returns inline citations: which sentence
 * came from which page. The dynamic-filtering version (web_search_20260209) reads results inside code
 * execution, and its answers in our tests carried no citations at all, so cited domains could not be
 * measured. It is still there for studies that only need mentions.
 */
export function webSearchTool(settings: EngineSettings, prompt: Prompt): Anthropic.ToolUnion {
  const user_location = prompt.location
    ? {
        type: "approximate" as const,
        country: prompt.location.country,
        ...(prompt.location.city ? { city: prompt.location.city } : {}),
        ...(prompt.location.region ? { region: prompt.location.region } : {}),
        ...(prompt.location.timezone ? { timezone: prompt.location.timezone } : {}),
      }
    : undefined;
  const common = {
    name: "web_search" as const,
    max_uses: settings.max_searches ?? 5,
    ...(user_location ? { user_location } : {}),
  };
  return settings.search_tool === "dynamic"
    ? { type: "web_search_20260209", ...common }
    : { type: "web_search_20250305", ...common };
}

const DEFAULT_MAX_TOKENS = 16_000;

/**
 * The question goes in exactly as a person would type it: no system prompt, default sampling,
 * default thinking and effort. What is measured is what the API answers by default.
 */
export function claudeRequest(
  settings: EngineSettings,
  prompt: Prompt,
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: settings.model,
    max_tokens: settings.max_tokens ?? DEFAULT_MAX_TOKENS,
    messages: [{ role: "user", content: prompt.text }],
    tools: [webSearchTool(settings, prompt)],
  };
}

const MAX_CONTINUATIONS = 2;
/** Tokens one search adds to the context, at the high end of what the recorded run saw. */
const TOKENS_PER_SEARCH = 20_000;

/**
 * The estimate the spending cap checks before an answer starts: on the first request and on every
 * allowed continuation, every search used and the full max_tokens of output (thinking is billed as
 * output). It is an estimate, not a guarantee: a search that returns unusually long pages costs more.
 * The recorded run's answers averaged about 4% of it.
 */
export function claudeWorstCaseUsd(settings: EngineSettings): number {
  const p = claudePrice(settings.model) ?? { input: 5, output: 25 };
  const searches = settings.max_searches ?? 5;
  const output = settings.max_tokens ?? DEFAULT_MAX_TOKENS;
  const turn =
    ((searches * TOKENS_PER_SEARCH + 5_000) * p.input + output * p.output) / 1e6 + searches * WEB_SEARCH_USD;
  return turn * (1 + MAX_CONTINUATIONS);
}

export function claudeEngine(settings: EngineSettings, opts: { client?: Anthropic } = {}): Engine {
  let client = opts.client;
  return {
    id: "claude",
    model: settings.model,
    worstCaseUsd: claudeWorstCaseUsd(settings),
    ready() {
      if (!client) requireKey("ANTHROPIC_API_KEY");
    },
    async ask(prompt) {
      client ??= new Anthropic({ apiKey: requireKey("ANTHROPIC_API_KEY"), maxRetries: 4, timeout: 300_000 });
      const first = claudeRequest(settings, prompt);
      const exchanges: Exchange[] = [];
      // The assistant turn so far: each continuation returns only its new blocks, so they are added up.
      const turnSoFar: Anthropic.ContentBlockParam[] = [];
      let request = first;
      for (let turn = 0; ; turn++) {
        const started = Date.now();
        let response: Anthropic.Message;
        try {
          response = await client.messages.create(request);
        } catch (e) {
          if (e instanceof Anthropic.APIError) {
            const hint =
              e.status === 401
                ? " Check ANTHROPIC_API_KEY."
                : e.status === 404
                  ? " Check the model name."
                  : "";
            const err = new EngineError(
              `Claude returned HTTP ${e.status ?? "error"}: ${e.message}.${hint}`,
              e.status,
            );
            err.exchanges = exchanges;
            throw err;
          }
          if (exchanges.length) {
            const err = new EngineError(`Claude: ${(e as Error).message}`);
            err.exchanges = exchanges;
            throw err;
          }
          throw e;
        }
        exchanges.push({ request, response, status: 200, ms: Date.now() - started });
        // A long server-side search loop can pause; sending the turn back resumes it.
        if (response.stop_reason !== "pause_turn" || turn >= MAX_CONTINUATIONS) break;
        turnSoFar.push(...(response.content as Anthropic.ContentBlockParam[]));
        request = {
          ...first,
          messages: [first.messages[0]!, { role: "assistant", content: [...turnSoFar] }],
        };
      }
      return exchanges;
    },
    parse: parseClaude,
  };
}

function isMessage(x: unknown): x is Anthropic.Message {
  return !!x && typeof x === "object" && (x as { type?: unknown }).type === "message";
}

/** Reduce one or more Messages API responses (a turn plus any continuations) to an Answer. */
export function parseClaude(exchanges: Exchange[]): Answer {
  let text = "";
  const citations: Citation[] = [];
  const sources: Source[] = [];
  const searches: string[] = [];
  const seenSource = new Set<string>();
  let input = 0,
    output = 0,
    cacheRead = 0,
    cacheWrite = 0,
    searchCount = 0;
  let model = "";
  let stopReason: string | null = null;

  for (const ex of exchanges) {
    const msg = ex.response;
    if (!isMessage(msg)) throw new EngineError("recorded Claude exchange is not a Messages API response");
    model = msg.model;
    stopReason = msg.stop_reason;
    const u = msg.usage;
    input += u.input_tokens;
    output += u.output_tokens;
    cacheRead += u.cache_read_input_tokens ?? 0;
    cacheWrite += u.cache_creation_input_tokens ?? 0;
    searchCount += u.server_tool_use?.web_search_requests ?? 0;

    for (const block of msg.content) {
      if (block.type === "text") {
        text += block.text;
        for (const c of block.citations ?? []) {
          if (c.type !== "web_search_result_location") continue;
          citations.push({
            url: c.url,
            ...(c.title ? { title: c.title } : {}),
            domain: registrableDomain(c.url),
            citedText: c.cited_text,
          });
        }
      } else if (block.type === "server_tool_use" && block.name === "web_search") {
        const q = (block.input as { query?: unknown } | null)?.query;
        if (typeof q === "string") searches.push(q);
      } else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
        for (const r of block.content) {
          if (seenSource.has(r.url)) continue;
          seenSource.add(r.url);
          sources.push({ url: r.url, title: r.title, domain: registrableDomain(r.url) });
        }
      }
    }
  }
  return {
    text: text.trim(),
    citations,
    sources,
    searches,
    usage: {
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      searches: searchCount,
      costUsd: claudeCostUsd(model, { input, output, cacheRead, cacheWrite, searches: searchCount }),
    },
    model,
    stopReason,
  };
}
