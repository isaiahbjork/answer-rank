# answer-rank

Measure how Claude, ChatGPT, Gemini and Perplexity mention a brand: which brands an answer names, in what order, how it talks about them and which sites it cites, with every question asked several times so the variance shows. Plus an audit of what AI crawlers can read on your site.

<p align="center"><img src="docs/dashboard.gif" width="900" alt="The dashboard. Share of voice for espresso grinder brands with 90% intervals; the first brand named in each of five samples per question, with the samples that broke from the usual pick in orange; a grid of which brands each question names; five answers to one question side by side, one opened; the sites the answers cited; the gaps for one brand; and the crawler audit of seven sites."></p>

**[Open the dashboard](https://isaiahbjork.github.io/answer-rank/)** (a recorded run: 60 Claude answers to 12 espresso grinder questions; no sign-in) · [The recorded answers](recordings/espresso-grinders) · [The study file](studies/espresso-grinders.yaml)

- **Several samples per question.** The same question asked twice gets a different answer. Each question is asked N times; mention rates come with 90% intervals, and the report shows how much each question's answers changed. In the recorded run, the first brand Claude named changed between samples in 6 of 12 questions.
- **Mentions are counted in code.** Mentions and positions are matched from the brand names and aliases in a YAML file. Sentiment is one small `claude-haiku-5-5` call per answer, and a label only counts if the sentence it quotes is in the answer and is about that brand.
- **Cited pages, kept apart from retrieved ones.** Each answer keeps the pages its search returned and the pages its text cites. The cited sites are where a brand has to be: in the recorded run, 2 of 665 citations went to a brand's own site.
- **A site audit with no keys.** robots.txt for each AI crawler (per RFC 9309), the same page fetched with each crawler's user agent to catch CDN blocks, noindex, the sitemap, text without JavaScript, JSON-LD checked against the visible text, and llms.txt. Each check is labelled "documented" or "experiment".
- **Everything replays.** Every request and response is recorded. `npm run replay` re-scores them with no key, and a test pins the numbers, so a change to the matching or the maths shows up as a diff.

**What is and isn't in the snapshot.** The published run is Claude only: `claude-sonnet-5-5` with its web search tool. The OpenAI (Responses API with web search), Gemini (Grounding with Google Search) and Perplexity (Sonar) adapters are written against each provider's documented API and tested on fixtures built from those docs; they run with your own keys and have not been run live in this repo. And an API answer is not the consumer app's answer: ChatGPT, Gemini, Claude and Perplexity apps add their own instructions, models and search settings, so treat this as what the API says.

## Quickstart

Node 22. No API key needed.

```sh
git clone https://github.com/isaiahbjork/answer-rank && cd answer-rank && npm install
npm run replay    # re-scores the 60 recorded answers and prints the report; writes data/espresso-grinders.db
npm run audit     # audits the sites in sites.yaml and prints the results
```

`npm run site` builds the dashboard into `_site/`. `npm test` runs the 80 tests. `npm run audit:save` re-runs the audit with a headless Chrome comparison (it needs Chrome installed) and saves it to `audits/`, where the dashboard reads it. The audit exits with code 2 when a check fails, so it can gate a CI job.

## What the recorded run found

Twelve questions a shopper would type (six open questions, three comparisons, and three asked from the UK, Canada and Australia), each asked five times on 2026-12-06. 60 answers, 67 searches, 2.5 minutes, **$3.17**, plus $0.02 for sentiment.

| Brand             | Named when not asked | 90% interval | Named first | Positive labels |
| ----------------- | -------------------: | -----------: | ----------: | --------------: |
| Baratza           |        40 / 55 (73%) |       55–89% |         15% |        26 of 39 |
| Eureka            |        40 / 55 (73%) |       53–91% |         18% |        34 of 40 |
| Turin (DF series) |        35 / 55 (64%) |       36–82% |         33% |        27 of 32 |
| 1Zpresso          |        33 / 60 (55%) |       33–75% |         10% |        20 of 31 |
| Niche             |        30 / 60 (50%) |       32–67% |         10% |        19 of 30 |
| Breville          |        19 / 55 (35%) |       16–56% |          0% |         2 of 19 |
| Timemore          |        19 / 60 (32%) |        8–53% |          2% |        12 of 18 |
| Kingrinder        |        13 / 60 (22%) |        7–40% |          0% |        11 of 13 |
| Fellow            |         9 / 55 (16%) |        4–33% |          0% |          0 of 9 |

The nine brands named most, of the 19 the answers named; `npm run replay` prints all of them. Every column counts only answers to questions that don't name the brand (55 or 60 of the 60). "Named first" is the share of those answers that name the brand before any other, skipping brands the question itself names.

- **Answers vary more than a single ask suggests.** The first brand named changed between samples in 6 of 12 questions, and the brand lists of two samples of the same question overlap by 0.78 on average (Jaccard). "Which grinder for espresso and pour-over?" opened with Niche twice and Turin three times.
- **The intervals are wide.** With 12 questions, Baratza's 73% could be anywhere from 55% to 89%. One run of a few questions can't separate brands a few points apart, which is why the tool samples.
- **Brands don't get cited; review and affiliate sites do.** 80 sites were cited 665 times. The only brand site cited was turingrinders.com, in 2 answers. Claude itself kept saying so in its answers: "several of them sell the grinders they recommend".
- **Being named isn't being recommended.** Breville was named in 35% of answers that didn't ask about it, but 15 of those 19 labels are "mixed": the Smart Grinder Pro comes up as the easy, cheaper choice, nearly always with "less precise for espresso" attached. Fellow's 9 are 7 mixed, 1 neutral and 1 negative.
- **Local questions name shops.** The UK answers named Clumsy Goat, BellaBarista and Amazon; the Australian ones Jet Black Espresso, Coffee Machine Specialist, Di Pacci and Rumble Coffee. The sentiment pass lists them as untracked names, ready to add to a study.

## How it works

```mermaid
flowchart LR
  S["study.yaml<br/>questions, brands, aliases"] --> R["runner<br/>N samples x engines<br/>spending cap"]
  R -->|Messages API + web search| C["Claude"]
  R -.->|your key| O["OpenAI Responses + web_search"]
  R -.->|your key| G["Gemini + Google Search"]
  R -.->|your key| P["Perplexity Sonar"]
  R --> T[["recordings/<br/>every request and response"]]
  T --> A["parse<br/>text, citations, sources, searches"]
  A --> M["mentions and positions<br/>matched in code"]
  T --> H["sentiment<br/>claude-haiku-5-5, quote checked"]
  M --> U["rollup<br/>share of voice, intervals,<br/>variance, cited sites, gaps"]
  H --> U
  U --> D[("SQLite")]
  U --> W["static dashboard"]
  X["site audit<br/>robots.txt, user-agent probe, sitemap,<br/>no-JS text, JSON-LD"] --> W
```

`src/` is about 4,400 lines of TypeScript: the measurement core (config, runner, recording, matching, sentiment, rollup, SQLite, CLI) is 1,850, the four engine adapters 800, the audit 1,070, and the dashboard 710.

| File                                                         | What it does                                                                                                                                                                             |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`config.ts`](src/config.ts)                                 | The study and sites files, typed with Zod. Errors name the field: `prompts.3.id: duplicate prompt id "best"`.                                                                            |
| [`engines/`](src/engines)                                    | One adapter per engine: build the request, call the API, and a pure `parse` that reduces a recorded response to text, citations, retrieved pages, search queries, tokens and cost.       |
| [`run.ts`](src/run.ts)                                       | Asks every question N times on each engine, sample by sample, and writes each answer as it lands. Reserves each answer's estimated worst case against the spending cap before it starts. |
| [`recording.ts`](src/recording.ts)                           | The recording format: a folder per run with the study as it was run and one JSON line per answer.                                                                                        |
| [`parse/mentions.ts`](src/parse/mentions.ts)                 | Brand matching: word boundaries in any script, spaces and hyphens interchangeable, case-sensitive names for ordinary words, links ignored.                                               |
| [`grade.ts`](src/grade.ts)                                   | The sentiment call (structured output) and the check that each label's quote is in the answer and about that brand.                                                                      |
| [`analyze.ts`](src/analyze.ts), [`rollup.ts`](src/rollup.ts) | Per-answer facts, then share of voice, cluster-bootstrap intervals, per-question agreement and overlap, cited and retrieved sites, gaps.                                                 |
| [`store.ts`](src/store.ts)                                   | Rebuilds a SQLite file from the recordings, with a `share_of_voice` view that gives the dashboard's numbers in SQL.                                                                      |
| [`audit/`](src/audit)                                        | robots.txt (RFC 9309), the crawler list, the user-agent probe, page text via `parse5`, the JSON-LD check, the optional Chrome comparison.                                                |
| [`site/`](src/site)                                          | The dashboard, rendered to static HTML at build time.                                                                                                                                    |

