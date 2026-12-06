import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseStudy, type Study } from "../src/config.ts";
import type { Exchange } from "../src/engines/types.ts";

export const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));

export const exchange = (response: unknown, request: unknown = {}): Exchange => ({
  request,
  response,
  status: 200,
  ms: 1,
});

export function smallStudy(over: Partial<Record<string, unknown>> = {}): Study {
  return parseStudy({
    id: "grinders",
    name: "Grinders",
    samples: 3,
    engines: { claude: { model: "claude-sonnet-5-5" } },
    brands: [
      { name: "Baratza", aliases: ["Encore ESP"], domains: ["baratza.com"] },
      { name: "Fellow", case: true, aliases: [{ text: "Opus", case: true }] },
      { name: "Eureka", case: true, aliases: ["Mignon"] },
      { name: "Turin", case: true, aliases: ["DF64", "DF54"] },
    ],
    prompts: [
      { id: "best", kind: "discovery", text: "What's the best espresso grinder?" },
      { id: "quiet", kind: "discovery", text: "What's a quiet espresso grinder?" },
      { id: "encore-vs-opus", kind: "comparison", text: "Encore ESP or Fellow Opus?" },
    ],
    ...over,
  });
}
