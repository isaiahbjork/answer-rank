import { studyOfRun, type AnalyzedAnswer } from "../analyze.ts";
import type { SiteAudit, Status } from "../audit/audit.ts";
import { ENGINE_IDS, type EngineId } from "../config.ts";
import { ENGINE_LABEL } from "../engines/index.ts";
import { latestRun, usableRuns, type Replayed } from "../replay.ts";
import { rollup, type BrandRow, type PromptRow } from "../rollup.ts";
import { brandMatcher } from "../parse/mentions.ts";
import { esc, markdown } from "./markdown.ts";

export interface SiteInput {
  replayed: Replayed;
  audits: SiteAudit[];
  pagesUrl: string;
  repoUrl: string;
  css: string;
  signatureSvg: string;
  /** What the audited sites are, from sites.yaml's `about`. */
  sitesAbout?: string;
}

/** claude-sonnet-5-5 -> Claude Sonnet 5.5 */
function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
  return m ? `Claude ${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}` : id;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
];
const words = (n: number) => WORDS[n] ?? String(n);
const usd = (x: number) => `$${x.toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const KIND: Record<string, string> = { discovery: "discovery", comparison: "comparison", local: "local" };

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** An interval bar: the rate as a filled bar, the 90% interval as a thin whisker. */
function rateBar(rate: number, lo: number, hi: number, label: string): string {
  const w = 160;
  const x = (v: number) => (v * w).toFixed(1);
  return `<svg class="bar" viewBox="0 0 ${w} 14" width="${w}" height="14" role="img" aria-label="${esc(label)}">
<title>${esc(label)}</title><rect x="0" y="3" width="${w}" height="8" rx="2" class="track"/>
<rect x="0" y="3" width="${x(rate)}" height="8" rx="2" class="fill"/>
<line x1="${x(lo)}" x2="${x(hi)}" y1="7" y2="7" class="whisker"/>
<line x1="${x(lo)}" x2="${x(lo)}" y1="3.5" y2="10.5" class="whisker"/><line x1="${x(hi)}" x2="${x(hi)}" y1="3.5" y2="10.5" class="whisker"/></svg>`;
}

function sentimentBar(b: BrandRow): string {
  const total = b.sentiment.positive + b.sentiment.mixed + b.sentiment.neutral + b.sentiment.negative;
  if (!total) return `<span class="muted">-</span>`;
  const w = 96;
  let x = 0;
  const parts = (["positive", "mixed", "neutral", "negative"] as const)
    .filter((k) => b.sentiment[k] > 0)
    .map((k) => {
      const width = (b.sentiment[k] / total) * w;
      const r = `<rect x="${x.toFixed(1)}" y="2" width="${Math.max(0, width - 2).toFixed(1)}" height="10" rx="2" class="s-${k}"><title>${b.sentiment[k]} ${k}</title></rect>`;
      x += width;
      return r;
    })
    .join("");
  const label = `${b.sentiment.positive} positive, ${b.sentiment.mixed} mixed, ${b.sentiment.neutral} neutral, ${b.sentiment.negative} negative`;
  return `<span class="sent"><svg viewBox="0 0 ${w} 14" width="${w}" height="14" role="img" aria-label="${label}"><title>${label}</title>${parts}</svg><span class="num">${b.sentiment.positive}/${total}</span></span>`;
}

/** The engines with answers in the recordings, in the study's engine order. */
function enginesOf(r: Replayed): EngineId[] {
  const seen = new Set(r.answers.map((a) => a.engine));
  return ENGINE_IDS.filter((e) => seen.has(e));
}

function modelsOf(r: Replayed, engine: EngineId): string[] {
  return [...new Set(r.answers.filter((a) => a.engine === engine && a.model).map((a) => a.model))];
}

function header(input: SiteInput, title: string, lede: string, runCount: number): string {
  const { replayed: r } = input;
  const run = r.runs[r.runs.length - 1]!.meta;
  const inRun = enginesOf(r);
  const notRun = ENGINE_IDS.filter((e) => !inRun.includes(e)).map((e) => ENGINE_LABEL[e]);
  const engines = inRun
    .flatMap((e) => modelsOf(r, e).map((m) => `<code>${esc(m)}</code> + web search`))
    .join("<br>");
  const scope = notRun.length
    ? `<strong>A recorded run: ${esc(listOf(inRun.map((e) => ENGINE_LABEL[e])))} only.</strong> The ${esc(listOf(notRun))} ${notRun.length === 1 ? "adapter is" : "adapters are"} written against the provider's documented API and tested on fixtures built from those docs; ${notRun.length === 1 ? "it runs" : "they run"} with your own keys and ${notRun.length === 1 ? "hasn't" : "haven't"} been run live for this snapshot. `
    : "<strong>A recorded run.</strong> ";
  return `<header class="top"><div class="wrap">
<nav class="crumbs" aria-label="Sections"><a class="name" href="${esc(input.repoUrl)}">answer-rank</a>
${inRun.length > 1 ? inRun.map((e) => `<a href="#engine-${e}">${esc(ENGINE_LABEL[e])}</a>`).join("") : `<a href="#share">Share of voice</a><a href="#variance">Variance</a><a href="#answers">Answers</a><a href="#domains">Cited sites</a><a href="#gaps">Gaps</a>`}<a href="#audit">Site audit</a><a href="#method">Method</a></nav>
<h1>${esc(title)}</h1>
<p class="lede">${esc(lede)}</p>
<dl class="facts">
<div><dt>Answers</dt><dd>${r.rollup.answers}</dd></div>
<div><dt>Questions</dt><dd>${r.study.prompts.length} × ${run.samples} samples</dd></div>
<div><dt>${inRun.length === 1 ? "Engine" : "Engines"}</dt><dd>${engines}</dd></div>
<div><dt>Searches</dt><dd>${r.rollup.searches}</dd></div>
<div><dt>Cost</dt><dd>${usd(r.rollup.costUsd)} + ${usd(r.rollup.gradeCostUsd)} sentiment${r.rollup.unpriced ? `<br>${plural(r.rollup.unpriced, "answer")} not priced` : ""}</dd></div>
<div><dt>Recorded</dt><dd>${esc(run.started_at.slice(0, 16).replace("T", " "))} UTC${runCount > 1 ? `<br>the latest of ${runCount} runs; the trend shows all` : ""}</dd></div>
</dl>
<p class="note">${scope}API answers can differ from what the consumer apps show, which add their own instructions, models and search settings.</p>
</div></header>`;
}

