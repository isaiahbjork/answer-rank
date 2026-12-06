import { analyzeRuns, studyOfRun, type AnalyzedAnswer } from "./analyze.ts";
import type { Study } from "./config.ts";
import { loadRuns, type LoadedRun } from "./recording.ts";
import { rollup, type Rollup } from "./rollup.ts";
import { writeDatabase } from "./store.ts";

export interface Replayed {
  study: Study;
  runs: LoadedRun[];
  answers: AnalyzedAnswer[];
  rollup: Rollup;
}

/**
 * Re-score every recorded answer with the current study's brands and aliases. Fixing an alias and
 * replaying re-scores history; changing a question's wording is refused, because the recorded answers
 * were to the old wording (give the new wording a new id instead).
 */
export function replay(study: Study, recordingsDir: string, dbFile?: string): Replayed {
  const runs = loadRuns(recordingsDir);
  for (const run of runs) {
    const asked = studyOfRun(run);
    for (const p of asked.prompts) {
      const now = study.prompts.find((x) => x.id === p.id);
      if (now && now.text !== p.text)
        throw new Error(
          `question "${p.id}" was "${p.text}" in run ${run.meta.id} and is now "${now.text}". ` +
            `Recorded answers belong to the old wording: give the new wording a new id.`,
        );
    }
  }
  const answers = analyzeRuns(runs, study);
  if (dbFile)
    writeDatabase(
      dbFile,
      study,
      runs.map((r) => r.meta),
      answers,
    );
  return { study, runs, answers, rollup: rollup(study, answers) };
}
