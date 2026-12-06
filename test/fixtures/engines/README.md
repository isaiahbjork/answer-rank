# Engine fixtures

These are **built from each provider's API documentation**, not captured from live calls: the shapes
(field names, nesting, citation formats) follow the documented responses, and the text is written for
the tests. They check that each adapter reads what the docs say the API returns.

- `openai-responses-web-search.json`: OpenAI Responses API with the `web_search` tool (a `web_search_call`
  item with `action.sources`, then a `message` whose `output_text` carries `url_citation` annotations).
- `gemini-google-search.json`: Gemini `generateContent` with Grounding with Google Search
  (`groundingMetadata.webSearchQueries`, `groundingChunks` with redirect URIs and domain titles,
  `groundingSupports` linking text segments to chunks).
- `perplexity-sonar.json`: Perplexity Sonar chat completion (`citations`, `search_results`, `[n]` markers,
  `usage.cost`).
- `claude-web-search.json`: Claude Messages API with `web_search_20250305` (a `server_tool_use` block, a
  `web_search_tool_result` block, and text blocks carrying `web_search_result_location` citations).

The real recorded Claude answers live in `recordings/` and are tested end to end in `test/replay.e2e.test.ts`.
