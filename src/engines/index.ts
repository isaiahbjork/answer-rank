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

export const ENGINE_LABEL: Record<EngineId, string> = {
  claude: "Claude",
  openai: "ChatGPT (OpenAI API)",
  gemini: "Gemini",
  perplexity: "Perplexity",
};