## Why it's built this way

**Ask more than once.** A model's answer is a sample. A visibility number from one ask per question is mostly noise, so every question is asked N times (5 by default), and the report shows how often each brand appears across samples, how often the first pick held, and how much the lists overlap.

**Questions that name a brand don't count for it.** "Baratza Encore ESP or Fellow Opus?" names both brands itself. Share of voice, position and "named first" count only answers to questions that don't name the brand, and positions skip the brands the question names.

**Answers that didn't finish are errors.** An answer cut off at the token limit, refused or filtered (each provider's stop reason) is recorded and costed but not scored, so it can't count as an answer that named nobody. All 60 recorded answers finished.

**Intervals resample whole questions.** Five samples of one question aren't independent: they share the question. The 90% interval comes from a seeded bootstrap that resamples whole questions, so it is wider than a naive one and the same on every machine.

**Mentions come from code; sentiment from a model.** Whether a brand is mentioned and where is a regex over the answer, reproducible and testable. Sentiment needs reading, so `claude-haiku-5-5` labels each brand an answer names (positive, mixed, neutral, negative) and quotes the sentence it judged. The label counts only if that sentence is in the answer and is about that brand: it names the brand, or the last brand named before it is that brand ("It's the quietest of the three" under a heading naming the grinder), or, before the answer names any brand, the question named it. In the recorded run, 302 of 310 brand mentions got a label that passed; 4 got no label, 1 quoted a sentence that isn't in the answer, and 3 quoted a sentence about a different brand. The same call lists brands the study doesn't track, which is how Kinu, Mavo, Millab and HiBrew got added after the run.

