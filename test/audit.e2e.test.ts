import { gzipSync } from "node:zlib";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditSite, type SiteAudit } from "../src/audit/audit.ts";
import { httpFetcher } from "../src/audit/fetch.ts";

const words =
  "Fresh seasonal flowers arranged by hand in Portland, delivered the same day across the city. ".repeat(8);

const shop = (origin: string) => `<!doctype html><html lang="en"><head><title>Hollis Flowers</title>
<meta name="description" content="Florist in Portland">
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Florist",
  name: "Hollis Flowers",
  url: `${origin}/shop/`,
  telephone: "+1-503-555-0142",
  aggregateRating: { "@type": "AggregateRating", ratingValue: "4.8", reviewCount: 300 },
})}</script></head>
<body><h1>Hollis Flowers</h1><p>${words}</p><p>Call (503) 555-0142. Rated 4.8 from 250 reviews.</p></body></html>`;

let server: Server;
let origin = "";
let robotsStatus = 200;

beforeAll(async () => {
  server = createServer((req, res) => {
    const ua = req.headers["user-agent"] ?? "";
    const send = (status: number, body: string, type = "text/html") => {
      res.writeHead(status, { "content-type": type });
      res.end(body);
    };
    if (req.url === "/robots.txt")
      return robotsStatus === 200
        ? send(
            200,
            `User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\n\nSitemap: ${origin}/sitemap.xml\n`,
            "text/plain",
          )
        : send(robotsStatus, "unavailable", "text/plain");
    // An index, as WordPress and Shopify publish: one plain child and one gzipped child.
    if (req.url === "/sitemap.xml")
      return send(
        200,
        `<?xml version="1.0"?><sitemapindex><sitemap><loc>${origin}/post-sitemap.xml.gz</loc></sitemap><sitemap><loc>${origin}/page-sitemap.xml</loc></sitemap></sitemapindex>`,
        "application/xml",
      );
    if (req.url === "/page-sitemap.xml")
      return send(
        200,
        `<?xml version="1.0"?><urlset><url><loc>${origin}/shop/</loc></url></urlset>`,
        "application/xml",
      );
    if (req.url === "/post-sitemap.xml.gz") {
      res.writeHead(200, { "content-type": "application/x-gzip" });
      return res.end(
        gzipSync(`<?xml version="1.0"?><urlset><url><loc>${origin}/journal/</loc></url></urlset>`),
      );
    }
    if (ua.includes("PerplexityBot")) return send(403, "<html><body>Forbidden</body></html>");
    if (req.url === "/shop/") return send(200, shop(origin));
    if (req.url === "/app/")
      return send(
        200,
        `<html><head><title>App</title></head><body><div id="root"></div><script src="/a.js"></script></body></html>`,
      );
    send(404, "not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const run = (path: string) => auditSite(`${origin}${path}`, path, { fetcher: httpFetcher(), delayMs: 0 });
const check = (a: SiteAudit, id: string) => a.checks.find((c) => c.id === id)!;

describe("site audit against a local site", () => {
  it("reads robots.txt per crawler and separates training from answers", async () => {
    const a = await run("/shop/");
    expect(check(a, "robots").status).toBe("pass");
    expect(check(a, "robots").summary).toContain("training crawlers (GPTBot) are blocked");
    expect(a.bots.find((b) => b.token === "GPTBot")!.because).toBe(
      "robots.txt line 2: Disallow: / (group GPTBot)",
    );
    expect(a.bots.find((b) => b.token === "OAI-SearchBot")!.allowed).toBe(true);
  });

  it("catches a server that blocks a crawler's user agent even though robots.txt allows it", async () => {
    const a = await run("/shop/");
    expect(check(a, "cdn").status).toBe("fail");
    expect(check(a, "cdn").summary).toContain("PerplexityBot");
    expect(a.bots.find((b) => b.token === "PerplexityBot")!.probe).toMatchObject({
      status: 403,
      blocked: true,
    });
  });

  it("finds the page in the sitemap robots.txt names, through an index and a gzipped child", async () => {
    expect(check(await run("/shop/"), "sitemap")).toMatchObject({
      status: "pass",
      summary: `${origin}/page-sitemap.xml lists this page (through the index ${origin}/sitemap.xml).`,
    });
    // The gzipped child is read too: its one URL is counted.
    expect(check(await run("/app/"), "sitemap").summary).toBe(
      `${origin}/sitemap.xml exists (2 URLs in 3 sitemaps) but doesn't list this page.`,
    );
  });

  it("flags JSON-LD that claims what the page doesn't show", async () => {
    const j = check(await run("/shop/"), "jsonld");
    expect(j.status).toBe("fail");
    expect(j.summary).toContain('reviewCount "300"');
    expect(j.details.filter((d) => d.startsWith("found"))).toHaveLength(3);
  });

  it("sees an app shell as an empty page", async () => {
    const a = await run("/app/");
    expect(check(a, "no-js")).toMatchObject({ status: "fail" });
    expect(check(a, "basics").summary).toContain("a meta description");
  });

  it("treats an unreachable robots.txt as 'everything disallowed'", async () => {
    robotsStatus = 503;
    try {
      const a = await run("/shop/");
      expect(check(a, "robots").status).toBe("fail");
      expect(a.robots.state).toBe("unreachable");
    } finally {
      robotsStatus = 200;
    }
  });
});
