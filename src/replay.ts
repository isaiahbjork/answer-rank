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

/** Only the runs with at least one scored answer: a run that recorded nothing but errors measured nothing. */
export function usableRuns(r: Replayed): Replayed {
  const scored = new Set(r.answers.filter((a) => !a.error).map((a) => a.runId));
  if (r.runs.every((run) => scored.has(run.meta.id))) return r;
  const runs = r.runs.filter((run) => scored.has(run.meta.id));
  const answers = r.answers.filter((a) => scored.has(a.runId));
  return { ...r, runs, answers, rollup: rollup(r.study, answers) };
}

/**
 * The newest run with a scored answer, on its own. The report and the dashboard describe this run;
 * older runs feed only the trend, so week four's numbers are week four's, not a four-week average.
 */
export function latestRun(r: Replayed): Replayed {
  const u = usableRuns(r);
  const last = u.runs[u.runs.length - 1];
  if (!last) throw new Error("no recorded run has a scored answer (every answer is an error)");
  if (u.runs.length === 1) return u;
  const answers = u.answers.filter((a) => a.runId === last.meta.id);
  return { ...u, runs: [last], answers, rollup: rollup(u.study, answers) };
}