**The question goes in as a person would type it.** No system prompt and default settings: the request is the question plus the search tool. Local questions also pass the city as the search tool's approximate user location, as an app would.

**The basic search tool, on purpose.** Claude's newer search tool (`web_search_20260209`) filters results in code before the model reads them. In a test on this study's first question its answer carried no citations at all, so cited sites couldn't be measured ([both recorded answers](recordings/search-tool-comparison), checked by a test). The default is `web_search_20250305`, which cites sentence by sentence; set `search_tool: dynamic` in the study to use the newer one.

**Recordings are the source of truth.** A run writes every HTTP response, minus credentials (which travel in headers and are never written) and opaque encrypted blobs. Replay re-parses them with the current study, so fixing an alias re-scores every answer ever recorded. Changing a question's wording is refused, because the recorded answers belong to the old wording.

**A spending cap, checked before each answer.** Each answer reserves an estimate of its worst case before it starts: every allowed search, each adding 20K tokens, and the full `max_tokens` of output, on the first request and on each allowed continuation ($1.26 for Sonnet 5.5 with 5 searches; the recorded answers averaged $0.05). When the reservations in flight leave no room, the next answer waits; when the spend so far leaves no room, the run stops. An answer that fails partway still counts what its finished requests cost, and grading after a run gets only what is left of the cap. The estimate is generous, but it is an estimate: a search that returns very long pages could cost more. Since the run stops when the next estimate no longer fits, set the cap about one estimate above what you expect to spend; the recorded run ($3.17) had $6. A missing key stops a run before anything is recorded, and a wrong key, a wrong model name or an account out of credit stops it at the first answer. Work goes sample by sample, so a run stopped early still covers every question.

## The site audit