function shareSection(r: Replayed, sfx: string): string {
  const rows = r.rollup.brands
    .filter((b) => b.mentioned > 0)
    .sort((a, b) => b.unpromptedRate - a.unpromptedRate || b.mentioned - a.mentioned);
  const never = r.rollup.brands.filter((b) => b.mentioned === 0).map((b) => b.brand);
  const [a, b] = rows;
  const firstLeader = [...rows].sort((x, y) => y.firstRate - x.firstRate)[0]!;
  const head =
    a && b && Math.round(a.unpromptedRate * 100) === Math.round(b.unpromptedRate * 100)
      ? `${a.brand} and ${b.brand} were each named in ${pct(a.unpromptedRate)} of answers that didn't ask about them`
      : `${a!.brand} was named in ${pct(a!.unpromptedRate)} of answers that didn't ask about it`;
  const body = rows
    .map(
      (x) => `<tr>
<th scope="row">${esc(x.brand)}</th>
<td class="barcell">${rateBar(x.unpromptedRate, x.unpromptedInterval[0], x.unpromptedInterval[1], `${x.brand}: named in ${x.unpromptedMentioned} of ${x.unpromptedAnswers} answers (${pct(x.unpromptedRate)}), 90% interval ${pct(x.unpromptedInterval[0])} to ${pct(x.unpromptedInterval[1])}`)}<span class="num">${pct(x.unpromptedRate)}</span><span class="muted num">${x.unpromptedMentioned}/${x.unpromptedAnswers}</span></td>
<td class="num">${pct(x.shareOfVoice)}</td>
<td class="num">${x.avgPosition ? x.avgPosition.toFixed(1) : "-"}</td>
<td class="num">${pct(x.firstRate)}</td>
<td>${sentimentBar(x)}</td>
</tr>`,
    )
    .join("\n");
  return `<section id="share${sfx}"><div class="wrap">
<p class="kicker">Share of voice</p>
<h2>${esc(head)}</h2>
<p class="sub">${esc(firstLeader.brand)} was named first most often: in ${pct(firstLeader.firstRate)} of the answers to questions that don't name it. Bars show how often each brand was named when the question didn't name it, with a 90% interval as the whisker. With ${words(samplesOf(r))} samples of ${words(r.study.prompts.length)} questions, a difference of a few points is noise. Position and "named first" skip the brands a question names.</p>
<div class="scroll"><table class="share">
<thead><tr><th scope="col">Brand</th><th scope="col">Named when not asked</th><th scope="col" class="num">Share of voice</th><th scope="col" class="num">Avg position</th><th scope="col" class="num">Named first</th><th scope="col">Sentiment</th></tr></thead>
<tbody>${body}</tbody></table></div>
<p class="legend"><span><i class="sw s-positive"></i>positive</span><span><i class="sw s-mixed"></i>mixed</span><span><i class="sw s-neutral"></i>neutral</span><span><i class="sw s-negative"></i>negative</span> Sentiment is labelled per answer by <code>claude-haiku-5-5</code>, and a label counts only if the sentence it quotes is in the answer and is about that brand.</p>
${never.length ? `<p class="small muted">Never named in ${r.rollup.answers} answers: ${esc(never.join(", "))}.</p>` : ""}
</div></section>`;
}

