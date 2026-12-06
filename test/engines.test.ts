import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { Prompt } from "../src/config.ts";
import { claudeEngine, claudeRequest, parseClaude } from "../src/engines/claude.ts";
import { geminiEngine, geminiRequest, parseGemini } from "../src/engines/gemini.ts";
import { postJson } from "../src/engines/http.ts";
import { unfinished } from "../src/engines/index.ts";
import { EngineError, type Answer, type Exchange } from "../src/engines/types.ts";
import { openaiEngine, openaiRequest, parseOpenAI } from "../src/engines/openai.ts";
import { parsePerplexity, perplexityEngine, perplexityRequest } from "../src/engines/perplexity.ts";
import { exchange, fixture } from "./helpers.ts";

const uk: Prompt = {
  id: "uk",
  kind: "local",
  text: "Best grinder in the UK?",
  location: { country: "GB", city: "London" },
};
const plain: Prompt = { id: "p", kind: "discovery", text: "Best grinder?" };

function stubFetch(body: unknown, seen: Array<{ url: string; init: RequestInit }> = [], status = 200) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("Claude (Messages API, web search)", () => {
  it("asks the question as typed, with the basic search tool and the user's location", () => {
    const req = claudeRequest({ model: "claude-sonnet-5-5", max_searches: 3 }, uk);
    expect(req.system).toBeUndefined();
    expect(req.messages).toEqual([{ role: "user", content: "Best grinder in the UK?" }]);
    expect(req.tools).toEqual([
      {
        type: "web_search_20250305",
        name: "web_search",
        max_uses: 3,
        user_location: { type: "approximate", country: "GB", city: "London" },
      },
    ]);
    const dyn = claudeRequest({ model: "claude-sonnet-5-5", search_tool: "dynamic" }, plain);
    expect((dyn.tools![0] as { type: string }).type).toBe("web_search_20260209");
  });

  it("reads text, citations, retrieved pages, queries and cost", () => {
    const a = parseClaude([exchange(fixture("engines/claude-web-search.json"))]);
    expect(a.text).toBe(
      "I'll look that up.\n\n**Best overall: 1Zpresso J-Ultra.** It grinds fine enough for espresso and adjusts in small steps. The Kingrinder K6 costs less.",
    );
    expect(a.searches).toEqual(["best hand grinder for espresso"]);
    expect(a.sources.map((s) => s.domain)).toEqual(["example-reviews.com", "example.org"]);
    expect(a.citations).toEqual([
      {
        url: "https://www.example-reviews.com/hand-grinders",
        title: "Best hand grinders",
        domain: "example-reviews.com",
        citedText: "The J-Ultra adjusts in 8-micron steps.",
      },
    ]);
    // 12,000 in x $2/M + 500 out x $10/M + 1 search x $0.01
    expect(a.usage.costUsd).toBeCloseTo(0.024 + 0.005 + 0.01, 10);
  });

  it("continues a paused turn and adds up both responses", async () => {
    const paused = { ...(fixture("engines/claude-web-search.json") as object), stop_reason: "pause_turn" };
    const done = fixture("engines/claude-web-search.json");
    const bodies: unknown[] = [];
    let calls = 0;
    const client = new Anthropic({
      apiKey: "test-key",
      maxRetries: 0,
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(calls++ === 0 ? paused : done), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    const engine = claudeEngine({ model: "claude-sonnet-5-5" }, { client });
    const exchanges = await engine.ask(plain);
    expect(exchanges).toHaveLength(2);
    expect((bodies[1] as { messages: Array<{ role: string }> }).messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(engine.parse(exchanges).usage.searches).toBe(2);
  });

  it("sends back the whole assistant turn so far when a continuation pauses again", async () => {
    const paused = { ...(fixture("engines/claude-web-search.json") as object), stop_reason: "pause_turn" };
    const done = fixture("engines/claude-web-search.json");
    const bodies: Array<{ messages: Array<{ content: unknown[] }> }> = [];
    const client = new Anthropic({
      apiKey: "test-key",
      maxRetries: 0,
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(bodies.length < 3 ? paused : done), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    const exchanges = await claudeEngine({ model: "claude-sonnet-5-5" }, { client }).ask(plain);
    expect(exchanges).toHaveLength(3);
    const blocks = (paused as unknown as { content: unknown[] }).content.length;
    expect(bodies[1]!.messages[1]!.content).toHaveLength(blocks);
    expect(bodies[2]!.messages[1]!.content).toHaveLength(2 * blocks);
  });
});

describe("OpenAI (Responses API, web_search) on a fixture built from the docs", () => {
  it("sends the documented request without the key in the body", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const engine = openaiEngine(
      { model: "gpt-6.2-astra" },
      {
        fetch: stubFetch(fixture("engines/openai-responses-web-search.json"), seen),
        env: { OPENAI_API_KEY: "sk-test" },
      },
    );
    const [ex] = await engine.ask(uk);
    expect(seen[0]!.url).toBe("https://api.openai.com/v1/responses");
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(JSON.stringify(ex!.request)).not.toContain("sk-test");
    expect(openaiRequest({ model: "gpt-6.2-astra" }, uk).tools[0]).toEqual({
      type: "web_search",
      user_location: { type: "approximate", country: "GB", city: "London" },
    });
  });

  it("reads output_text, url_citation annotations and the sources list", () => {
    const a = parseOpenAI([exchange(fixture("engines/openai-responses-web-search.json"))]);
    expect(a.text).toContain("Baratza Encore ESP");
    expect(a.searches).toEqual(["best espresso grinder under $500"]);
    expect(a.citations.map((c) => [c.domain, c.citedText])).toEqual([
      ["example-reviews.com", "For most people the Baratza Encore ESP is the safe pick."],
      ["example.co.uk", "If you single-dose, look at the DF64 instead."],
    ]);
    expect(a.sources).toHaveLength(2);
    expect(a.usage.costUsd).toBeNull();
  });
});

describe("Gemini (Grounding with Google Search) on a fixture built from the docs", () => {
  it("puts the key in a header and sends the google_search tool", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const engine = geminiEngine(
      { model: "gemini-3.8-flash" },
      {
        fetch: stubFetch(fixture("engines/gemini-google-search.json"), seen),
        env: { GEMINI_API_KEY: "g-test" },
      },
    );
    await engine.ask(plain);
    expect(seen[0]!.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
    );
    expect((seen[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("g-test");
    expect(geminiRequest({ model: "m" }, plain).tools).toEqual([{ google_search: {} }]);
  });

  it("takes each source's domain from the chunk title, not the redirect URI", () => {
    const a = parseGemini([exchange(fixture("engines/gemini-google-search.json"))]);
    expect(a.sources.map((s) => s.domain)).toEqual(["example-reviews.com", "baratza.com"]);
    expect(a.citations.map((c) => c.domain)).toEqual([
      "example-reviews.com",
      "example-reviews.com",
      "baratza.com",
    ]);
    expect(a.searches).toHaveLength(2);
    expect(a.usage.inputTokens).toBe(14 + 512);
  });
});

describe("Perplexity (Sonar) on a fixture built from the docs", () => {
  it("sends the location as web_search_options.user_location", () => {
    expect(perplexityRequest({ model: "sonar" }, uk)).toMatchObject({
      model: "sonar",
      web_search_options: { user_location: { country: "GB", city: "London" } },
    });
  });

  it("resolves [n] markers to the citations list and keeps the reported cost", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const engine = perplexityEngine(
      { model: "sonar" },
      {
        fetch: stubFetch(fixture("engines/perplexity-sonar.json"), seen),
        env: { PERPLEXITY_API_KEY: "p-test" },
      },
    );
    const a = parsePerplexity(await engine.ask(plain));
    expect(seen[0]!.url).toBe("https://api.perplexity.ai/v1/sonar");
    expect(a.citations.map((c) => c.domain)).toEqual([
      "example.com.au",
      "example-reviews.com",
      "example.com.au",
    ]);
    expect(a.citations[0]!.citedText).toBe("The DF64 is the best value under $700 in Australia");
    expect(a.sources.map((s) => s.domain)).toEqual(["example-reviews.com", "example.com.au", "example.org"]);
    expect(a.usage.costUsd).toBe(0.0052);
  });
});

describe("HTTP errors", () => {
  it("retries 429 with retry-after, then succeeds", async () => {
    let n = 0;
    const waits: number[] = [];
    const ex = await postJson(
      "https://api.example.com",
      {},
      { q: 1 },
      {
        provider: "Test",
        sleep: async (ms) => void waits.push(ms),
        fetch: (async () =>
          n++ === 0
            ? new Response("{}", { status: 429, headers: { "retry-after": "3" } })
            : new Response('{"ok":true}', { status: 200 })) as unknown as typeof fetch,
      },
    );
    expect(ex.response).toEqual({ ok: true });
    expect(waits).toEqual([3000]);
  });

  it("says what the provider said, and what to check", async () => {
    await expect(
      postJson(
        "https://api.example.com",
        {},
        {},
        {
          provider: "OpenAI",
          fetch: stubFetch({ error: { message: "Incorrect API key provided" } }, [], 401),
        },
      ),
    ).rejects.toThrow(
      "OpenAI returned HTTP 401: Incorrect API key provided. Check the API key for this engine.",
    );
  });

  it("fails before any request when the key is missing, and the run treats that as fatal", async () => {
    await expect(perplexityEngine({ model: "sonar" }, { env: {} }).ask(plain)).rejects.toThrow(
      "PERPLEXITY_API_KEY is not set",
    );
    const missing = (() => {
      try {
        perplexityEngine({ model: "sonar" }, { env: {} }).ready!();
      } catch (e) {
        return e as EngineError;
      }
    })();
    expect(missing?.fatal).toBe(true);
    expect(() =>
      perplexityEngine({ model: "sonar" }, { env: { PERPLEXITY_API_KEY: "p" } }).ready!(),
    ).not.toThrow();
  });

  it("doesn't retry an account that is out of credit or quota, and stops the run on it", async () => {
    let calls = 0;
    const err = await postJson(
      "https://api.example.com",
      {},
      {},
      {
        provider: "OpenAI",
        sleep: async () => {},
        fetch: (async () => {
          calls++;
          return new Response(JSON.stringify({ error: { message: "You exceeded your current quota." } }), {
            status: 429,
          });
        }) as unknown as typeof fetch,
      },
    ).catch((e: EngineError) => e);
    expect(calls).toBe(1);
    expect(err).toMatchObject({ fatal: true, status: 429 });
    expect(new EngineError("Claude returned HTTP 400: Your credit balance is too low.", 400).fatal).toBe(
      true,
    );
    expect(new EngineError("Claude returned HTTP 529: Overloaded.", 529, true).fatal).toBe(false);
  });
});

describe("Claude's two search tools, recorded", () => {
  const read = (f: string) =>
    JSON.parse(readFileSync(`recordings/search-tool-comparison/${f}`, "utf8")) as Exchange[];

  it("the dynamic-filtering tool's answer cites nothing; the basic tool's cites its sources", () => {
    const dynamic = parseClaude(read("dynamic-web_search_20260209.json"));
    const basic = parseClaude(read("basic-web_search_20250305.json"));
    expect(dynamic.text.length).toBeGreaterThan(500);
    expect(dynamic.citations).toHaveLength(0);
    expect(basic.citations).toHaveLength(10);
  });
});

describe("answers that didn't finish", () => {
  const answer = (text: string, stopReason: string | null) => ({ text, stopReason }) as Answer;

  it("are not scored as answers that named nobody", () => {
    expect(unfinished("claude", answer("Partial list: the DF64", "max_tokens"))).toMatch(/max_tokens/);
    expect(unfinished("claude", answer("", "refusal"))).toMatch(/refusal/);
    expect(unfinished("gemini", answer("text", "SAFETY"))).toMatch(/SAFETY/);
    expect(unfinished("openai", answer("text", "incomplete"))).toMatch(/incomplete/);
    expect(unfinished("perplexity", answer("text", "length"))).toMatch(/length/);
    expect(unfinished("gemini", answer("", "STOP"))).toBe("the answer has no text");
    expect(unfinished("claude", answer("The DF64.", "end_turn"))).toBeNull();
    expect(unfinished("openai", answer("The DF64.", "completed"))).toBeNull();
  });
});
