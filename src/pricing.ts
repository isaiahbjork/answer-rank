/**
 * Claude list prices in US dollars per million tokens, as published on 2026-12-06,
 * plus the web search fee ($10 per 1,000 searches). Cache writes are the 5-minute rate.
 */
const CLAUDE: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export const WEB_SEARCH_USD = 0.01;

export function claudePrice(model: string) {
  return CLAUDE[model] ?? null;
}

export function claudeCostUsd(
  model: string,
  u: { input: number; output: number; cacheRead: number; cacheWrite: number; searches: number },
): number | null {
  const p = CLAUDE[model];
  if (!p) return null;
  const tokens =
    (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
  return tokens + u.searches * WEB_SEARCH_USD;
}