function chip(brand: string, modal: boolean): string {
  return `<span class="chip${modal ? "" : " odd"}">${esc(brand)}</span>`;
}

function samplesOf(r: Replayed): number {
  return Math.max(...r.runs.map((x) => x.meta.samples));
}

function varianceSection(r: Replayed, sfx: string): string {
  const prompts = r.rollup.prompts;
  const changed = prompts.filter((p) => p.topAgreement < 1);
  const avgOverlap = prompts.reduce((t, p) => t + p.overlap, 0) / prompts.length;
  const maxSamples = Math.max(...prompts.map((p) => p.samples.length));
  const rows = prompts
    .map((p) => {
      const tally: Record<string, number> = {};
      for (const t of p.topPicks) tally[t] = (tally[t] ?? 0) + 1;
      const modal = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0];
      return `<tr><th scope="row"><span class="q">${esc(p.text)}</span><span class="tag">${KIND[p.kind]}</span></th>
${p.topPicks.map((t) => `<td>${chip(t, t === modal)}</td>`).join("")}${"<td></td>".repeat(maxSamples - p.topPicks.length)}
<td class="num">${pct(p.topAgreement)}</td><td class="num">${p.overlap.toFixed(2)}</td></tr>`;
    })
    .join("\n");

  // Who gets named for which question: k of n samples, for the brands named most.
  const brands = r.rollup.brands
    .filter((b) => b.mentioned > 0)
    .sort((a, b) => b.mentioned - a.mentioned)
    .slice(0, 12)
    .map((b) => b.brand);
  const grid = prompts
    .map((p) => {
      const n = p.samples.filter((s) => !s.error).length;
      return `<tr><th scope="row">${esc(p.promptId)}</th>${brands
        .map((b) => {
          const k = p.counts[b] ?? 0;
          const named = p.named.includes(b);
          return `<td class="cell${named ? " asked" : ""}" style="--k:${(k / n).toFixed(2)}" title="${esc(`${b}: ${k} of ${n} samples${named ? " (the question names it)" : ""}`)}">${k ? `${k}` : ""}</td>`;
        })
        .join("")}</tr>`;
    })
    .join("\n");

  return `<section id="variance${sfx}"><div class="wrap">
<p class="kicker">Variance</p>
<h2>Asked ${words(maxSamples)} times, the first brand named changed in ${changed.length} of ${prompts.length} questions</h2>
<p class="sub">Each row is one question; each chip is the first tracked brand that sample of the answer named. Orange chips break from that question's most common first pick. "List overlap" is the average Jaccard similarity of the brands named across samples: 1.00 means every sample named the same set. Across all questions it averages ${avgOverlap.toFixed(2)}, so one ask per question says little.</p>
<div class="scroll"><table class="var">
<thead><tr><th scope="col">Question</th>${Array.from({ length: maxSamples }, (_, i) => `<th scope="col">#${i + 1}</th>`).join("")}<th scope="col" class="num">Same first pick</th><th scope="col" class="num">List overlap</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<h3 id="who${sfx}">Who gets named, question by question</h3>
<p class="sub">Samples out of ${maxSamples} that name each brand. Outlined cells are brands the question itself names. Empty cells beside full ones are the gaps a brand would work on.</p>
<div class="scroll"><table class="grid">
<thead><tr><th scope="col">Question</th>${brands.map((b) => `<th scope="col"><span>${esc(b)}</span></th>`).join("")}</tr></thead>
<tbody>${grid}</tbody></table></div>
</div></section>`;
}

function answerCard(a: AnalyzedAnswer, p: PromptRow): string {
  const n = p.samples.filter((s) => !s.error).length;
  const domains = [...new Set(a.citations.map((c) => c.domain))];
  const order = a.brands
    .map((b) => {
      const k = p.counts[b.brand] ?? 0;
      const s = b.sentiment
        ? `<i class="dot s-${b.sentiment}" title="${b.sentiment}: ${esc(b.quote ?? "")}"></i>`
        : "";
      return `<li class="${k === n ? "" : "varies"}" title="${esc(`named in ${k} of ${n} samples`)}">${s}${esc(b.brand)}${k === n ? "" : `<span class="k">${k}/${n}</span>`}</li>`;
    })
    .join("");
  return `<article class="card">
