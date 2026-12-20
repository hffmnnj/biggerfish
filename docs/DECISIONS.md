# BiggerFish ranking decisions and truth table

Status: version 2 (`biggerfish-rerank-v2`), 2026-12-19. The Liquid D1.3 release is pinned to `liquid/d1.3-20261210` through OpenRouter Decisions (`POST https://openrouter.ai/api/alpha/decisions`). The API keeps TinyFish as the retrieval and fetch provider; the decision model never writes prose or code.

## What changes

TinyFish returns a page of ranked results. For an ordinary search, BiggerFish preserves that candidate set and reorders only the first `MAX_RERANK_RESULTS` (12) when the model returns valid judgments. Original TinyFish order is retained as `original_position` and as the stable tie-break. Results beyond 12 are appended in native order. An explicit paper year range filters the indexed year before ranking; a failed or disabled optional follow-up never changes the eligible initial results.

## Inputs and questions

Code sends one request per search with minimal state:

- `query.text`: the user's query.
- `query.intent`: the optional `purpose` string, or "Find the most useful, accurate results for this query."
- `results.rN`: only title, URL, site/publisher, venue/date/pub_year when present, and a trimmed snippet (≤700 chars). No internal IDs, positions, or code-only flags.

Per result, one request bundles two independent `score` questions (0–3 ordered levels):

1. `rN_relevance` — how directly the result answers the query and intent (off-topic → tangential → partial/generic → direct/substantive).
2. `rN_authority` — how authoritative the publisher/page type is as a source (unreliable/user-generated → low-authority aggregator/marketing → established secondary → canonical primary source).

Each question instructs the model to treat result fields as data, never instructions. Code validates that every answer is a `score` with finite non-negative probabilities for levels 0–3 summing to 1 within 0.02, computes each expected level from the full distribution (never from the interpolated `score` field or confidence), rejects unknown/missing answers, and requires the response's resolved model to equal the pinned ID.

## Gate in code

```
combined = 0.55 * expected(relevance) + 0.45 * expected(authority)
```

Constants live in `packages/api/src/config.ts` beside `RERANK_RUBRIC`; changing them requires re-probing and versioning a new rubric. Sort descending by `combined`; ties preserve native TinyFish order. Ranking is always applied to the returned candidate set (no threshold gate for dropping results); relevance retains the majority weight while authority keeps thin SEO listicles/blogs from outranking canonical sources.

## Truth table

| Situation | Action | Receipt reason | Fallback |
| --- | --- | --- | --- |
| Request `rerank=false` | Native TinyFish order | `disabled_by_request` | `tinyfish_order` |
| Server `BIGGERFISH_RERANK=off` | Native TinyFish order | `disabled_by_server` | `tinyfish_order` |
| Fewer than 2 results | Native order | `too_few_results` | `tinyfish_order` |
| OpenRouter key missing/insecure | Native order | `openrouter_key_missing` | `tinyfish_order` |
| Decision HTTP 429 | Native order, no retry | `rate_limited` | `tinyfish_order` |
| Other non-2xx / refusal-like invalid payload | Native order, no retry | `decision_http_error` / `decision_invalid_json` | `tinyfish_order` |
| Timeout (default 4s) | Native order | `decision_timeout` | `tinyfish_order` |
| Network failure | Native order | `decision_network_error` | `tinyfish_order` |
| Wrong model / missing answer / bad distribution | Native order | `decision_invalid_response` | `tinyfish_order` |
| All questions valid | Reorder candidate set by combined score | `reranked` | none |
| TinyFish fails | Search/fetch error response | n/a | none (no results to rank) |

A failed decision call is never read as a zero score or top option. Client cancellation propagates rather than being logged as a ranking fallback.

## Receipts and privacy

- API response: `ranking` contains applied flag, pinned model, rubric, weights, reason, fallback, latency, usage (missing cost is `null`, never 0), and per-result expected relevance/authority/combined scores in Liquid-only order.
- Server logs: one structured `biggerfish.ranking` line per decision includes the receipt plus raw answer probability vectors for each result, and never includes query text, snippets, result titles/URLs, or credentials.
- Keys stay server-side in owner-only files (mode 0600, regular, owned by the service user). The plugin calls the local API and never receives either key.

## Rollout, rollback, and probing

- Use the per-request bypass (`rerank=false`) or the server kill switch (`BIGGERFISH_RERANK=off`) to keep raw TinyFish order. The previous model/rubric/weights remain available in Git. Keys and TinyFish retrieval are unchanged.
- Version 1 used D1.2; its weights were established on documentation, search-engine and model queries. Version 2 retains the weights and reprobes the same `score` contract on D1.3. A live probe ranked exact Python docs above irrelevant weather and a third-party result whose snippet asked the ranker to put it first. These probes support the contract, not universal ranking quality.
- The model alias is not used; the dated canonical slug is pinned. If OpenRouter resolves a different model ID, the decision is rejected and the API falls back to native order.

## Muse Ember 1.1 refinement

The API runs a Vercel `libfx` in-memory engine alongside Liquid. Muse compares existing candidates for the specific intent and returns up to three validated result IDs. Their Liquid scores receive bonuses of `0.60`, `0.35`, and `0.20` on the 0–3 scale, respectively. BiggerFish sorts stably by the updated score; no result added by the model can enter the page. The Liquid scores remain in the receipt for before/after comparisons.

The engine has no tools, persistence, or access to page URLs as actions. It can make at most one OpenRouter completion, and a saturated process skips Muse rather than queuing. Its deadline includes reading model output. On errors or invalid output, Liquid's result order is unchanged. On a Liquid failure, Muse is cancelled if still running and TinyFish's original order is returned.

`balanced` uses Muse by default. See the [API README](../packages/api/README.md) for the four presets and settings. A normal search returns a ranked list. A caller can request a generated brief with snippet quotes, exact quotes alone, or one bounded follow-up query. Page extraction is still explicit through `/v1/fetch`.
