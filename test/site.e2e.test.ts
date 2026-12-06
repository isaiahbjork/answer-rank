import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditSite } from "../src/audit/audit.ts";
import { httpFetcher } from "../src/audit/fetch.ts";
import { loadStudy } from "../src/config.ts";
import { replay } from "../src/replay.ts";
import { rollup } from "../src/rollup.ts";
import { buildSite } from "../src/site/build.ts";
import { renderPage } from "../src/site/page.ts";

const out = mkdtempSync(join(tmpdir(), "answer-rank-site-"));
let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!.replace(/\/$/, "/index.html");
    try {
      const body = readFileSync(join(out, path));
      const type =
        { ".html": "text/html", ".json": "application/json", ".xml": "application/xml" }[extname(path)] ??
        "application/octet-stream";
      res.writeHead(200, { "content-type": type }).end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  buildSite({
    study: "studies/espresso-grinders.yaml",
    audits: "audits",
    out,
    pagesUrl: base,
    repoUrl: "https://github.com/isaiahbjork/answer-rank",
  });
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("the dashboard", () => {
  it("states what the run is, and isn't", () => {
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain("A recorded run: Claude only.");
    expect(html).toContain("The ChatGPT (OpenAI API), Gemini and Perplexity adapters are written against");
    expect(html).toContain("against client-style sites I built on GitHub Pages");
    expect(html).toContain("API answers can differ from what the consumer apps show");
    expect(html).toMatch(/<meta property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/og\.png">/);
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).not.toMatch(/\bdemo\b|\bmock\b|\bfake\b/i);
  });

  it("passes its own audit: readable without JavaScript, JSON-LD matching the page, in the sitemap", async () => {
    const a = await auditSite(base, "dashboard", { fetcher: httpFetcher(), delayMs: 0, probe: false });
    const status = Object.fromEntries(a.checks.map((c) => [c.id, c.status]));
    expect(status).toMatchObject({
      "no-js": "pass",
      jsonld: "pass",
      basics: "pass",
      sitemap: "pass",
      directives: "pass",
    });
    expect(a.facts.words).toBeGreaterThan(5000);
  });

  it("shows a trend once there is a second run", () => {
    const rec = mkdtempSync(join(tmpdir(), "answer-rank-rec-"));
    cpSync("recordings/espresso-grinders", rec, { recursive: true });
    const second = join(rec, "2026-12-13-1944z");
    cpSync(join(rec, "2026-12-06-1944z"), second, { recursive: true });
    const meta = JSON.parse(readFileSync(join(second, "run.json"), "utf8"));
    writeFileSync(
      join(second, "run.json"),
      JSON.stringify({ ...meta, id: "2026-12-13-1944z", started_at: "2026-12-13T19:44:10.156Z" }),
    );
    const site = mkdtempSync(join(tmpdir(), "answer-rank-site2-"));
    const { html } = buildSite({
      study: "studies/espresso-grinders.yaml",
      recordings: rec,
      audits: "audits",
      out: site,
      pagesUrl: base,
      repoUrl: "x",
    });
    expect(html).toContain('id="trend"');
    expect(html).toContain("2026-12-13");
    expect(html).not.toContain("One run so far");
    // Everything but the trend describes the latest run alone, not both weeks blended.
    expect(html).toContain("<div><dt>Answers</dt><dd>60</dd></div>");
    expect(html).toContain("the latest of 2 runs");
    expect(html).toContain("Asked five times");
    expect(html).toContain("All 60 answers, side by side");
  });

  it("leaves a run that recorded only errors out of the page and the trend", () => {
    const rec = mkdtempSync(join(tmpdir(), "answer-rank-rec-"));
    cpSync("recordings/espresso-grinders", rec, { recursive: true });
    const failed = join(rec, "2026-12-13-150000z");
    mkdirSync(failed);
    const meta = JSON.parse(readFileSync(join(rec, "2026-12-06-1944z", "run.json"), "utf8"));
    writeFileSync(
      join(failed, "run.json"),
      JSON.stringify({
        ...meta,
        id: "2026-12-13-150000z",
        started_at: "2026-12-13T15:00:00.000Z",
        status: "stopped_on_error",
      }),
    );
    cpSync(join(rec, "2026-12-06-1944z", "study.yaml"), join(failed, "study.yaml"));
    writeFileSync(
      join(failed, "answers.jsonl"),
      JSON.stringify({
        id: "2026-12-13-150000z/claude/best-under-500/1",
        engine: "claude",
        model: "claude-sonnet-5-5",
        prompt_id: "best-under-500",
        sample: 1,
        started_at: "2026-12-13T15:00:00.000Z",
        exchanges: [],
        error: "Claude returned HTTP 401: invalid x-api-key.",
      }) + "\n",
    );
    const site = mkdtempSync(join(tmpdir(), "answer-rank-site3-"));
    const { html } = buildSite({
      study: "studies/espresso-grinders.yaml",
      recordings: rec,
      audits: "audits",
      out: site,
      pagesUrl: base,
      repoUrl: "x",
    });
    expect(html).not.toContain('id="trend"');
    expect(html).toContain("2026-12-06 19:44 UTC");
    expect(html).toContain("One run so far");
  });

  it("gives each engine its own sections, labelled, with no duplicate ids", () => {
    const study = loadStudy("studies/espresso-grinders.yaml");
    const r = replay(study, "recordings/espresso-grinders");
    // The same answers filed under a second engine stand in for a two-engine study.
    const twin = r.answers.map((a) => ({
      ...a,
      id: a.id.replace("/claude/", "/perplexity/"),
      engine: "perplexity" as const,
      model: "sonar",
    }));
    const answers = [...r.answers, ...twin];
    const html = renderPage({
      replayed: { ...r, answers, rollup: rollup(study, answers) },
      audits: [],
      pagesUrl: "https://example.com/",
      repoUrl: "x",
      css: "",
      signatureSvg: "",
    });
    expect(html).toContain('id="engine-claude"');
    expect(html).toContain('id="engine-perplexity"');
    expect(html).toContain(
      "<strong>A recorded run: Claude and Perplexity only.</strong> The ChatGPT (OpenAI API) and Gemini adapters",
    );
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(20);
    expect(new Set(ids).size).toBe(ids.length);
    // One share-of-voice row per brand per engine, each from that engine's 60 answers alone.
    expect(html.match(/<th scope="row">Baratza<\/th>\n<td class="barcell">/g)).toHaveLength(2);
    expect(html.match(/All 60 answers, side by side/g)).toHaveLength(2);
  });
});