<p class="meta"><strong>Sample ${a.sample}</strong> · ${plural(a.usage.searches, "search", "searches")} · ${a.usage.costUsd === null ? "not priced" : usd(a.usage.costUsd)} · ${(a.ms / 1000).toFixed(0)} s</p>
<ol class="order">${order || "<li>No tracked brand</li>"}</ol>
<p class="cites">${domains.length ? `Cited: ${domains.map((d) => `<span>${esc(d)}</span>`).join(" ")}` : `<span class="muted">No citations</span>`}</p>
<details class="read"><summary>Read the answer</summary><div class="md">${markdown(a.text)}</div>
${a.searches.length ? `<p class="small muted">Searched: ${a.searches.map((q) => `“${esc(q)}”`).join(", ")}</p>` : ""}</details>
</article>`;
}

function answersSection(r: Replayed, sfx: string): string {
  const items = r.rollup.prompts
    .map((p) => {
      const answers = r.answers
        .filter((a) => a.promptId === p.promptId && a.engine === p.engine && !a.error)
        .sort((x, y) => x.sample - y.sample);
      const always = Object.entries(p.counts).filter(([, k]) => k === answers.length).length;
      const sometimes = Object.entries(p.counts).filter(([, k]) => k < answers.length).length;
      return `<details class="question" id="q-${esc(p.promptId)}${sfx}"><summary><span class="q">${esc(p.text)}</span><span class="tag">${KIND[p.kind]}</span><span class="muted small">${always} named every time · ${sometimes} only sometimes</span></summary>
<div class="cards">${answers.map((a) => answerCard(a, p)).join("\n")}</div></details>`;
    })
    .join("\n");
  return `<section id="answers${sfx}"><div class="wrap">
<p class="kicker">Answers</p>
<h2>All ${r.rollup.answers} answers, side by side</h2>
<p class="sub">Open a question to compare its samples. Brands are listed in the order the answer names them; a dashed brand was named in only some samples. The dot is its sentiment label; hover it for the sentence it was judged on.</p>
${items}
</div></section>`;
}

function domainsSection(r: Replayed, sfx: string): string {
  const rows = r.rollup.domains.filter((d) => d.citedAnswers > 0);
  const totalCitations = rows.reduce((t, d) => t + d.citations, 0);
  const owned = rows.filter((d) => d.ownedBy);
  const ownedCites = owned.reduce((t, d) => t + d.citations, 0);
  const maxCited = Math.max(...rows.map((d) => d.citedAnswers));
  const retrievedOnly = r.rollup.domains.filter((d) => d.citedAnswers === 0).length;
  const body = rows
    .slice(0, 30)
    .map(
      (
        d,
      ) => `<tr><th scope="row">${esc(d.domain)}${d.ownedBy ? ` <span class="tag own">${esc(d.ownedBy)}</span>` : ""}</th>
<td class="barcell"><svg class="bar" viewBox="0 0 120 14" width="120" height="14" aria-hidden="true"><rect x="0" y="3" width="${((d.citedAnswers / maxCited) * 120).toFixed(1)}" height="8" rx="2" class="fill"/></svg><span class="num">${d.citedAnswers}</span></td>
<td class="num">${d.citations}</td><td class="num">${d.retrievedAnswers}</td>
<td class="small muted">${esc(d.prompts.join(", "))}</td></tr>`,
    )
    .join("\n");
  return `<section id="domains${sfx}"><div class="wrap">
