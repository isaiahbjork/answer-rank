import { describe, expect, it } from "vitest";
import { isAllowed, parseRobots } from "../src/audit/robots.ts";

const robots = parseRobots(`
# Search and answers yes, training no.
User-agent: GPTBot
User-agent: ClaudeBot
Disallow: /

User-agent: *
Disallow: /admin/
Disallow: /*.pdf$
Allow: /admin/public/
Disallow: /drafts
Allow: /drafts/published

user-agent: perplexitybot
disallow:

Sitemap: https://example.com/sitemap.xml
`);

describe("robots.txt (RFC 9309)", () => {
  it("applies a group to every user-agent line it lists, case-insensitively", () => {
    expect(isAllowed(robots, "GPTBot", "/").allowed).toBe(false);
    expect(isAllowed(robots, "claudebot", "/menu").allowed).toBe(false);
    expect(isAllowed(robots, "GPTBot", "/").rule?.line).toBe(5);
  });

  it("falls back to the * group for crawlers it doesn't name", () => {
    const v = isAllowed(robots, "OAI-SearchBot", "/admin/x");
    expect(v).toMatchObject({ allowed: false, matchedAgent: "*" });
  });

  it("lets the longest matching rule win, and allow win a tie", () => {
    expect(isAllowed(robots, "OAI-SearchBot", "/admin/public/page").allowed).toBe(true);
    expect(isAllowed(robots, "OAI-SearchBot", "/drafts/published/1").allowed).toBe(true);
    expect(isAllowed(robots, "OAI-SearchBot", "/drafts/other").allowed).toBe(false);
    const tie = parseRobots("User-agent: *\nDisallow: /page\nAllow: /page");
    expect(isAllowed(tie, "X", "/page").allowed).toBe(true);
  });

  it("supports * and the $ end anchor", () => {
    expect(isAllowed(robots, "Bingbot", "/files/menu.pdf").allowed).toBe(false);
    expect(isAllowed(robots, "Bingbot", "/files/menu.pdf?x=1").allowed).toBe(true);
  });

  it("treats an empty Disallow as allowing everything", () => {
    expect(isAllowed(robots, "PerplexityBot", "/admin/").allowed).toBe(true);
  });

  it("collects sitemaps wherever they appear", () => {
    expect(robots.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
  });

  it("allows everything when no group applies", () => {
    expect(isAllowed(parseRobots("User-agent: GPTBot\nDisallow: /"), "Googlebot", "/x").allowed).toBe(true);
  });
});
