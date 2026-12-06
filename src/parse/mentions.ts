import type { Alias, Brand } from "../config.ts";

export interface Mention {
  brand: string;
  /** Character offset in the text. */
  index: number;
  /** The text that matched. */
  matched: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * One alias as a pattern: matched on word boundaries (letters and digits, any script), with spaces
 * matching any run of spaces or hyphens ("Encore ESP", "Encore-ESP"), hyphens optional ("DF-64", "DF64")
 * and apostrophes optional or curly ("De'Longhi", "DeLonghi", "De’Longhi").
 */
function aliasSource(text: string): string {
  return text
    .trim()
    .split("")
    .map((ch) => {
      if (/\s/.test(ch)) return "[\\s\\u00a0-]+";
      if (ch === "-") return "[\\s\\u00a0-]?";
      if (ch === "'" || ch === "’") return "['’]?";
      return escape(ch);
    })
    .join("");
}

function aliasRegex(a: Alias): RegExp {
  const text = typeof a === "string" ? a : a.text;
  const flags = typeof a === "string" ? "giu" : "gu";
  return new RegExp(`(?<![\\p{L}\\p{N}])${aliasSource(text)}(?![\\p{L}\\p{N}])`, flags);
}

/** Blank out URLs (keeping offsets) so a domain like baratza.com in a link is not counted as a mention. */
function maskUrls(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s)\]]+|\]\([^)]*\)/g, (m) => " ".repeat(m.length));
}

export interface BrandMatcher {
  /** Every mention, in text order. Overlapping matches for one brand count once. */
  find(text: string): Mention[];
  /** Brands named in the text, in order of first mention. */
  brandsIn(text: string): string[];
  names: string[];
}

export function brandMatcher(brands: Brand[]): BrandMatcher {
  const compiled = brands.map((b) => ({
    name: b.name,
    patterns: [b.case ? { text: b.name, case: true as const } : b.name, ...b.aliases].map((a) =>
      aliasRegex(a),
    ),
  }));
  function find(text: string): Mention[] {
    const masked = maskUrls(text);
    const out: Mention[] = [];
    for (const b of compiled) {
      const spans: Array<[number, number]> = [];
      for (const re of b.patterns) {
        for (const m of masked.matchAll(re)) {
          const start = m.index!;
          const end = start + m[0].length;
          if (spans.some(([s, e]) => start < e && end > s)) continue;
          spans.push([start, end]);
          out.push({ brand: b.name, index: start, matched: m[0] });
        }
      }
    }
    return out.sort((a, b) => a.index - b.index || a.brand.localeCompare(b.brand));
  }
  return {
    names: brands.map((b) => b.name),
    find,
    brandsIn(text) {
      const seen: string[] = [];
      for (const m of find(text)) if (!seen.includes(m.brand)) seen.push(m.brand);
      return seen;
    },
  };
}
