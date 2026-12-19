# BiggerFish ranking decisions and truth table

Status: version 1 (`biggerfish-rerank-v1`), 2026-12-19. Model pinned to `liquid/d1.2-20261116` through OpenRouter Decisions (`POST https://openrouter.ai/api/alpha/decisions`). The API keeps TinyFish as retrieval and fetch provider; the decision model never writes prose or code.

## What changes

TinyFish returns a page of up to 10 ranked results. BiggerFish preserves that candidate set and reorders only the first `MAX_RERANK_RESULTS` (12) when the model returns valid judgments. Original TinyFish order is retained as `original_position` and as the stable tie-break. Results beyond 12 are appended in native order.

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

- API response: `ranking` contains applied flag, pinned model, rubric, weights, reason, fallback, latency, usage (missing cost is `null`, never 0), and per-result expected relevance/authority/combined scores in final order.
- Server logs: one structured `biggerfish.ranking` line per decision includes the receipt plus raw answer probability vectors for each result, and never includes query text, snippets, result titles/URLs, or credentials.
- Keys stay server-side in owner-only files (mode 0600, regular, owned by the service user). The plugin calls the local API and never receives either key.

## Rollout, rollback, and probing

- Rollout is active at version 1 with a per-request bypass (`rerank=false`) and server kill switch (`BIGGERFISH_RERANK=off`). Rollback: set the kill switch or revert to the previous model/rubric/weights triple; keys and TinyFish retrieval are unchanged.
- Calibration evidence: live probes on 2026-12-19 compared raw TinyFish order against Liquid D1.2 score distributions for documentation, search-engine, Python free-threading, and Liquid model queries. Weights were set to 0.55/0.45 after a 0.65/0.35 probe let an unattributed benchmark blog outrank the official Python documentation on a "primary benchmarks and official documentation" query. The weights are a policy hypothesis for this rubric, not a claim of universal ranking quality; re-probe on representative traffic before swapping models or changing wording.
- The model alias is not used; the dated canonical slug is pinned. If OpenRouter resolves a different model ID, the decision is rejected and the API falls back to native order.

## Future LLM layer

An LLM answer/synthesis stage is planned later under the biggerfish name. It would consume the same ranked `results` and run after ranking; today no LLM is called and no generated answer is returned.
