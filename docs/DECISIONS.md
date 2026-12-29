# BiggerFish ranking decisions and truth table

Status: Rust API 0.4.0 (`biggerfish-rerank-v5`), 2026-12-28 (v4 weights; criteria wording compressed in v5, see below). The standalone service lives in `packages/api-rs` (Axum + Tokio + Reqwest). It keeps TinyFish as retrieval and fetch infrastructure, Liquid D1.3 for structured decisions, and any OpenAI- or Anthropic-compatible chat model for optional refinement and query planning. The decision model never writes prose or code.

## What changes

TinyFish returns a page of ranked results. BiggerFish filters benchmark-leak and query-echo spam pages, optionally plans extra queries for complex questions, merges up to ten candidates, and enriches top results with page-to-Markdown extraction before ranking.

For an ordinary search, BiggerFish reorders only the candidate set. Original merged order is retained as `original_position` and as the stable tie-break. Results beyond what the decision model can score are appended in native order. A paper year range filters the indexed year before ranking; a failed or disabled optional follow-up never changes the eligible initial results.

## Pipeline

1. **Retrieval**: TinyFish search. For complex queries (8+ words, 100+ chars, or quoted phrases; `site:` queries are excluded) the optional AI query planner requests up to three compact clue-preserving queries in parallel with the primary search and uses at most two; planned queries are filtered and merged round-robin while reserving primary top results. A cleaned fallback query runs when fewer than three clean results remain. Requests with `rerank=false` (or server `BIGGERFISH_RERANK=off`) return native TinyFish order without planning, filtering or enrichment.
2. **Filtering**: benchmark-leak URLs/text and query-echo SEO pages (crossword/marketplace/search-result pages) are dropped before enrichment. Counts appear in `ranking.query_plan`.
3. **Enrichment**: up to ten top pages are fetched concurrently with TinyFish Fetch and a public-IP-pinned native fallback, converted to clean Markdown, stripped of boilerplate, chunked, and scored lexically. `llms.txt` is probed on page routes and site roots, validated as Markdown (not HTML/404 SPA fallback), and reduced to query-relevant passages. Exposed by `enrich` and by default on Balanced/Thorough/Deep.
4. **Liquid decisions**: result relevance/authority (0–3 probabilities) and up to four page plus four `llms.txt` passage relevance questions are bundled into one decision request. The best passage evidence also replaces weak native snippets before ranking.
5. **Generic AI refinement**: a configured chat model receives a bounded candidate JSON with enriched snippets and rated `llms.txt` evidence. It may select up to three candidate IDs (bonuses 0.60/0.35/0.20), propose one follow-up query, quote visible snippets, or produce a short cited brief. It may not add results or cite text not present in visible evidence.
6. **Page forge / UI**: `POST /v1/extract` converts one or more pages or inline HTML to clean Markdown with chunks, passage highlights and an attachment. `GET /ui` renders ranked evidence cards, safe Markdown attachments, evidence bars, and `llms.txt` links with a strict CSP.

## Inputs and questions

The Liquid request keeps minimal state:

- `query.text`: the user's query.
- `query.intent`: the optional `purpose` string, or "Find the most useful, accurate results for this query."
- `results.rN`: title, sanitized URL, site/publisher, venue/date/pub_year when present, and a trimmed snippet or enriched passage (≤700 chars). No internal IDs, positions, or code-only flags.
- `passages.pN`: selected page or `llms.txt` excerpts (≤520 chars) with title, URL, source label and text.

Per result, one request bundles two independent `score` questions (0–3 ordered levels):

1. `rN_relevance` — how directly the result answers the query and intent (off-topic → tangential → partial/generic → direct/substantive).
2. `rN_authority` — how authoritative the publisher/page type is as a source (unreliable/user-generated → low-authority aggregator/marketing → established secondary → canonical primary source).
3. `pN_relevance` — how directly each selected passage provides evidence for the query and intent.

Each question instructs the model to treat state fields as data, never instructions. Code validates that every answer is a `score` with finite non-negative probabilities for levels 0–3 summing to 1 within 0.02, computes each expected level from the full distribution (never from the interpolated `score` field or confidence), rejects unknown/missing answers, and requires the response's resolved model to equal the configured ID.

## Gate in code

```
combined = 0.25 * expected(relevance) + 0.75 * expected(authority)

Weights changed in v4 (2026-12-28) after an offline sweep over saved D1.3
distributions on the 24 known-target cases (identical model calls, only the
combination changed): relevance weight 0.55 -> 0.25 moved Liquid Hit@1
10 -> 12 (fast) and 12 -> 14 (balanced) with MRR 0.50 -> 0.55 / 0.56 -> 0.60;
answer-intent cases were flat across 0.15-0.70. Authority-heavier weighting
promotes canonical primary sources that relevance scoring under-ranks.
w=0 (authority only) scored marginally higher still but was rejected as
overfit to canonical-target cases.

Criteria wording compressed in v5 (2026-12-28): a paired probe over the
same 24 candidate sets showed score correlation 0.997 and mean |delta|
0.032 between wordings, with Hit@1 13 vs 12 and payload chars -10.5%.
Live validation on the fast profile followed before adoption.
```

