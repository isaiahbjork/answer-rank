import type { EngineSettings, Prompt } from "../config.ts";
import { hostOf, registrableDomain } from "../parse/domains.ts";
import { postJson, requireKey, type Fetch } from "./http.ts";
import { EngineError, type Answer, type Citation, type Engine, type Exchange, type Source } from "./types.ts";

/**
 * Gemini API generateContent with Grounding with Google Search. Bring your own key: written against
 * Google's documented shapes and tested on fixtures built from those docs, not run live in this repo.
 *
 * Grounding chunk URIs are redirect links (vertexaisearch.cloud.google.com/grounding-api-redirect/...),
 * and the chunk title holds the source's domain, so the domain is read from the title.
 * The search tool takes no location; a local question has to say where in its text.
 */
export function geminiRequest(settings: EngineSettings, prompt: Prompt) {
  return {
    contents: [{ role: "user", parts: [{ text: prompt.text }] }],
    tools: [{ google_search: {} }],
    ...(settings.max_tokens ? { generationConfig: { maxOutputTokens: settings.max_tokens } } : {}),
  };
}

export function geminiEngine(
  settings: EngineSettings,
  opts: { fetch?: Fetch; env?: NodeJS.ProcessEnv } = {},
): Engine {
  return {
    id: "gemini",
    model: settings.model,
    worstCaseUsd: 0.4,
    ready() {
      requireKey("GEMINI_API_KEY", opts.env);
    },
    async ask(prompt) {
      const key = requireKey("GEMINI_API_KEY", opts.env);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`;
      const ex = await postJson(url, { "x-goog-api-key": key }, geminiRequest(settings, prompt), {
        provider: "Gemini",
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      });
      return [ex];
    },
    parse: parseGemini,
  };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
      groundingSupports?: Array<{
        segment?: { startIndex?: number; endIndex?: number; text?: string };
        groundingChunkIndices?: number[];
      }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    toolUsePromptTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  modelVersion?: string;
}

function chunkDomain(web: { uri?: string; title?: string }): string {
  const title = web.title?.trim().toLowerCase() ?? "";
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(title)) return registrableDomain(title);
  const host = web.uri ? hostOf(web.uri) : "";
  return host && !host.endsWith("vertexaisearch.cloud.google.com") ? registrableDomain(host) : title || host;
}

export function parseGemini(exchanges: Exchange[]): Answer {
  const r = exchanges[0]?.response as GeminiResponse | undefined;
  const cand = r?.candidates?.[0];
  if (!r || !cand) throw new EngineError("recorded Gemini exchange has no candidates");
  const text = (cand.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  const gm = cand.groundingMetadata ?? {};
  const chunks = gm.groundingChunks ?? [];
  const sources: Source[] = chunks
    .filter((c) => c.web?.uri)
    .map((c) => ({
      url: c.web!.uri!,
      ...(c.web!.title ? { title: c.web!.title } : {}),
      domain: chunkDomain(c.web!),
    }));
  const citations: Citation[] = [];
  for (const s of gm.groundingSupports ?? []) {
    for (const i of s.groundingChunkIndices ?? []) {
      const web = chunks[i]?.web;
      if (!web?.uri) continue;
      citations.push({
        url: web.uri,
        ...(web.title ? { title: web.title } : {}),
        domain: chunkDomain(web),
        ...(s.segment?.text ? { citedText: s.segment.text } : {}),
      });
    }
  }
  const u = r.usageMetadata ?? {};
  return {
    text: text.trim(),
    citations,
    sources,
    searches: gm.webSearchQueries ?? [],
    usage: {
      inputTokens: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
      outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      cacheReadTokens: u.cachedContentTokenCount ?? 0,
      cacheWriteTokens: 0,
      searches: gm.webSearchQueries?.length ?? 0,
      costUsd: null,
    },
    model: r.modelVersion ?? "",
    stopReason: cand.finishReason ?? null,
  };
}
