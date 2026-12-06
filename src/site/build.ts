import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { SiteAudit } from "../audit/audit.ts";
import { loadSitesFile, loadStudy } from "../config.ts";
import { latestRun, replay } from "../replay.ts";
import { renderPage } from "./page.ts";

export interface BuildOptions {
  study: string;
  recordings?: string;
  audits: string;
  /** sites.yaml, for its `about` line. Optional. */
  sites?: string;
  out: string;
  pagesUrl: string;
  repoUrl: string;
}

/**
 * Builds the static dashboard: one page rendered to HTML at build time, so it reads the same with or
 * without JavaScript (it passes its own audit). Data comes from the recordings and the newest audit
 * file; no API key, no network.
 */
export function buildSite(o: BuildOptions): { html: string; answers: number; audits: number } {
  const here = import.meta.dirname;
  const study = loadStudy(o.study);
  const replayed = replay(study, o.recordings ?? join("recordings", study.id));
  const current = latestRun(replayed);
  const files = existsSync(o.audits)
    ? readdirSync(o.audits)
        .filter((f) => f.endsWith(".json"))
        .sort()
    : [];
  const audits: SiteAudit[] = files.length
    ? JSON.parse(readFileSync(join(o.audits, files[files.length - 1]!), "utf8"))
    : [];

  // Empty the folder rather than replace it, so a server already serving it keeps working.
  mkdirSync(o.out, { recursive: true });
  for (const f of readdirSync(o.out)) rmSync(join(o.out, f), { recursive: true, force: true });
  mkdirSync(join(o.out, "data"), { recursive: true });
  cpSync(join(here, "public"), o.out, { recursive: true });
  const html = renderPage({
    replayed,
    audits,
    pagesUrl: o.pagesUrl,
    repoUrl: o.repoUrl,
    sitesAbout: existsSync(o.sites ?? "sites.yaml")
      ? loadSitesFile(o.sites ?? "sites.yaml").about
      : undefined,
    css: readFileSync(join(here, "style.css"), "utf8"),
    signatureSvg: readFileSync(join(here, "signature.svg"), "utf8").trim(),
  });
  writeFileSync(join(o.out, "index.html"), html);
  writeFileSync(
    join(o.out, "data", "rollup.json"),
    JSON.stringify(
      {
        study: study.id,
        runs: replayed.runs.map((r) => r.meta),
        latest: current.runs[0]!.meta.id,
        ...current.rollup,
      },
      null,
      2,
    ),
  );
  const last = current.runs[0]!.meta.started_at.slice(0, 10);
  writeFileSync(
    join(o.out, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${o.pagesUrl}</loc><lastmod>${last}</lastmod></url>\n</urlset>\n`,
  );
  return { html, answers: current.answers.length, audits: audits.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      study: { type: "string", default: "studies/espresso-grinders.yaml" },
      audits: { type: "string", default: "audits" },
      sites: { type: "string", default: "sites.yaml" },
      out: { type: "string", default: "_site" },
      "pages-url": { type: "string", default: "https://isaiahbjork.github.io/answer-rank/" },
      "repo-url": { type: "string", default: "https://github.com/isaiahbjork/answer-rank" },
    },
  });
  const r = buildSite({
    study: values.study,
    audits: values.audits,
    sites: values.sites,
    out: values.out,
    pagesUrl: values["pages-url"],
    repoUrl: values["repo-url"],
  });
  console.log(
    `wrote ${values.out}/index.html (${(r.html.length / 1024).toFixed(0)} KB) from ${r.answers} answers and ${r.audits} audited sites`,
  );
}