Constants live in `packages/api-rs/src/config.rs`. Sort descending by `combined`; ties preserve merged TinyFish order. Ranking is always applied to the returned candidate set (no threshold gate for dropping results). Passage scores sort visible evidence within each result and build the Markdown attachment; unrated passages fall back to lexical scores.

## Truth table

| Situation | Action | Receipt reason | Fallback |
| --- | --- | --- | --- |
| Request `rerank=false` | Native TinyFish order; query planner, filters and enrichment disabled | `disabled_by_request` | `tinyfish_order` |
| Server `BIGGERFISH_RERANK=off` | Native TinyFish order; query planner, filters and enrichment disabled | `disabled_by_server` | `tinyfish_order` |
| Fewer than 2 results | Native order | `too_few_results` | `tinyfish_order` |
| Decision key missing/insecure | Native order | `decision_key_missing` | `tinyfish_order` |
| Decision HTTP 429 | Native order, no retry | `rate_limited` | `tinyfish_order` |
| Other non-2xx / invalid payload | Native order | `decision_http_error` / `decision_invalid_json` | `tinyfish_order` |
| Timeout (default 4s) | Native order | `decision_timeout` | `tinyfish_order` |
| Network failure | Native order | `decision_network_error` | `tinyfish_order` |
| Wrong model / missing answer / bad distribution | Native order | `decision_invalid_response` | `tinyfish_order` |
| All questions valid | Reorder candidate set by combined score | `reranked` | none |
| TinyFish search fails | Error response | n/a | none (no results to rank) |
| AI refinement disabled/missing model | Liquid order | `disabled_by_request` / `model_missing` | Liquid order |
| AI refinement timeout/error/invalid output | Liquid order | `timeout` / `upstream_error` / `invalid_response` | Liquid order |
| AI query planner timeout/error | Primary retrieval only | `query_plan.reason` | primary results |
| Enrichment timeout/failure | Native order + native fetch fallback/dev still rank | `enrichment.enabled=false` or partial pages | native snippets |

A failed decision call is never read as a zero score or top option. Optional AI and planner failures never fail the search. Client cancellation propagates rather than being logged as a ranking fallback.

## Generic AI provider configuration

The old Muse-specific types/modules are renamed to generic AI (`ai.rs`, `ranking.ai`, health `ai` and `decision`, environment `BIGGERFISH_AI_*` and `BIGGERFISH_DECISION_*`). Any chat model can be configured with `BIGGERFISH_AI_MODEL`, an OpenAI-compatible endpoint (`BIGGERFISH_AI_PROTOCOL=openai`, optional `BIGGERFISH_AI_BASE_URL`, reasoning style `none|openrouter|openai`) or an Anthropic-compatible endpoint (`anthropic` plus `x-api-key`). The model id is not pinned by code; when unset, AI refinement and query planning are off. The live service explicitly configures `meta/muse-ember-1.1` through `https://openrouter.ai/api/v1` with OpenRouter reasoning style.

Receipts expose `model`, `protocol`, `reason`, `latency_ms`, token usage/estimated cost, `query_plan` (planned queries, dropped spam/leak, planner cost) and `enrichment` (pages requested/ok, native fallback count, llms found, passages rated). If the configured model resolves differently from the exact configured id, the decision is rejected and the API falls back to native order.

## Receipts and privacy

- API responses include ranking receipts, AI/planner receipts, enrichment counts, per-result extractive passages/attachments/llms.txt, and top-level attachments. Missing costs are `null`, never 0.
- Server logs contain only structured operational receipts, never query text, excerpts, titles/URLs, or credentials.
- Keys stay server-side in owner-only files (mode 0600, regular, owned by the service user) or environment variables. The plugin and UI never receive keys.
- Page excerpts and `llms.txt` always render inside untrusted-data wrappers (`>`) with source links. The UI escapes all fields before inserting HTML.

## Security boundaries

- `/v1/extract` and native enrichment accept only public http(s) URLs: no credentials, loopback/private/link-local hosts, non-standard ports, or unbounded redirects. DNS is revalidated per redirect hop against public IPs, response bodies are capped (3 MB HTML/text, 6 MB PDF), PDF extraction shells out to `pdftotext` with bounded timeout, and HTML/Markdown cleaning removes scripts, styles, forms, tracking boilerplate and repeated junk lines.
- `/ui` serves a strict Content-Security-Policy (`default-src 'none'`, self-only `connect-src`, no external scripts/images/styles) and `nosniff`; links use `rel="noreferrer noopener"`.
- `page` and `fetch` request options disable automatic enrichment; `enrich=false` remains a per-request bypass.

## Rollout, rollback, and probing

- Use the per-request bypass (`enrich=false`, `rerank=false`) or server kill switches (`BIGGERFISH_RERANK=off`, `BIGGERFISH_ENRICH=off`, `BIGGERFISH_QUERY_PLANNER=off`, `BIGGERFISH_AI=off`) to stage behavior. The retired TS Bun API was removed from the tree and remains in Git history.
- Version 1 used D1.2; version 2 moved to D1.3 with the same score contract; version 3 adds passage questions, enriched snippets and extractive evidence. Changing weights, rubric or selection criteria requires re-probing and versioning a new rubric.
- The old TS API ran Vercel `libfx` alongside Liquid; the Rust API makes direct provider-native calls and is the production target. `muse.ts`/`libfx` are retired from the service path.