/**
 * robots.txt as RFC 9309 defines it: groups of user-agent lines with allow/disallow rules, matched
 * case-insensitively on the crawler's product token, falling back to the "*" group; the longest
 * matching rule wins and, on a tie, allow wins; "*" matches any run of characters and "$" anchors
 * the end. A missing robots.txt (any 4xx) allows everything; an unreachable one (5xx, network error)
 * means "assume everything is disallowed".
 */

export interface RobotsRule {
  allow: boolean;
  pattern: string;
  line: number;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

export interface Robots {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export function parseRobots(text: string): Robots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) return;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      return;
    }
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      return;
    }
    if ((key === "allow" || key === "disallow") && current) {
      lastWasAgent = false;
      // An empty Disallow means "nothing is disallowed": it adds no rule.
      if (value === "" && key === "disallow") return;
      current.rules.push({ allow: key === "allow", pattern: value, line: i + 1 });
      return;
    }
    if (current) lastWasAgent = false;
  });
  return { groups, sitemaps };
}

/** The rules that apply to a product token: every group naming it, else every "*" group. */
export function rulesFor(
  robots: Robots,
  token: string,
): { rules: RobotsRule[]; matchedAgent: string | null } {
  const t = token.toLowerCase();
  const named = robots.groups.filter((g) => g.agents.includes(t));
  if (named.length) return { rules: named.flatMap((g) => g.rules), matchedAgent: token };
  const star = robots.groups.filter((g) => g.agents.includes("*"));
  if (star.length) return { rules: star.flatMap((g) => g.rules), matchedAgent: "*" };
  return { rules: [], matchedAgent: null };
}

function normalizePath(p: string): string {
  // Compare percent-encodings case-insensitively and encode what a browser would.
  return p
    .replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase())
    .replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
}

function patternRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = normalizePath(anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

export interface RobotsVerdict {
  allowed: boolean;
  /** The rule that decided it, or null when no rule matched (allowed by default). */
  rule: RobotsRule | null;
  matchedAgent: string | null;
}

export function isAllowed(robots: Robots, token: string, pathAndQuery: string): RobotsVerdict {
  const { rules, matchedAgent } = rulesFor(robots, token);
  const path = normalizePath(pathAndQuery || "/");
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (!patternRegex(r.pattern).test(path)) continue;
    if (
      !best ||
      r.pattern.length > best.pattern.length ||
      (r.pattern.length === best.pattern.length && r.allow && !best.allow)
    )
      best = r;
  }
  return { allowed: best ? best.allow : true, rule: best, matchedAgent };
}
