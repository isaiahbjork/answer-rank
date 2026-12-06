import { describe, expect, it } from "vitest";
import { applyGrade, gradeRequest, parseGrade } from "../src/grade.ts";
import { brandMatcher } from "../src/parse/mentions.ts";
import { exchange, smallStudy } from "./helpers.ts";

const matcher = brandMatcher(smallStudy().brands);
const answer =
  "**Best overall: the DF64.** It's the most grinder for the money.\n\nThe Encore ESP is easier for beginners, but its static is annoying. The Kingrinder K6 is a good hand grinder.";

describe("sentiment grading", () => {
  it("asks for structured output from claude-haiku-5-5", () => {
    const req = gradeRequest("Best grinder?", answer) as unknown as Record<string, unknown>;
    expect(req.model).toBe("claude-haiku-5-5");
    expect((req.output_config as { format: { type: string } }).format.type).toBe("json_schema");
  });

  it("keeps a label only when its quote is really in the answer", () => {
    const g = applyGrade(
      {
        brands: [
          { name: "DF64", sentiment: "positive", quote: "Best overall: the DF64." },
          {
            name: "Encore ESP",
            sentiment: "mixed",
            quote: "The Encore ESP is easier for beginners, but its static is annoying.",
          },
          { name: "Fellow", sentiment: "negative", quote: "Fellow grinders are overpriced." },
        ],
      },
      answer,
      matcher,
    );
    expect(g.sentiments).toEqual([
      { brand: "Turin", sentiment: "positive", quote: "Best overall: the DF64.", verified: true },
      {
        brand: "Baratza",
        sentiment: "mixed",
        quote: "The Encore ESP is easier for beginners, but its static is annoying.",
        verified: true,
      },
      { brand: "Fellow", sentiment: "neutral", quote: "Fellow grinders are overpriced.", verified: false },
    ]);
  });

  it("lists brands the study doesn't track, if the answer really names them", () => {
    const g = applyGrade(
      {
        brands: [
          { name: "Kingrinder", sentiment: "positive", quote: "The Kingrinder K6 is a good hand grinder." },
          { name: "Comandante", sentiment: "positive", quote: "Comandante is the best." },
        ],
      },
      answer,
      matcher,
    );
    expect(g.untracked).toEqual(["Kingrinder"]);
  });

  it("combines two labels for one brand", () => {
    const g = applyGrade(
      {
        brands: [
          { name: "DF64", sentiment: "positive", quote: "Best overall: the DF64." },
          { name: "DF64", sentiment: "negative", quote: "It's the most grinder for the money." },
        ],
      },
      answer,
      matcher,
    );
    expect(g.sentiments[0]).toMatchObject({ brand: "Turin", sentiment: "mixed", verified: true });
  });

  it("parses a recorded grader response and prices it", () => {
    const { output, costUsd } = parseGrade(
      exchange({
        type: "message",
        model: "claude-haiku-5-5",
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: '{"brands":[{"name":"DF64","sentiment":"positive","quote":"Best overall: the DF64."}]}',
          },
        ],
        usage: { input_tokens: 1000, output_tokens: 100 },
      }),
    );
    expect(output.brands).toHaveLength(1);
    expect(costUsd).toBeCloseTo((1000 * 0.1 + 100 * 0.5) / 1e6, 12);
  });
});