<p class="kicker">Cited sites</p>
<h2>${rows.length} sites were cited ${totalCitations} times; brands' own sites ${ownedCites === 1 ? "got 1 of those citations" : `got ${ownedCites} of those citations`}</h2>
<p class="sub">${ownedCites / Math.max(1, totalCitations) < 0.1 ? "The answers point at review blogs, affiliate roundups and retailers, not at the brands. " : ""}${owned.length ? `The only brand site cited was ${owned.map((d) => `${d.domain} (${d.ownedBy}, ${plural(d.citedAnswers, "answer")})`).join(", ")}.` : "No brand's own site was cited."} Another ${retrievedOnly} sites came back in searches but were never cited. For a brand, these are the pages to be on.</p>
<div class="scroll"><table class="domains">
<thead><tr><th scope="col">Site</th><th scope="col">Answers citing it</th><th scope="col" class="num">Citations</th><th scope="col" class="num">Answers that retrieved it</th><th scope="col">Questions</th></tr></thead>
<tbody>${body}</tbody></table></div>
<p class="small muted">Top 30 of ${rows.length} cited sites. "Retrieved" counts answers whose searches returned the site; "citing" counts answers whose text links to it.</p>
</div></section>`;
}

function gapsSection(r: Replayed, sfx: string): string {
  const prompts = new Map(r.study.prompts.map((p) => [p.id, p]));
  const brands = r.rollup.brands
    .filter((b) => b.mentioned > 0)
    .sort((a, b) => b.shareOfVoice - a.shareOfVoice)
    .map((b) => b.brand);
  const withGaps = brands.filter((b) => r.rollup.gaps.some((g) => g.brand === b));
  const first = r.study.focus && withGaps.includes(r.study.focus) ? r.study.focus : withGaps[0];
  const groups = brands
    .map((brand) => {
      const gaps = r.rollup.gaps.filter((g) => g.brand === brand);
      if (!gaps.length) return "";
      const items = gaps
        .map(
          (g) => `<li><span class="q">${esc(prompts.get(g.promptId)?.text ?? g.promptId)}</span>
<span>${esc(brand)} ${g.k}/${g.n} · named instead: ${g.leaders.map((l) => `<strong>${esc(l.brand)}</strong> ${pct(l.rate)}`).join(", ")}</span>
${g.domains.length ? `<span class="small muted">cited there: ${esc(g.domains.join(", "))}</span>` : ""}</li>`,
        )
        .join("");
      return `<div class="gap-group${brand === first ? " on" : ""}" data-brand="${esc(brand)}"><h3>${esc(brand)}: ${plural(gaps.length, "question")}</h3><ul class="gaps">${items}</ul></div>`;
    })
    .join("\n");
  return `<section id="gaps${sfx}"><div class="wrap">
<p class="kicker">Gaps</p>
<h2>Questions where competitors are named and a brand isn't</h2>
<p class="sub">A gap is a question where a brand is named in under 40% of samples while a competitor is named in 60% or more, with the sites those answers cited. A client's study names their own brand; here you can look at any of them.</p>
<label class="pick">Brand <select class="gap-pick" id="gap-brand${sfx}">${withGaps
    .map((b) => `<option${b === first ? " selected" : ""}>${esc(b)}</option>`)
    .join("")}</select></label>
${groups}
</div></section>`;
}

function listOf(xs: string[]): string {
  return xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

function untrackedSection(r: Replayed): string {
  if (!r.rollup.untracked.length) return "";
  const asked = new Set(studyOfRun(r.runs[0]!).brands.map((b) => b.name));
  const added = r.study.brands.map((b) => b.name).filter((b) => !asked.has(b));
  return `<section id="untracked"><div class="wrap">
<p class="kicker">Not tracked</p>
<h2>Names the answers used that the study doesn't track</h2>
<p class="sub">The sentiment pass also lists every brand an answer names; these matched no tracked brand or alias.${added.length ? ` ${esc(listOf(added))} came off this list after the run and are tracked now: re-scoring the recording picked them up with no new requests.` : ""} Add the ones that matter to the study and replay.</p>
<p class="names">${r.rollup.untracked
    .slice(0, 40)
    .map((u) => `<span>${esc(u.name)} <b>${u.answers}</b></span>`)
    .join(" ")}</p>
