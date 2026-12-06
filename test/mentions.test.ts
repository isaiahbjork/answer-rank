import { describe, expect, it } from "vitest";
import { parseStudy } from "../src/config.ts";
import { brandMatcher } from "../src/parse/mentions.ts";

const study = parseStudy({
  id: "t",
  name: "t",
  engines: { claude: { model: "claude-sonnet-5-5" } },
  prompts: [{ id: "p", kind: "discovery", text: "best grinder?" }],
  brands: [
    { name: "Baratza", aliases: ["Encore ESP"] },
    { name: "Fellow", case: true, aliases: [{ text: "Opus", case: true }] },
    { name: "Breville", aliases: [{ text: "Sage", case: true }, "Smart Grinder Pro"] },
    { name: "Niche", case: true, aliases: ["Niche Zero"] },
    { name: "Turin", case: true, aliases: ["DF64", "DF64V"] },
    { name: "De'Longhi" },
    { name: "1Zpresso", aliases: ["J-Ultra"] },
  ],
});
const m = brandMatcher(study.brands);

describe("brand matching", () => {
  it("orders brands by first mention", () => {
    expect(m.brandsIn("Get the DF64. The Encore ESP is easier, and the Opus is quieter.")).toEqual([
      "Turin",
      "Baratza",
      "Fellow",
    ]);
  });

  it("keeps ordinary words out when the alias is case-sensitive", () => {
    expect(m.brandsIn("A fellow coffee lover gave sage advice about a niche hobby.")).toEqual([]);
    expect(
      m.brandsIn("Sage sells it in the UK; Fellow makes the Ode; the Niche Zero is discontinued."),
    ).toEqual(["Breville", "Fellow", "Niche"]);
  });

  it("matches on word boundaries only", () => {
    expect(m.brandsIn("The DF64V is new; the DF640 doesn't exist; Opuses are not a thing.")).toEqual([
      "Turin",
    ]);
    expect(m.find("The DF64V is new")[0]!.matched).toBe("DF64V");
  });

  it("allows spaces, hyphens and apostrophes to vary", () => {
    expect(m.brandsIn("encore-esp")).toEqual(["Baratza"]);
    expect(m.brandsIn("the J Ultra")).toEqual(["1Zpresso"]);
    expect(m.brandsIn("DeLonghi and De’Longhi")).toEqual(["De'Longhi"]);
    expect(m.find("DeLonghi and De’Longhi")).toHaveLength(2);
  });

  it("does not count brand names inside links", () => {
    expect(
      m.brandsIn("See [this review](https://www.baratza.com/encore-esp) or https://sage.com/df64"),
    ).toEqual([]);
  });

  it("counts overlapping aliases of one brand once", () => {
    expect(m.find("Smart Grinder Pro by Breville").map((x) => x.brand)).toEqual(["Breville", "Breville"]);
    expect(m.find("Niche Zero").map((x) => x.matched)).toEqual(["Niche"]);
  });
});
