import type { EngineId, EngineSettings } from "../config.ts";
import { claudeEngine, parseClaude } from "./claude.ts";
import { geminiEngine, parseGemini } from "./gemini.ts";
import { openaiEngine, parseOpenAI } from "./openai.ts";
import { parsePerplexity, perplexityEngine } from "./perplexity.ts";
import type { Answer, Engine, Exchange } from "./types.ts";

export function makeEngine(id: EngineId, settings: EngineSettings): Engine {
  switch (id) {
    case "claude":
      return claudeEngine(settings);
    case "openai":
      return openaiEngine(settings);
    case "gemini":
      return geminiEngine(settings);
    case "perplexity":
      return perplexityEngine(settings);
  }
}

const PARSERS: Record<EngineId, (ex: Exchange[]) => Answer> = {
  claude: parseClaude,
  openai: parseOpenAI,
  gemini: parseGemini,
  perplexity: parsePerplexity,
};

export function parseExchanges(id: EngineId, exchanges: Exchange[]): Answer {
  return PARSERS[id](exchanges);
}

/**
 * Stop reasons that mean the answer did not finish: cut off at the token limit, refused, filtered, or
 * still paused after the allowed continuations. Each provider names them differently.
 */
const UNFINISHED: Record<EngineId, Set<string>> = {
  claude: new Set(["max_tokens", "refusal", "pause_turn", "model_context_window_exceeded"]),
  openai: new Set(["incomplete", "failed", "cancelled", "in_progress"]),
  gemini: new Set(["MAX_TOKENS", "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "OTHER"]),
  perplexity: new Set(["length"]),
};

/** Why an answer can't be scored as a real answer, or null when it can. */
export function unfinished(id: EngineId, answer: Answer): string | null {
  if (answer.stopReason && UNFINISHED[id].has(answer.stopReason))
    return `the answer did not finish (stop reason ${answer.stopReason})`;
  if (!answer.text.trim()) return "the answer has no text";
  return null;
}

export const ENGINE_LABEL: Record<EngineId, string> = {
  claude: "Claude",
  openai: "ChatGPT (OpenAI API)",
  gemini: "Gemini",
  perplexity: "Perplexity",
};