</div></section>`;
}

const STATUS_WORD: Record<Status, string> = { pass: "Pass", warn: "Warn", fail: "Fail", info: "Info" };
const STATUS_ICON: Record<Status, string> = { pass: "✓", warn: "!", fail: "✕", info: "i" };

function status(s: Status, title = ""): string {
  return `<span class="st st-${s}"${title ? ` title="${esc(title)}"` : ""}><b aria-hidden="true">${STATUS_ICON[s]}</b>${STATUS_WORD[s]}</span>`;
}

function auditSection(input: SiteInput): string {
  const audits = input.audits;
  if (!audits.length) return "";
  const first = audits[0]!;
  const cols = first.checks.map((c) => ({ id: c.id, title: c.title, label: c.label }));
  const date = day(first.auditedAt);
  const empty = audits.filter((a) => a.checks.find((c) => c.id === "no-js")?.status === "fail");
  const noSitemap = audits.filter((a) => a.checks.find((c) => c.id === "sitemap")?.status !== "pass");
  const open = audits.every((a) =>
    a.checks.filter((c) => c.id === "robots" || c.id === "cdn").every((c) => c.status === "pass"),
  );
  const missingRobots = audits.every((a) => a.robots.state === "missing");
  const robotsLine = open
    ? `Every AI crawler checked may fetch all of them${missingRobots ? " (there is no robots.txt at the root, which allows everything)" : ""}, and no server rule treats a crawler's user agent differently from a browser.`
    : `${audits
        .filter(
          (a) =>
            !a.checks.filter((c) => c.id === "robots" || c.id === "cdn").every((c) => c.status === "pass"),
        )
        .map((a) => a.label)
        .join(", ")} block at least one AI crawler.`;
  const matrix = audits
    .map(
      (a) =>
        `<tr><th scope="row"><a href="${esc(a.url)}">${esc(a.label)}</a></th>${cols
          .map((col) => {
            const c = a.checks.find((x) => x.id === col.id);
            return `<td>${c ? status(c.status, c.summary) : ""}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("\n");
  const details = audits
    .map(
      (
        a,
      ) => `<details class="site"><summary>${esc(a.label)} <span class="muted small">${esc(a.url)}</span></summary>
<ul class="checks">${a.checks
        .map(
          (
            c,
          ) => `<li>${status(c.status)}<div><strong>${esc(c.title)}</strong> <span class="label l-${c.label}">${c.label}</span>
<p>${esc(c.summary)}</p>${c.details.length ? `<details class="more"><summary>Details</summary><ul>${c.details.map((d) => `<li>${esc(d)}</li>`).join("")}</ul></details>` : ""}${c.source ? `<p class="small"><a href="${esc(c.source)}">Source</a></p>` : ""}</div></li>`,
        )
        .join("")}</ul>
<div class="scroll"><table class="bots"><thead><tr><th scope="col">Crawler</th><th scope="col">For</th><th scope="col">robots.txt</th><th scope="col">Server, by user agent</th></tr></thead><tbody>${a.bots
        .map(
          (b) =>
            `<tr><th scope="row">${esc(b.token)} <span class="muted small">${esc(b.vendor)}</span></th><td>${esc(b.purpose)}</td><td>${status(b.allowed ? "pass" : "fail")} <span class="small muted">${esc(b.because)}</span></td><td>${b.probe ? `${status(b.probe.blocked ? "fail" : "pass")} <span class="small muted">${esc(b.probe.note)}</span>` : `<span class="small muted">robots.txt token only</span>`}</td></tr>`,
        )
        .join("")}</tbody></table></div></details>`,
    )
    .join("\n");
  return `<section id="audit"><div class="wrap">
<p class="kicker">Site audit</p>
<h2>${audits.length} sites, checked the way an AI crawler sees them</h2>
<p class="sub">Run on ${esc(date)}${input.sitesAbout ? ` against ${esc(input.sitesAbout)}` : ""}. ${robotsLine} ${noSitemap.length} of ${audits.length} have no sitemap that lists the page. ${empty.length ? `Without JavaScript, ${listOf(empty.map((a) => a.label))} ${empty.length === 1 ? "shows" : "show"} nothing.` : ""} "Documented" checks follow a standard or the engines' own docs; "experiment" checks are reasonable precautions no answer engine documents.</p>
<div class="scroll"><table class="matrix">
<thead><tr><th scope="col">Site</th>${cols.map((c) => `<th scope="col">${esc(c.title)}<span class="label l-${c.label}">${c.label}</span></th>`).join("")}</tr></thead>
<tbody>${matrix}</tbody></table></div>
${details}
</div></section>`;
}

/**
 * Unprompted mention rate per run, for the brands the latest run named most. Shown once this engine has
 * two or more runs with scored answers.
 */
