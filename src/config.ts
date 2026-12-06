import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

/** An alias is a plain string (case-insensitive) or `{ text, case: true }` for words that are also ordinary words. */
const Alias = z.union([
  z.string().min(2),
  z.object({ text: z.string().min(2), case: z.literal(true) }).strict(),
]);

const Brand = z
  .object({
    name: z.string().min(1),
    /** Match the name itself case-sensitively (for names that are also ordinary words: "Fellow", "Niche"). */
    case: z.literal(true).optional(),
    aliases: z.array(Alias).default([]),
    domains: z
      .array(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "a bare domain like baratza.com"))
      .default([]),
  })
  .strict();

const Location = z
  .object({
    country: z.string().regex(/^[A-Z]{2}$/, "a two-letter ISO country code like GB"),
    city: z.string().optional(),
    region: z.string().optional(),
    timezone: z.string().optional(),
  })
  .strict();

const PromptKind = z.enum(["discovery", "comparison", "local"]);

const Prompt = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/, "lowercase letters, digits and dashes"),
    kind: PromptKind,
    text: z.string().min(5),
    location: Location.optional(),
  })
  .strict();

const EngineSettings = z
  .object({
    model: z.string().min(1),
    max_searches: z.number().int().min(1).max(20).optional(),
    max_tokens: z.number().int().min(256).max(64_000).optional(),
    /** Claude only: "basic" (inline citations, the default) or "dynamic" (results filtered in code). */
    search_tool: z.enum(["basic", "dynamic"]).optional(),
  })
  .strict();

export const ENGINE_IDS = ["claude", "openai", "gemini", "perplexity"] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

const Study = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    /** The dashboard's title: a sentence, not a label. */
    headline: z.string().optional(),
    /** The brand the gap view opens on. A client's study names their own brand here. */
    focus: z.string().optional(),
    samples: z.number().int().min(1).max(20).default(5),
    engines: z.partialRecord(z.enum(ENGINE_IDS), EngineSettings),
    brands: z.array(Brand).min(2),
    prompts: z.array(Prompt).min(1),
  })
  .strict()
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    for (const [i, p] of s.prompts.entries()) {
      if (seen.has(p.id))
        ctx.addIssue({
          code: "custom",
          path: ["prompts", i, "id"],
          message: `duplicate prompt id "${p.id}"`,
        });
      seen.add(p.id);
    }
    const names = new Set<string>();
    for (const [i, b] of s.brands.entries()) {
      if (names.has(b.name.toLowerCase()))
        ctx.addIssue({ code: "custom", path: ["brands", i, "name"], message: `duplicate brand "${b.name}"` });
      names.add(b.name.toLowerCase());
    }
    if (s.focus && !names.has(s.focus.toLowerCase()))
      ctx.addIssue({
        code: "custom",
        path: ["focus"],
        message: `focus "${s.focus}" is not one of the brands`,
      });
    if (Object.keys(s.engines).length === 0)
      ctx.addIssue({ code: "custom", path: ["engines"], message: "name at least one engine" });
  });

export type Study = z.infer<typeof Study>;
export type Brand = z.infer<typeof Brand>;
export type Prompt = z.infer<typeof Prompt>;
export type PromptKind = z.infer<typeof PromptKind>;
export type Location = z.infer<typeof Location>;
export type EngineSettings = z.infer<typeof EngineSettings>;
export type Alias = z.infer<typeof Alias>;

const Site = z
  .object({
    url: z.url({ protocol: /^https?$/ }),
    label: z.string().optional(),
  })
  .strict();
const Sites = z
  .object({
    /** One line on what the sites are, shown above the audit on the dashboard. */
    about: z.string().optional(),
    sites: z.array(Site).min(1),
  })
  .strict();
export type Site = z.infer<typeof Site>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

function formatIssues(file: string, error: z.ZodError): string {
  const lines = error.issues.map((i) => `  ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`);
  return `${file} is not a valid config:\n${lines.join("\n")}`;
}

function readYaml(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new ConfigError(`cannot read ${file}`);
  }
  try {
    return parseYaml(text);
  } catch (e) {
    throw new ConfigError(`${file} is not valid YAML: ${(e as Error).message}`);
  }
}

export function parseStudy(raw: unknown, file = "study"): Study {
  const r = Study.safeParse(raw);
  if (!r.success) throw new ConfigError(formatIssues(file, r.error));
  return r.data;
}

export function loadStudy(file: string): Study {
  return parseStudy(readYaml(file), file);
}

export function loadSitesFile(file: string): z.infer<typeof Sites> {
  const r = Sites.safeParse(readYaml(file));
  if (!r.success) throw new ConfigError(formatIssues(file, r.error));
  return r.data;
}

export function loadSites(file: string): Site[] {
  return loadSitesFile(file).sites;
}
