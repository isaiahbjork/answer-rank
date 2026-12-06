/**
 * The AI crawlers and robots.txt tokens the audit checks, with what each vendor says the token is for.
 * "token only" entries are robots.txt switches with no crawler of their own (Google-Extended controls use
 * of pages Googlebot already fetched), so there is no user agent to probe for them.
 */
export interface Bot {
  token: string;
  vendor: string;
  purpose: "search" | "training" | "user-request" | "search+ai";
  what: string;
  docs: string;
  /** Sent as the user agent in the CDN probe. Null for robots.txt-only tokens. */
  userAgent: string | null;
}

const ua = (token: string, version: string, url: string) =>
  `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ${token}/${version}; +${url})`;

export const BOTS: Bot[] = [
  {
    token: "OAI-SearchBot",
    vendor: "OpenAI",
    purpose: "search",
    what: "Finds pages to show and link in ChatGPT search answers.",
    docs: "https://platform.openai.com/docs/bots",
    userAgent: ua("OAI-SearchBot", "1.0", "https://openai.com/searchbot"),
  },
  {
    token: "ChatGPT-User",
    vendor: "OpenAI",
    purpose: "user-request",
    what: "Fetches a page when a ChatGPT user's request needs it.",
    docs: "https://platform.openai.com/docs/bots",
    userAgent: ua("ChatGPT-User", "1.0", "https://openai.com/bot"),
  },
  {
    token: "GPTBot",
    vendor: "OpenAI",
    purpose: "training",
    what: "Collects pages that may be used to train OpenAI's models.",
    docs: "https://platform.openai.com/docs/bots",
    userAgent: ua("GPTBot", "1.1", "https://openai.com/gptbot"),
  },
  {
    token: "Claude-SearchBot",
    vendor: "Anthropic",
    purpose: "search",
    what: "Indexes pages to improve the results Claude's search returns.",
    docs: "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler",
    userAgent: ua("Claude-SearchBot", "1.0", "https://www.anthropic.com"),
  },
  {
    token: "Claude-User",
    vendor: "Anthropic",
    purpose: "user-request",
    what: "Fetches a page when a Claude user's request needs it.",
    docs: "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler",
    userAgent: ua("Claude-User", "1.0", "https://www.anthropic.com"),
  },
  {
    token: "ClaudeBot",
    vendor: "Anthropic",
    purpose: "training",
    what: "Collects pages that may be used to train Anthropic's models.",
    docs: "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler",
    userAgent: ua("ClaudeBot", "1.0", "claudebot@anthropic.com"),
  },
  {
    token: "PerplexityBot",
    vendor: "Perplexity",
    purpose: "search",
    what: "Indexes pages to show and link in Perplexity's answers.",
    docs: "https://docs.perplexity.ai/guides/bots",
    userAgent: ua("PerplexityBot", "1.0", "https://perplexity.ai/perplexitybot"),
  },
  {
    token: "Perplexity-User",
    vendor: "Perplexity",
    purpose: "user-request",
    what: "Fetches a page when a Perplexity user's question needs it.",
    docs: "https://docs.perplexity.ai/guides/bots",
    userAgent: ua("Perplexity-User", "1.0", "https://perplexity.ai/perplexity-user"),
  },
  {
    token: "Googlebot",
    vendor: "Google",
    purpose: "search+ai",
    what: "Google Search's crawler. AI Overviews and AI Mode draw on the same index.",
    docs: "https://developers.google.com/search/docs/crawling-indexing/googlebot",
    userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  },
  {
    token: "Google-Extended",
    vendor: "Google",
    purpose: "training",
    what: "A robots.txt token, not a crawler: controls whether Gemini may use pages Googlebot fetched. It does not affect Google Search.",
    docs: "https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers#google-extended",
    userAgent: null,
  },
  {
    token: "Bingbot",
    vendor: "Microsoft",
    purpose: "search+ai",
    what: "Bing's crawler; Copilot answers and many other assistants search Bing's index.",
    docs: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0",
    userAgent: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  },
];

/** The user agent the audit sends for its own requests, and the "ordinary visitor" baseline in the probe. */
export const AUDIT_UA = "answer-rank/0.1 (+https://github.com/isaiahbjork/answer-rank)";
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