function trendSection(all: Replayed, r: Replayed, sfx: string): string {
  const perRun = all.runs
    .map((run) => ({ run: run.meta, answers: all.answers.filter((a) => a.runId === run.meta.id) }))
    .filter((x) => x.answers.some((a) => !a.error))
    .map((x) => ({ run: x.run, rows: rollup(all.study, x.answers).brands }));
  if (perRun.length < 2) return "";
  const brands = r.rollup.brands
    .filter((b) => b.mentioned > 0)
    .sort((a, b) => b.unpromptedRate - a.unpromptedRate)
    .slice(0, 8)
    .map((b) => b.brand);
  const w = 120,
    h = 28;
  const rows = brands
    .map((brand) => {
      const rates = perRun.map((p) => p.rows.find((x) => x.brand === brand)?.unpromptedRate ?? 0);
      const pts = rates.map(
        (v, i) =>
          `${((i / (rates.length - 1)) * (w - 8) + 4).toFixed(1)},${(h - 4 - v * (h - 8)).toFixed(1)}`,
      );
      const delta = rates[rates.length - 1]! - rates[0]!;
      return `<tr><th scope="row">${esc(brand)}</th><td><svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(`${brand}: ${rates.map(pct).join(", ")}`)}"><polyline points="${pts.join(" ")}" class="spark"/>${pts.map((p) => `<circle cx="${p.split(",")[0]}" cy="${p.split(",")[1]}" r="2.5" class="spark-dot"/>`).join("")}</svg></td>${rates.map((v) => `<td class="num">${pct(v)}</td>`).join("")}<td class="num">${delta >= 0 ? "+" : "−"}${Math.abs(Math.round(delta * 100))} pts</td></tr>`;
    })
    .join("\n");
  return `<section id="trend${sfx}"><div class="wrap">
<p class="kicker">Over time</p>
<h2>Named when not asked, run by run</h2>
<p class="sub">Each run asks every question again. A move smaller than the intervals above is noise.</p>
<div class="scroll"><table><thead><tr><th scope="col">Brand</th><th scope="col">Trend</th>${perRun.map((p) => `<th scope="col" class="num">${esc(p.run.started_at.slice(0, 10))}</th>`).join("")}<th scope="col" class="num">Change</th></tr></thead><tbody>${rows}</tbody></table></div>
</div></section>`;
}