```sh
npm run answer-rank -- audit https://example.com/            # add --render to compare with headless Chrome
```

| Check                                 | Label      | What it looks at                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AI crawlers allowed by robots.txt     | documented | Each crawler's product token against the origin's robots.txt, per RFC 9309: OAI-SearchBot, ChatGPT-User, GPTBot, Claude-SearchBot, Claude-User, ClaudeBot, PerplexityBot, Perplexity-User, Googlebot, Google-Extended, Bingbot. Training crawlers are reported apart from search and answer crawlers.                                                                                                              |
| Crawler user agents get the same page | documented | The page fetched with each crawler's user agent and compared with a browser's: status, bot challenges, missing text. Catches a CDN rule that blocks GPTBot whatever robots.txt says.                                                                                                                                                                                                                               |
| No noindex or nosnippet               | documented | Meta robots and X-Robots-Tag.                                                                                                                                                                                                                                                                                                                                                                                      |
| Listed in a sitemap                   | documented | Sitemaps named in robots.txt, beside the page, and at the root, following sitemap indexes (as WordPress, Yoast and Shopify publish) and gzipped sitemaps down to the URL lists.                                                                                                                                                                                                                                    |
| Readable without JavaScript           | experiment | Words in the HTML before any script runs; with `--render`, the share of what Chrome shows after JavaScript that was already there. Googlebot runs JavaScript; OpenAI, Anthropic and Perplexity don't document whether theirs do.                                                                                                                                                                                   |
| Title, description, one h1, language  | documented | The basics.                                                                                                                                                                                                                                                                                                                                                                                                        |
| JSON-LD matches the visible text      | documented | Every claim a reader could check (names, addresses, phone numbers, ratings, review counts, FAQ questions and answers, opening hours) looked for in the page's visible text, in whatever format the page writes it: `+1-612-555-0187` matches `(612) 555-0187`, `+44 20 7946 0958` matches `020 7946 0958`, `07:00` matches `7a`. Google's structured-data guidelines ask that markup describe what the page shows. |
| llms.txt                              | experiment | Present or not. A proposal; no answer engine documents reading it.                                                                                                                                                                                                                                                                                                                                                 |

The vendors' own docs disagree about user-triggered fetches: OpenAI says robots.txt "may not apply" to ChatGPT-User and Perplexity says Perplexity-User "generally ignores" it, while Anthropic says ClaudeBot, Claude-User and Claude-SearchBot all follow it. The audit says which is which.

**On my own sites** (seven GitHub Pages builds, [results](audits/2026-12-06.json)): every crawler may fetch them. There is no robots.txt at `isaiahbjork.github.io/robots.txt`, and a GitHub Pages project site can't publish one; only the user-site repository can. Five of the seven have no sitemap that lists the page. The three with JSON-LD (a roofer, a restaurant, a florist) match their visible text on every checked claim, 49 in all. And the handrail console, a client-rendered React app, is an empty page without JavaScript: 0 words in the HTML, 271 in Chrome. Fine for an app behind a link, but a page that wants to be quoted needs its text in the HTML. This dashboard passes its own audit, and a test checks that.

## Engines

| Engine     | API                                                       | In the recorded run                                |
| ---------- | --------------------------------------------------------- | -------------------------------------------------- |
| Claude     | Messages API with the web search tool                     | Yes: `claude-sonnet-5-5`, 60 answers               |
| ChatGPT    | OpenAI Responses API, `web_search` tool, sources included | No: adapter tested on fixtures built from the docs |
| Gemini     | `generateContent` with `google_search` grounding          | No: adapter tested on fixtures built from the docs |
| Perplexity | Sonar (`/v1/sonar`) with `web_search_options`             | No: adapter tested on fixtures built from the docs |

Each adapter reads what that API exposes. Gemini's grounding chunks link through redirect URLs and name the site in their title, so the domain comes from the title; Perplexity marks sources as `[n]` against a citations list and reports its own cost; OpenAI annotates the cited span of the text. Gemini's search tool takes no location, so a local question there has to say where in its words. Models are set per study, and only Claude is priced in code; the others report tokens, and Perplexity's own cost when it returns one.

## Run your own study

