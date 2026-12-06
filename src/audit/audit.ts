import { BOTS, BROWSER_UA, type Bot } from "./bots.ts";
import type { Fetched, Fetcher } from "./fetch.ts";
import { countWords, pageFacts, type PageFacts } from "./html.ts";
import { checkJsonLd, type JsonLdResult } from "./jsonld.ts";
import { coverage, type Renderer } from "./render.ts";
import { isAllowed, parseRobots, type Robots } from "./robots.ts";

/**
 * "documented": a standard or the engines' own docs describe the mechanism (robots.txt tokens, crawler
 * user agents, noindex, sitemaps, structured-data rules). "experiment": reasonable, but no answer
 * engine documents it (text present without JavaScript, llms.txt). The dashboard shows the label.
 */
/** How many sitemaps one check reads, index files included. */
const MAX_SITEMAPS = 50;

export type Label = "documented" | "experiment";
export type Status = "pass" | "warn" | "fail" | "info";

export interface Check {
  id: string;
  title: string;
  label: Label;
  status: Status;
  summary: string;
  details: string[];
  source?: string;
}

export interface BotResult {
  token: string;
  vendor: string;
  purpose: Bot["purpose"];
  allowed: boolean;
  /** "robots.txt line 4: Disallow: /", or why it's allowed by default. */
  because: string;
  probe: { status: number; blocked: boolean; note: string } | null;
}

export interface SiteAudit {
  url: string;
  label: string;
  auditedAt: string;
  status: number;
  finalUrl: string;
  ms: number;
  bytes: number;
  facts: Omit<PageFacts, "text" | "jsonLd">;
  robots: { url: string; status: number; state: "found" | "missing" | "unreachable"; sitemaps: string[] };
  bots: BotResult[];
  jsonld: JsonLdResult;
  render: { renderedWords: number; coverage: number; missing: string[] } | null;
  checks: Check[];
}

export interface AuditOptions {
  fetcher: Fetcher;
  renderer?: Renderer | null;
  probe?: boolean;
  /** Pause between requests to the same host, in ms. */
  delayMs?: number;
  now?: () => Date;
}

const CHALLENGE = /just a moment\.\.\.|attention required! \| cloudflare|cf-chl-|captcha|access denied/i;

function robotsState(f: Fetched): "found" | "missing" | "unreachable" {
  if (f.status >= 200 && f.status < 300) return "found";
  if (f.status >= 400 && f.status < 500) return "missing";
  return "unreachable";
}

