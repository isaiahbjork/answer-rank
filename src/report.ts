import { ENGINE_LABEL } from "./engines/index.ts";
import { latestRun, usableRuns, type Replayed } from "./replay.ts";

const pct = (x: number) => `${Math.round(x * 100)}%`;

function table(rows: string[][], align: Array<"l" | "r">): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows
    .map((r) =>
      r.map((c, i) => (align[i] === "r" ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join("  "),
    )
    .join("\n");
}

/** The plain-text summary `answer-rank report` prints. */
export function textReport(all: Replayed): string {
  const r = latestRun(all);
  const { rollup: ru, study, runs } = r;
  const count = usableRuns(all).runs.length;
  const out: string[] = [];
  out.push(
    `${study.name}: run ${runs[0]!.meta.id}${count > 1 ? ` (the latest of ${count})` : ""}, ${ru.answers} answers, ${ru.errors} errors, $${(ru.costUsd + ru.gradeCostUsd).toFixed(2)}${ru.unpriced ? ` plus ${ru.unpriced} unpriced answers` : ""}`,
  );
  for (const engine of [...new Set(ru.brands.map((b) => b.engine))]) {
    out.push(
      "",
      `${ENGINE_LABEL[engine]}: share of voice (unprompted mentions; questions that name a brand don't count for it)`,
    );
    const rows = ru.brands
      .filter((b) => b.engine === engine && b.mentioned > 0)
      .sort((a, b) => b.shareOfVoice - a.shareOfVoice || b.mentioned - a.mentioned);
    out.push(
      table(
        [
          [
            "brand",
            "share",
            "named when not asked",
            "90% interval",
            "avg position",
            "named first",
            "positive/labelled",
          ],
          ...rows.map((b) => [
            b.brand,
            pct(b.shareOfVoice),
            `${b.unpromptedMentioned}/${b.unpromptedAnswers} ${pct(b.unpromptedRate)}`,
            `${pct(b.unpromptedInterval[0])}-${pct(b.unpromptedInterval[1])}`,
            b.avgPosition ? b.avgPosition.toFixed(1) : "-",
            pct(b.firstRate),
            `${b.sentiment.positive}/${b.sentiment.positive + b.sentiment.mixed + b.sentiment.neutral + b.sentiment.negative}`,
          ]),
        ],
        ["l", "r", "r", "r", "r", "r", "r"],
      ),
    );
    const unnamed = ru.brands.filter((b) => b.engine === engine && b.mentioned === 0).map((b) => b.brand);
    if (unnamed.length) out.push(`never named: ${unnamed.join(", ")}`);

    out.push("", "Variance: what changes between samples of the same question");
    out.push(
      table(
        [
          ["question", "first-named brand per sample", "same first pick", "list overlap"],
          ...ru.prompts
            .filter((p) => p.engine === engine)
            .map((p) => [p.promptId, p.topPicks.join(", "), pct(p.topAgreement), p.overlap.toFixed(2)]),
        ],
        ["l", "l", "r", "r"],
      ),
    );

    out.push("", "Most-cited domains");
    out.push(
      table(
        [
          ["domain", "answers citing", "citations", "answers that retrieved it"],
          ...ru.domains
            .filter((d) => d.engine === engine)
            .slice(0, 15)
            .map((d) => [
              d.domain + (d.ownedBy ? ` (${d.ownedBy})` : ""),
              String(d.citedAnswers),
              String(d.citations),
              String(d.retrievedAnswers),
            ]),
        ],
        ["l", "r", "r", "r"],
      ),
    );
  }
  if (ru.untracked.length)
    out.push(
      "",
      `Named but not tracked (add them to the study if they matter): ${ru.untracked
        .slice(0, 15)
        .map((u) => `${u.name} (${u.answers})`)
        .join(", ")}`,
    );
  return out.join("\n");
}