function methodSection(input: SiteInput, runCount: number): string {
  const r = input.replayed;
  const matcher = brandMatcher(r.study.brands);
  const asks = r.study.prompts
    .map((p) => ({ text: p.text, named: matcher.brandsIn(p.text) }))
    .find((p) => p.named.length >= 2);
  const l = r.rollup.labels;
  const mentions = l.verified + l.noLabel + l.notInAnswer + l.otherBrand;
  return `<section id="method"><div class="wrap">
<p class="kicker">Method</p>
<h2>How the numbers are made</h2>
<ul class="method">
<li><strong>Questions as a shopper types them.</strong> No system prompt and default settings: the request is the question and the web search tool. Local questions also pass the city as the search tool's user location. Each question was asked ${r.runs[0]!.meta.samples} times.</li>
<li><strong>Mentions are matched in code,</strong> from the brand names and aliases in <a href="${esc(input.repoUrl)}/blob/main/studies/${esc(r.study.id)}.yaml">the study file</a>: word boundaries, spaces and hyphens interchangeable, and names that are also ordinary words matched case-sensitively. Position is the order brands are first named.</li>
<li><strong>Questions that name a brand don't count for it.</strong> ${asks ? `"${esc(asks.text)}" names ${esc(listOf(asks.named))} itself, so share` : "Share"} of voice, position and "named first" count only answers to questions that don't name the brand, and skip the brands the question names.</li>
<li><strong>Intervals resample whole questions,</strong> because ${words(samplesOf(r))} samples of one question aren't independent. With ${words(r.study.prompts.length)} questions, they are wide.</li>
<li><strong>Answers that didn't finish are errors.</strong> An answer cut off at the token limit, refused or filtered is not counted as one that named nobody.</li>
<li><strong>Sentiment is a model's label, checked.</strong> <code>claude-haiku-5-5</code> labels each brand an answer names and quotes the sentence it judged. A label counts only if that sentence is in the answer and is about that brand: it names the brand, or the last brand named before it is that brand.${mentions ? ` ${l.verified} of ${mentions} brand mentions got a label that passed; ${l.noLabel} got none, ${l.notInAnswer} quoted a sentence that isn't in the answer, and ${l.otherBrand} quoted one about another brand.` : ""}</li>
<li><strong>Everything replays.</strong> Every request and response is in <a href="${esc(input.repoUrl)}/tree/main/recordings/${esc(r.study.id)}">recordings/</a>. This page is rebuilt from them on every push, with no API key, and a test pins the numbers.</li>
${runCount < 2 ? `<li><strong>One run so far.</strong> Each new run (<code>npm run record</code>) adds a point per brand, and the page then shows the trend.</li>` : ""}
</ul>
<pre><code>git clone ${esc(input.repoUrl)} && cd answer-rank && npm install
npm run replay        # re-scores the recorded answers, no key
npm run audit         # checks the sites in sites.yaml</code></pre>
</div></section>`;
}

/**
 * The engine-specific sections, once per engine, each from that engine's answers alone: the latest run
 * for everything but the trend, which reads every run.
 */
function engineSections(r: Replayed, all: Replayed): string {
  const engines = enginesOf(r);
  return engines
    .map((engine, i) => {
      const answers = r.answers.filter((a) => a.engine === engine);
      const v: Replayed = { ...r, answers, rollup: rollup(r.study, answers) };
      const history: Replayed = { ...all, answers: all.answers.filter((a) => a.engine === engine) };
      const sfx = i === 0 ? "" : `-${engine}`;
      const head =
        engines.length > 1
          ? `<section class="engine-head" id="engine-${engine}"><div class="wrap"><p class="kicker">Engine ${i + 1} of ${engines.length}</p><h2>${esc(ENGINE_LABEL[engine])}: ${esc(listOf(modelsOf(r, engine)))}</h2></div></section>`
          : "";
      return [
        head,
        shareSection(v, sfx),
        trendSection(history, v, sfx),
        varianceSection(v, sfx),
        answersSection(v, sfx),
        domainsSection(v, sfx),
        gapsSection(v, sfx),
      ].join("\n");
    })
    .join("\n");
}

export function renderPage(page: SiteInput): string {
  const all = usableRuns(page.replayed);
  const r = latestRun(all);
  const input: SiteInput = { ...page, replayed: r };
  const runCount = all.runs.length;
  const run = r.runs[0]!.meta;
  const engines = enginesOf(r).flatMap((e) => modelsOf(r, e).map(modelName));
  const title = r.study.headline ?? `${r.study.name}: what the answer engines say`;
  const lede = `${r.study.prompts.length} questions, each asked ${run.samples} times, to ${listOf(engines)} with web search. Which brands the answers name, in what order, how they talk about them, which sites they cite, and how much all of that changes from one ask to the next.`;
  const description = `A recorded run of answer-rank: ${r.rollup.answers} answers from ${listOf(engines)} to ${r.study.prompts.length} questions about ${r.study.name.toLowerCase()}, with share of voice, variance across samples, cited sites and gaps, plus an AI-crawler audit of real sites.`;
  const ogTitle = "answer-rank: how AI answer engines mention a brand";
  const image = `${input.pagesUrl}og.png`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: title,
    description: lede,
    creator: { "@type": "Person", name: "Isaiah Bjorklund", url: "https://isaiahbjork.com" },
    dateCreated: r.runs[0]!.meta.started_at,
    license: "https://opensource.org/licenses/MIT",
    url: input.pagesUrl,
  };
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>answer-rank · ${esc(r.study.name)}</title>
<meta name="description" content="${esc(description)}">
<meta name="author" content="Isaiah Bjorklund">
<link rel="canonical" href="${esc(input.pagesUrl)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="answer-rank">
<meta property="og:title" content="${esc(ogTitle)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(input.pagesUrl)}"><meta property="og:image" content="${esc(image)}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(`answer-rank: share of voice by brand for ${r.study.name.toLowerCase()}, with the variance across samples. Signed Isaiah Bjorklund.`)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(ogTitle)}">
<meta name="twitter:description" content="${esc(description)}"><meta name="twitter:image" content="${esc(image)}">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23111'/%3E%3Cpath d='M7 24V15M13 24V9M19 24V12M25 24V18' stroke='%23ec5c13' stroke-width='3' stroke-linecap='round'/%3E%3C/svg%3E">
<link rel="preload" href="fonts/BjorkGroteskAlpha-Regular-v13.woff2" as="font" type="font/woff2" crossorigin>
<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>
<style>${input.css}</style>
</head><body>
${header(input, title, lede, runCount)}
<main>
${engineSections(r, all)}
${untrackedSection(r)}
${auditSection(input)}
${methodSection(input, runCount)}
</main>
<footer><div class="wrap">
<a class="sig" href="https://isaiahbjork.com" aria-label="Isaiah Bjorklund">${input.signatureSvg}</a>
<p>Built by <a href="https://isaiahbjork.com">Isaiah Bjorklund</a>. <a href="${esc(input.repoUrl)}">Source on GitHub</a>, MIT license. <a href="data/rollup.json">Download the numbers (JSON)</a>.</p>
</div></footer>
<script>
document.documentElement.classList.add("js");
for (const pick of document.querySelectorAll(".gap-pick")) pick.addEventListener("change", () => {
  for (const g of pick.closest("section").querySelectorAll(".gap-group")) g.classList.toggle("on", g.dataset.brand === pick.value);
});
</script>
</body></html>
`;
}
