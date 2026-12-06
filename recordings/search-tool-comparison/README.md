# Search tool comparison

Two recorded answers to the study's first question ("What's the best espresso grinder under $500?"),
from `claude-sonnet-5-5` on 2026-12-06, one with each version of Claude's web search tool. Opaque encrypted
fields are removed, as in every recording.

- `dynamic-web_search_20260209.json`: the newer tool, which filters search results in code before the
  model reads them. The answer carries no citations.
- `basic-web_search_20250305.json`: the tool the studies use by default. The answer cites its sources
  sentence by sentence (10 citations).

`test/engines.test.ts` parses both and checks the citation counts. This is why `search_tool: basic` is the
default: cited sites can't be measured from an answer that cites nothing.
