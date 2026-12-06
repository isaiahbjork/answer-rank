/**
 * Structured data has to describe what the page shows. Google's structured-data guidelines say not to
 * mark up content that isn't visible to readers, and an answer engine that quotes your JSON-LD is
 * quoting the markup, not the page. This takes every claim a reader could check (names, addresses,
 * phone numbers, ratings, FAQ answers, opening hours) and looks for it in the page's visible text.
 */

export type ClaimKind = "text" | "phone" | "number" | "time" | "year";

export interface Claim {
  /** e.g. RoofingContractor.aggregateRating.reviewCount */
  path: string;
  value: string;
  kind: ClaimKind;
}

export interface ClaimResult extends Claim {
  found: boolean;
  /** How it was matched, or what was looked for. */
  how: string;
}

export interface JsonLdResult {
  blocks: number;
  types: string[];
  errors: string[];
  claims: ClaimResult[];
  /** Fields left out on purpose: URLs, ids, codes and values a reader never sees as text. */
  skipped: number;
}

const TEXT_KEYS = new Set(
  (
    "name headline alternateName description streetAddress addressLocality postalCode text " +
    "servesCuisine jobTitle award slogan brand author category model"
  ).split(" "),
);
const NUMBER_KEYS = new Set(
  "ratingValue reviewCount ratingCount price lowPrice highPrice bestRating".split(" "),
);
const SKIP_KEYS = new Set(
  (
    "@context @id url image logo sameAs addressCountry addressRegion priceRange priceCurrency " +
    "acceptsReservations availability itemCondition dateModified datePublished inLanguage contentUrl " +
    "thumbnailUrl embedUrl hasMap geo latitude longitude dayOfWeek worstRating isAccessibleForFree " +
    "mainEntityOfPage potentialAction target"
  ).split(" "),
);

function typeName(node: Record<string, unknown>): string {
  const t = node["@type"];
  return Array.isArray(t) ? String(t[0]) : typeof t === "string" ? t : "Thing";
}

export function extractClaims(blocks: string[]): {
  claims: Claim[];
  types: string[];
  errors: string[];
  skipped: number;
} {
  const claims: Claim[] = [];
  const types = new Set<string>();
  const errors: string[] = [];
  let skipped = 0;

  function visit(value: unknown, path: string, key: string): void {
    if (Array.isArray(value)) {
      value.forEach((v) => visit(v, path, key));
      return;
    }
    if (value && typeof value === "object") {
      const node = value as Record<string, unknown>;
      const here = "@type" in node ? (path ? `${path}.${typeName(node)}` : typeName(node)) : path;
      if ("@type" in node) types.add(typeName(node));
      for (const [k, v] of Object.entries(node)) {
        if (k === "@type") continue;
        if (k === "@graph") {
          visit(v, "", k);
          continue;
        }
        visit(v, here ? `${here}.${k}` : k, k);
      }
      return;
    }
    if (value === null || value === undefined || value === "") return;
    const s = String(value).trim();
    if (SKIP_KEYS.has(key) || /^https?:\/\//.test(s)) {
      skipped++;
      return;
    }
    if (key === "telephone" || key === "faxNumber") claims.push({ path, value: s, kind: "phone" });
    else if (NUMBER_KEYS.has(key)) claims.push({ path, value: s, kind: "number" });
    else if (key === "openingHours" || key === "opens" || key === "closes")
      claims.push({ path, value: s, kind: "time" });
    else if (key === "foundingDate" || key === "copyrightYear")
      claims.push({ path, value: s.slice(0, 4), kind: "year" });
    else if (TEXT_KEYS.has(key)) claims.push({ path, value: s, kind: "text" });
    else skipped++;
  }

  for (const raw of blocks) {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      errors.push(`a JSON-LD block is not valid JSON: ${(e as Error).message}`);
      continue;
    }
    visit(json, "", "");
  }
  return { claims, types: [...types], errors, skipped };
}

/** Lowercase letters and digits only, words separated by one space. */
export function plain(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function timeForms(hhmm: string): string[] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return [hhmm];
  const h = Number(m[1]),
    min = m[2]!;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const ampm = h < 12 ? "am" : "pm";
  const forms = [
    `${h}:${min}`,
    `${String(h).padStart(2, "0")}:${min}`,
    `${h12}:${min} ${ampm}`,
    `${h12}:${min}${ampm}`,
  ];
  if (min === "00") forms.push(`${h12}${ampm}`, `${h12} ${ampm}`, `${h12} ${ampm[0]}.m.`, `${h12}${ampm[0]}`);
  if (h === 12 && min === "00") forms.push("noon");
  return forms;
}