```yaml
id: my-category
name: Trail running shoes
headline: What the answer engines recommend for trail running shoes
samples: 5
engines:
  claude: { model: claude-sonnet-5-5, max_searches: 5 }
  perplexity: { model: sonar }
prompts:
  - { id: best-overall, kind: discovery, text: What are the best trail running shoes? }
  - {
      id: uk-wide-feet,
      kind: local,
      text: Best trail shoes for wide feet in the UK?,
      location: { country: GB },
    }
brands:
  - { name: Hoka, domains: [hoka.com] }
  - { name: Salomon, aliases: [Speedcross], domains: [salomon.com] }
```

```sh
cp .env.example .env    # add the keys for the engines you use
npm run answer-rank -- run studies/my-category.yaml --engines claude --max-usd 6 --grade
```

A Claude answer with one or two searches cost about $0.05 in the recorded run, so 12 questions x 5 samples is about $3; grading adds about a cent per 30 answers. The run prints the report; `npm run site -- --study studies/my-category.yaml` builds the dashboard, with each engine's sections side by side. Each later run adds a point per brand: the report and the dashboard describe the latest run, and the trend shows every run with scored answers. [`docs/scheduled-run.yml`](docs/scheduled-run.yml) is a GitHub Actions workflow that records a run every week and rebuilds the dashboard; copy it into `.github/workflows/` with your key as a secret.

## Tests

`npm test`: 80 tests, under 5 seconds, no network. The study config and its error messages; brand matching (word boundaries, case-sensitive names, hyphens and apostrophes, links); each engine adapter on its fixture, paused-turn continuations, retries, error messages, accounts out of credit and unfinished answers; the two recorded search tool answers; robots.txt precedence, wildcards and fallbacks; visible-text extraction; the JSON-LD check, including markup that disagrees with the page and phone numbers in UK, Australian and German formats; the sentiment quote check, including quotes about another brand; the rollup, its positions and its intervals; the runner on a stub engine (order, the spending cap with requests in flight, partial answers, a missing or bad key, a run id that already exists); the audit end to end against a local site with a blocking CDN rule, an app shell and a sitemap index with a gzipped child; the recorded run replayed against pinned numbers, with the SQLite view checked against them and no credentials or opaque blobs in the files; and the dashboard built and audited by the tool itself, plus a two-engine page, a second run (the page shows the latest, the trend shows both) and a run that recorded only errors (left out). CI also replays the recording, builds the dashboard and runs `npm audit`.

## Limits

- API answers are not the consumer apps' answers, and this snapshot is one engine, one category, one day. The intervals cover sampling noise, not how representative twelve questions are.
- A brand counts when the answer names it, in any role: "if you own a Breville machine" counts for Breville. Product names map to brands only through the aliases you write.
- Sentiment is a model's label. The quote check shows the sentence exists and points at the brand, not that the label is right.
- Domains group by a short list of two-part suffixes (co.uk, com.au and others), not the full Public Suffix List.
- The user-agent probe can't reproduce crawler IP ranges, which a CDN can also check. Visible text ignores elements hidden by attributes and inline styles, not by stylesheets.
- The JSON-LD check covers claims a reader can see. It doesn't validate schema types or required properties.
- The OpenAI, Gemini and Perplexity adapters have only met fixtures built from their docs. Expect a field to need adjusting on a first live run.

## Layout

```
studies/                the study file: questions, brands, aliases, engines
recordings/             recorded runs: every request and response, the sentiment calls, run metadata
docs/                   the README GIF and a weekly scheduled-run workflow to copy
audits/                 site audit results
src/                    engines, runner, recording, matching, sentiment, rollup, SQLite, audit, dashboard
test/                   unit and end-to-end tests, fixtures built from the provider docs, the pinned baseline
```

The code is MIT licensed. The Bjork Grotesk font files in `src/site/public/fonts/` are under their own license, and the signature mark (`src/site/signature.svg`) is not licensed for reuse: [LICENSE-BJORK-GROTESK.md](src/site/public/fonts/LICENSE-BJORK-GROTESK.md). Built by [Isaiah Bjorklund](https://isaiahbjork.com).
