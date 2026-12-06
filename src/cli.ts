import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { auditSite, type SiteAudit } from "./audit/audit.ts";
import { httpFetcher } from "./audit/fetch.ts";
import { chromeRenderer, type Renderer } from "./audit/render.ts";
import { ConfigError, ENGINE_IDS, loadSites, loadStudy, type EngineId } from "./config.ts";
import { replay } from "./replay.ts";
import { textReport } from "./report.ts";
import { gradeRun, runStudy } from "./run.ts";

const HELP = `answer-rank: how answer engines mention a brand, sampled enough times to see the variance.

  run <study.yaml> [--engines claude,openai,gemini,perplexity] [--samples N] [--max-usd X] [--prompts a,b] [--grade]
      Ask every question N times on each engine (live, needs that engine's key) and record the answers
      under recordings/<study id>/<run id>/. --grade also labels sentiment with claude-haiku-5-5.
  grade <run dir> --study <study.yaml> [--max-usd X]
      Label sentiment for a recorded run that has none yet.
  replay <study.yaml> [--recordings DIR] [--db FILE]
      Re-score every recorded answer (no network, no key), rebuild the SQLite file and print the report.
  audit <url ...> | --sites sites.yaml [--render] [--no-probe] [--out DIR]
      Check pages for AI crawlers: robots.txt, CDN user-agent blocks, noindex, sitemap, text without
      JavaScript (--render compares with headless Chrome), JSON-LD against the visible text, llms.txt.

Keys come from the environment or .env: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, PERPLEXITY_API_KEY.`;

function loadDotEnv(file = ".env"): void {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[2] && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2].replace(/^["']|["']$/g, "");
  }
}

function money(v: string | undefined, fallback: number): number {
  const n = Number(v ?? fallback);
  if (!Number.isFinite(n) || n <= 0) throw new ConfigError(`--max-usd must be a positive number, got "${v}"`);
  return n;
}

function engineList(v: string | undefined, available: EngineId[]): EngineId[] {
  if (!v) return available;
  return v.split(",").map((s) => {
    const id = s.trim() as EngineId;
    if (!ENGINE_IDS.includes(id))
      throw new ConfigError(`unknown engine "${s}" (choose from ${ENGINE_IDS.join(", ")})`);
    return id;
  });
}

const log = (line: string) => console.error(line);

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  loadDotEnv();
  const cap = process.env.ANSWER_RANK_MAX_USD;

  if (cmd === "run") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        engines: { type: "string" },
        samples: { type: "string" },
        "max-usd": { type: "string" },
        prompts: { type: "string" },
        out: { type: "string" },
        grade: { type: "boolean" },
      },
    });
    const file = positionals[0];
    if (!file)
      throw new ConfigError("run needs a study file: answer-rank run studies/espresso-grinders.yaml");
    const study = loadStudy(file);
    const maxUsd = money(values["max-usd"], Number(cap ?? 5));
    const engines = engineList(values.engines, Object.keys(study.engines) as EngineId[]);
    const outRoot = values.out ?? join("recordings", study.id);
    const meta = await runStudy(study, readFileSync(file, "utf8"), {
      engines,
      maxUsd,
      outRoot,
      log,
      ...(values.samples ? { samples: Number(values.samples) } : {}),
      ...(values.prompts ? { prompts: values.prompts.split(",") } : {}),
    });
    if (values.grade) {
      const left = maxUsd - meta.cost_usd;
      if (left > 0) await gradeRun(join(outRoot, meta.id), study, { maxUsd: left, log });
      else log(`not grading: the run used the whole $${maxUsd} cap (grade it later with answer-rank grade)`);
    }
    console.log(textReport(replay(study, outRoot)));
    return meta.errors ? 1 : 0;
  }

  if (cmd === "grade") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { study: { type: "string" }, "max-usd": { type: "string" } },
    });
    if (!positionals[0] || !values.study)
      throw new ConfigError("grade needs a run folder and --study <study.yaml>");
    const study = loadStudy(values.study);
    await gradeRun(positionals[0], study, { maxUsd: money(values["max-usd"], 1), log });
    return 0;
  }

  if (cmd === "replay" || cmd === "report") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { recordings: { type: "string" }, db: { type: "string" }, json: { type: "string" } },
    });
    if (!positionals[0])
      throw new ConfigError(`${cmd} needs a study file: answer-rank ${cmd} studies/espresso-grinders.yaml`);
    const study = loadStudy(positionals[0]);
    const dir = values.recordings ?? join("recordings", study.id);
    const db = values.db ?? join("data", `${study.id}.db`);
    const result = replay(study, dir, db);
    if (values.json) writeFileSync(values.json, JSON.stringify(result.rollup, null, 2) + "\n");
    console.log(textReport(result));
    log(`\n${result.answers.length} answers re-scored from ${dir}; SQLite written to ${db}`);
    return 0;
  }

  if (cmd === "audit") {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        sites: { type: "string" },
        render: { type: "boolean" },
        "no-probe": { type: "boolean" },
        out: { type: "string" },
      },
    });
    const targets = values.sites
      ? loadSites(values.sites).map((s) => ({ url: s.url, label: s.label ?? s.url }))
      : positionals.map((u) => ({ url: u, label: u }));
    if (targets.length === 0) throw new ConfigError("audit needs URLs or --sites sites.yaml");
    let renderer: Renderer | null = null;
    if (values.render) renderer = await chromeRenderer();
    const results: SiteAudit[] = [];
    try {
      for (const t of targets) {
        log(`auditing ${t.url}`);
        const r = await auditSite(t.url, t.label, {
          fetcher: httpFetcher(),
          renderer,
          probe: !values["no-probe"],
        });
        results.push(r);
        console.log(`\n${t.label}  ${t.url}`);
        for (const c of r.checks)
          console.log(`  ${c.status.toUpperCase().padEnd(4)}  ${c.title} [${c.label}]: ${c.summary}`);
      }
    } finally {
      await renderer?.close();
    }
    if (values.out) {
      mkdirSync(values.out, { recursive: true });
      const file = join(values.out, `${new Date().toISOString().slice(0, 10)}.json`);
      writeFileSync(file, JSON.stringify(results, null, 2) + "\n");
      log(`\nwrote ${file}`);
    }
    return results.some((r) => r.checks.some((c) => c.status === "fail")) ? 2 : 0;
  }

  console.log(HELP);
  return cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e instanceof ConfigError ? e.message : `error: ${e.message}`);
    process.exit(1);
  },
);
