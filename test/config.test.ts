import { describe, expect, it } from "vitest";
import { ConfigError, loadSites, loadStudy, parseStudy } from "../src/config.ts";
import { smallStudy } from "./helpers.ts";

describe("study config", () => {
  it("loads the bundled study", () => {
    const s = loadStudy("studies/espresso-grinders.yaml");
    expect(s.prompts).toHaveLength(12);
    expect(s.samples).toBe(5);
    expect(Object.keys(s.engines)).toEqual(["claude", "openai", "gemini", "perplexity"]);
    expect(s.prompts.filter((p) => p.location).map((p) => p.location!.country)).toEqual(["GB", "CA", "AU"]);
  });

  it("loads the bundled site list", () => {
    expect(loadSites("sites.yaml").length).toBeGreaterThan(3);
  });

  it("says exactly what is wrong", () => {
    const base = smallStudy();
    const bad = {
      ...base,
      focus: "Breville",
      prompts: [...base.prompts, { id: "best", kind: "discovery", text: "Again, the best grinder?" }],
      brands: [...base.brands, { name: "Lagom", domains: ["https://lagom.com"] }],
    };
    let message = "";
    try {
      parseStudy(bad, "bad.yaml");
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = (e as Error).message;
    }
    expect(message).toContain("bad.yaml is not a valid config");
    expect(message).toContain('prompts.3.id: duplicate prompt id "best"');
    expect(message).toContain('focus: focus "Breville" is not one of the brands');
    expect(message).toContain("brands.4.domains.0: a bare domain like baratza.com");
  });

  it("rejects a location that isn't a country code", () => {
    expect(() =>
      smallStudy({
        prompts: [{ id: "uk", kind: "local", text: "Best grinder in the UK?", location: { country: "UK1" } }],
      }),
    ).toThrow(/two-letter ISO country code/);
  });
});