const PHONE_SEP = "[\\s().\u2010-\u2013-]{0,3}";

/**
 * The digits a page could show for a phone number in national format. An international number
 * ("+49 30 1234567") loses its country code; with no country table, codes of 1, 2 and 3 digits are all
 * tried. A leading trunk 0 and a "(0)" are dropped, since the match allows the 0 back.
 */
export function phoneForms(value: string): string[] {
  const v = value.replace(/\(0\)/g, "");
  const digits = v.replace(/\D/g, "");
  const intl = /^\s*(\+|00)/.test(v);
  const forms = intl
    ? [1, 2, 3].map((cc) => digits.replace(/^00/, "").slice(cc))
    : [digits, digits.slice(-10)];
  return [...new Set(forms.map((d) => d.replace(/^0/, "")))].filter((d) => d.length >= 7);
}

export function checkClaim(claim: Claim, visibleText: string): ClaimResult {
  const text = visibleText.toLowerCase();
  switch (claim.kind) {
    case "phone": {
      // The national number's digits in order, with any punctuation a page might put between them,
      // and an optional trunk 0: "+44 20 7946 0958" in the markup matches "020 7946 0958" on the page.
      const forms = phoneForms(claim.value);
      const found = forms.some((d) =>
        new RegExp(`(?<!\\d)(?:0${PHONE_SEP})?${d.split("").join(PHONE_SEP)}(?!\\d)`).test(text),
      );
      return { ...claim, found, how: `digits ${forms.join(" or ")}` };
    }
    case "number": {
      const n = Number(claim.value);
      const forms = Number.isFinite(n) ? [claim.value, n.toLocaleString("en-US"), String(n)] : [claim.value];
      const found = forms.some((f) =>
        new RegExp(`(^|[^\\d.,])${f.replace(/[.,]/g, "\\$&")}(?![\\d]|[.,]\\d)`).test(text),
      );
      return { ...claim, found, how: `the number ${claim.value}` };
    }
    case "year": {
      const found = new RegExp(`(^|\\D)${claim.value}(\\D|$)`).test(text);
      return { ...claim, found, how: `the year ${claim.value}` };
    }
    case "time": {
      const times = claim.value.match(/\d{1,2}:\d{2}/g) ?? [];
      if (times.length === 0) return { ...claim, found: false, how: "a time" };
      const compact = text.replace(/\s+/g, " ");
      const missing = times.filter((t) => !timeForms(t).some((f) => compact.includes(f)));
      return {
        ...claim,
        found: missing.length === 0,
        how: missing.length ? `times ${missing.join(", ")}` : `times ${times.join(", ")}`,
      };
    }
    case "text": {
      const want = plain(claim.value);
      const have = plain(visibleText);
      if (!want) return { ...claim, found: true, how: "empty" };
      if (have.includes(want)) return { ...claim, found: true, how: "exact text" };
      // "Minneapolis, MN": a place written with its region code. Each part of three letters or more must appear.
      const parts = claim.value
        .split(/,\s*/)
        .map(plain)
        .filter((p) => p.length >= 3);
      if (claim.value.includes(",") && parts.length && claim.value.length < 60) {
        const all = parts.every((p) => have.includes(p));
        return { ...claim, found: all, how: `each part (${parts.join(" / ")})` };
      }
      // Long answers and descriptions: accept light rewording, not a different claim.
      const tokens = want.split(" ");
      if (tokens.length >= 12) {
        const bag = new Set(have.split(" "));
        const share = tokens.filter((t) => bag.has(t)).length / tokens.length;
        return { ...claim, found: share >= 0.9, how: `${Math.round(share * 100)}% of its words` };
      }
      return { ...claim, found: false, how: "exact text" };
    }
  }
}

export function checkJsonLd(blocks: string[], visibleText: string): JsonLdResult {
  const { claims, types, errors, skipped } = extractClaims(blocks);
  return {
    blocks: blocks.length,
    types,
    errors,
    claims: claims.map((c) => checkClaim(c, visibleText)),
    skipped,
  };
}