export async function auditSite(url: string, label: string, opts: AuditOptions): Promise<SiteAudit> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const pause = () => sleep(opts.delayMs ?? 250);
  const get = opts.fetcher;
  const now = opts.now ?? (() => new Date());

  const page = await get(url, BROWSER_UA);
  if (page.status === 0) throw new Error(`could not fetch ${url}: ${page.error}`);
  const base = new URL(page.finalUrl);
  const facts = pageFacts(page.text);
  const checks: Check[] = [];

  // robots.txt lives at the origin root, whatever path the site is served from.
  await pause();
  const robotsUrl = `${base.origin}/robots.txt`;
  const robotsRes = await get(robotsUrl);
  const state = robotsState(robotsRes);
  const robots: Robots = state === "found" ? parseRobots(robotsRes.text) : { groups: [], sitemaps: [] };
  const path = base.pathname + base.search;

  const bots: BotResult[] = [];
  for (const bot of BOTS) {
    let allowed: boolean;
    let because: string;
    if (state === "missing") {
      allowed = true;
      because = `no robots.txt (HTTP ${robotsRes.status}): everything is allowed`;
    } else if (state === "unreachable") {
      allowed = false;
      because = `robots.txt unreachable (${robotsRes.status || robotsRes.error}): crawlers assume everything is disallowed`;
    } else {
      const v = isAllowed(robots, bot.token, path);
      allowed = v.allowed;
      because = v.rule
        ? `robots.txt line ${v.rule.line}: ${v.rule.allow ? "Allow" : "Disallow"}: ${v.rule.pattern} (group ${v.matchedAgent})`
        : v.matchedAgent
          ? `no rule in the ${v.matchedAgent === "*" ? "*" : v.matchedAgent} group matches this path`
          : "no group applies";
    }
    bots.push({ token: bot.token, vendor: bot.vendor, purpose: bot.purpose, allowed, because, probe: null });
  }

  const pagesDisallowed = bots.filter((b) => !b.allowed && b.purpose !== "training");
  const trainingDisallowed = bots.filter((b) => !b.allowed && b.purpose === "training");
  const projectSite =
    base.hostname.endsWith(".github.io") && base.pathname.split("/").filter(Boolean).length > 0;
  checks.push({
    id: "robots",
    title: "AI crawlers allowed by robots.txt",
    label: "documented",
    status: pagesDisallowed.length ? "fail" : "pass",
    summary: pagesDisallowed.length
      ? `Blocks ${pagesDisallowed.map((b) => b.token).join(", ")}: this page can't appear in those engines' answers.`
      : state === "missing"
        ? `No robots.txt at ${robotsUrl} (HTTP ${robotsRes.status}), so every crawler may fetch this page.`
        : trainingDisallowed.length
          ? `Search and answer crawlers are allowed; training crawlers (${trainingDisallowed.map((b) => b.token).join(", ")}) are blocked, which doesn't affect answers.`
          : "Every AI search, answer and training crawler checked may fetch this page.",
    details: [
      ...(projectSite
        ? [
            `${base.hostname}${base.pathname} is a GitHub Pages project site: crawlers read ${robotsUrl}, which only the ${base.hostname} repository can publish.`,
          ]
        : []),
      ...bots.map((b) => {
        const said = BOTS.find((x) => x.token === b.token)!.robots;
        // A person asked for the page, so these vendors say a Disallow may not stop the fetch.
        const caveat =
          !b.allowed && said === "may not apply"
            ? " (OpenAI says robots.txt may not apply to it)"
            : !b.allowed && said === "generally ignores"
              ? " (Perplexity says it generally ignores robots.txt)"
              : "";
        return `${b.token} (${b.vendor}, ${b.purpose}): ${b.allowed ? "allowed" : "BLOCKED"}: ${b.because}${caveat}`;
      }),
      "OpenAI says robots.txt may not apply to ChatGPT-User and Perplexity says Perplexity-User generally ignores it, since a person asked for the page; Anthropic says ClaudeBot, Claude-User and Claude-SearchBot all follow it.",
    ],
    source: "https://www.rfc-editor.org/rfc/rfc9309",
  });

  if (opts.probe !== false) {
    await pause();
    const baseline = await get(page.finalUrl, BROWSER_UA);
    const baseWords = countWords(pageFacts(baseline.text).text);
    for (const bot of BOTS) {
      if (!bot.userAgent) continue;
      await pause();
      const r = await get(page.finalUrl, bot.userAgent);
      const words = countWords(pageFacts(r.text).text);
      const challenged =
        r.headers["cf-mitigated"] === "challenge" ||
        (CHALLENGE.test(r.text) && !CHALLENGE.test(baseline.text));
      const blocked =
        r.status !== baseline.status ||
        r.status >= 400 ||
        challenged ||
        (baseWords > 50 && words < baseWords * 0.2);
      const note = blocked
        ? challenged
          ? `got a bot challenge (HTTP ${r.status})`
          : r.status !== baseline.status
            ? `HTTP ${r.status}, a browser gets ${baseline.status}`
            : `HTTP ${r.status}, ${words} words, a browser gets ${baseWords}`
        : `HTTP ${r.status}, same page`;
      const row = bots.find((b) => b.token === bot.token)!;
      row.probe = { status: r.status, blocked, note };
    }
    const blockedByServer = bots.filter((b) => b.probe?.blocked);
    checks.push({
      id: "cdn",
      title: "Crawler user agents get the same page",
      label: "documented",
      status: blockedByServer.length ? "fail" : "pass",
      summary: blockedByServer.length
        ? `The server or CDN treats ${blockedByServer.map((b) => b.token).join(", ")} differently from a browser, whatever robots.txt says.`
        : `Every crawler user agent got the same page as a browser (HTTP ${baseline.status}).`,
      details: [
        ...bots.filter((b) => b.probe).map((b) => `${b.token}: ${b.probe!.note}`),
        "Checks the user agent only. Real crawlers also come from their vendors' published IP ranges, which a CDN can check and this can't reproduce.",
      ],
    });
  }

  const directives = [facts.metaRobots, page.headers["x-robots-tag"] ?? ""].join(",").toLowerCase();
  const blocking = ["noindex", "none", "nosnippet"].filter((d) =>
    new RegExp(`(^|[\\s,:])${d}([\\s,]|$)`).test(directives),
  );
  checks.push({
    id: "directives",
    title: "No noindex or nosnippet",
    label: "documented",
    status: blocking.length ? "fail" : "pass",
    summary: blocking.length
      ? `The page says ${blocking.join(", ")} (meta robots or X-Robots-Tag): search engines drop it or won't quote it.`
      : "No meta robots or X-Robots-Tag directive keeps the page out of search or snippets.",
    details: [
      `meta robots: ${facts.metaRobots || "(none)"}`,
      `X-Robots-Tag: ${page.headers["x-robots-tag"] ?? "(none)"}`,
    ],
    source: "https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag",
  });

  // Sitemaps: the ones robots.txt names, then sitemap.xml beside the page and at the root.
  const candidates = [
    ...new Set([...robots.sitemaps, new URL("sitemap.xml", base).href, `${base.origin}/sitemap.xml`]),
  ];
  // A sitemap index (WordPress, Yoast and Shopify all publish one) is followed down to its URL lists.
  const locs = (xml: string) =>
    [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
  const same = (u: string) => u.replace(/\/$/, "") === page.finalUrl.replace(/\/$/, "");
  let root: string | null = null;
  let listedIn: string | null = null;
  let urlCount = 0;
  const read: string[] = [];
  for (const c of candidates) {
    await pause();
    const r = await get(c);
    if (r.status !== 200 || !/<(urlset|sitemapindex)[\s>]/.test(r.text)) continue;
    root = c;
    const queue: Array<{ url: string; xml: string }> = [{ url: c, xml: r.text }];
    while (queue.length && !listedIn && read.length < MAX_SITEMAPS) {
      const { url, xml } = queue.shift()!;
      read.push(url);
      if (/<sitemapindex[\s>]/.test(xml)) {
        for (const child of locs(xml).slice(0, MAX_SITEMAPS)) {
          if (read.length + queue.length >= MAX_SITEMAPS) break;
          await pause();
          const sub = await get(child);
          if (sub.status === 200 && /<(urlset|sitemapindex)[\s>]/.test(sub.text))
            queue.push({ url: child, xml: sub.text });
        }
      } else {
        const urls = locs(xml);
        urlCount += urls.length;
        if (urls.some(same)) listedIn = url;
      }
    }
    break;
  }
  checks.push({
    id: "sitemap",
    title: "Listed in a sitemap",
    label: "documented",
    status: listedIn ? "pass" : "warn",
    summary: listedIn
      ? `${listedIn} lists this page${listedIn !== root ? ` (through the index ${root})` : ""}.`
      : root
        ? `${root} exists (${urlCount} URLs${read.length > 1 ? ` in ${read.length} sitemaps` : ""}) but doesn't list this page.`
        : "No sitemap found in robots.txt, beside the page or at the root.",
    details: [
      `looked at: ${candidates.join(", ")}`,
      ...(read.length > 1 ? [`read: ${read.join(", ")}`] : []),
    ],
    source: "https://www.sitemaps.org/protocol.html",
  });

  // Text without JavaScript.
  let render: SiteAudit["render"] = null;
  if (opts.renderer) {
    const rendered = await opts.renderer.text(page.finalUrl);
    const cov = coverage(facts.text, rendered);
    render = { renderedWords: countWords(rendered), coverage: cov.coverage, missing: cov.missing };
  }
  const thin = facts.emptyShell || facts.words < 50;
  checks.push({
    id: "no-js",
    title: "Readable without JavaScript",
    label: "experiment",
    status: thin
      ? "fail"
      : render && render.coverage < 0.8
        ? render.coverage < 0.5
          ? "fail"
          : "warn"
        : "pass",
    summary: thin
      ? `The HTML holds ${facts.words} words${facts.emptyShell ? " and an empty app mount point" : ""}: a crawler that doesn't run JavaScript sees an empty page${render ? `, where a browser shows ${render.renderedWords.toLocaleString("en-US")} words` : ""}.`
      : render
        ? `${facts.words.toLocaleString("en-US")} words are in the HTML; ${Math.round(render.coverage * 100)}% of what a browser shows after JavaScript runs (${render.renderedWords.toLocaleString("en-US")} words) is already there.`
        : `${facts.words.toLocaleString("en-US")} words are in the HTML before any JavaScript runs.`,
    details: [
      "Googlebot runs JavaScript (Google documents this). OpenAI, Anthropic and Perplexity don't document whether their crawlers do, so text that only appears after JavaScript is a risk, not a known failure.",
      ...(render && render.missing.length
        ? [`words only after JavaScript: ${render.missing.slice(0, 20).join(" ")}`]
        : []),
    ],
  });

  const basicsMissing = [
    !facts.title && "a <title>",
    !facts.description && "a meta description",
    facts.h1.length !== 1 && (facts.h1.length ? `one h1 (has ${facts.h1.length})` : "an h1"),
    !facts.lang && "a lang attribute",
  ].filter(Boolean) as string[];
  checks.push({
    id: "basics",
    title: "Title, description, one h1, language",
    label: "documented",
    status: basicsMissing.length ? "warn" : "pass",
    summary: basicsMissing.length ? `Missing ${basicsMissing.join(", ")}.` : `"${facts.title}"`,
    details: [
      `description: ${facts.description || "(none)"}`,
      `h1: ${facts.h1.join(" | ") || "(none)"}`,
      `lang: ${facts.lang || "(none)"}`,
    ],
    source: "https://developers.google.com/search/docs/appearance/title-link",
  });

  const jsonld = checkJsonLd(facts.jsonLd, facts.text);
  const missing = jsonld.claims.filter((c) => !c.found);
  checks.push({
    id: "jsonld",
    title: "JSON-LD matches the visible text",
    label: "documented",
    status: jsonld.blocks === 0 ? "info" : jsonld.errors.length || missing.length ? "fail" : "pass",
    summary:
      jsonld.blocks === 0
        ? "No JSON-LD on the page."
        : jsonld.errors.length
          ? jsonld.errors.join("; ")
          : missing.length
            ? `${missing.length} of ${jsonld.claims.length} claims in the markup aren't on the page: ${missing
                .slice(0, 3)
                .map(
                  (c) =>
                    `${c.path.split(".").slice(-2).join(".")} "${c.value.length > 40 ? c.value.slice(0, 40) + "…" : c.value}"`,
                )
                .join(", ")}${missing.length > 3 ? "…" : ""}.`
            : `All ${jsonld.claims.length} checkable claims (${jsonld.types.join(", ")}) appear in the visible text.`,
    details: jsonld.claims.map(
      (c) => `${c.found ? "found" : "MISSING"}: ${c.path} = ${c.value.slice(0, 120)} (${c.how})`,
    ),
    source: "https://developers.google.com/search/docs/appearance/structured-data/sd-policies",
  });

  const llms: string[] = [];
  for (const c of [...new Set([new URL("llms.txt", base).href, `${base.origin}/llms.txt`])]) {
    await pause();
    const r = await get(c);
    if (r.status === 200 && !/<html/i.test(r.text.slice(0, 500))) llms.push(c);
  }
  checks.push({
    id: "llms-txt",
    title: "llms.txt",
    label: "experiment",
    status: "info",
    summary: llms.length
      ? `Found ${llms.join(", ")}.`
      : "No llms.txt. It's a proposal (llmstxt.org); no answer engine documents reading it.",
    details: [],
    source: "https://llmstxt.org",
  });

  const { text: _t, jsonLd: _j, ...factsOut } = facts;
  return {
    url,
    label,
    auditedAt: now().toISOString(),
    status: page.status,
    finalUrl: page.finalUrl,
    ms: page.ms,
    bytes: page.text.length,
    facts: factsOut,
    robots: { url: robotsUrl, status: robotsRes.status, state, sitemaps: robots.sitemaps },
    bots,
    jsonld,
    render,
    checks,
  };
}
