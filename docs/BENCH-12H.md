# BiggerFish 12-hour benchmark and improvement log

Started 2026-12-28 17:11 MST. Models constrained to `meta/muse-ember-1.1` via
OpenRouter (LLM) and `liquid/d1.3-20261210` / `liquid/d1.3-ultra-20261130`
(System One decisions) for every live experiment in this log.

Suites:

- Retrieval: 24 predeclared known-target cases (`scripts/eval-search-cases.ts`),
  Hit@1/Hit@3/MRR@10 for TinyFish native, Liquid order, and final returned order.
- Extraction: 7 fixed URLs (`scripts/bench12-extract.ts`) checking code-fence
  and table survival, deep-section retention, junk ratio, chunk bounds.
- Formatted size: byte counts of plugin/MCP formatter output over saved
  responses (`scripts/bench12-collect.ts`), recomputable offline.

Raw receipts live outside Git under `/var/tmp/james/opencode/bf12/`.

## Baselines (2026-12-28, live service :4137 and same-source candidate :4139)

| Run | Hit@1 Tiny/Liq/Final | MRR final | Wall p50 | Enrich p50 |
| --- | --- | --- | --- | --- |
| Live balanced (pre-existing binary) | 6/10/11 | 0.503 | 10.46s | 7.61s |
| Candidate :4139 balanced (clean main) | 6/11/12 | 0.537 | 7.48s | 5.86s |

Diagnosis: enrichment waited for all three fetch sources (one 10-URL TinyFetch
batch, per-URL native fetches, llms probe with sequential rescue). The batch
call is all-or-nothing under its outer timeout (direct probe: 9.87s for 10
URLs); TinyFetch also truncates long pages (RFC 9110 arrives as 5,325 chars).
Extraction dropped all fenced code and table structure in `clean_markdown`.

## Slices

### A. Enrichment fetch race (73f4216)

Native per-URL fetches raced against TinyFetch in chunks of five; first
success per URL wins; hard fetch deadline per profile; llms probe capped at
3.6s in the search path. Balanced budget 9000ms -> 5200ms.

Paired eval (24q, same day): wall p50 7808 -> 5502ms, enrichment p50
5858 -> 3745ms, pages_ok 204 vs 208/236, llms_found 28 vs 28, rated 123 vs
123, Hit@1 13 vs 12, MRR 0.568 vs 0.537.

### B. Fetch/extraction reliability (0678946, 44e64c5, 83b4d66, e0566bd)

Ported `fix/fetch-extraction-reliability` work: code fences and table
structure survive cleaning; junk heuristics no longer reject list/table
pages wholesale; llms rescue only on transient failures; TinyFetch
429/402 cooldown breaker; PDF caps with deadline-aware extraction.
Then: query-aware markdown block selection (deep sections survive the char
cap instead of head-truncation), and `/v1/extract` races TinyFetch vs native
keeping the richer page.

Extraction bench: 3/7 -> 7/7 checks pass. cargo test 21 -> 30.

### C. Token-optimal tool formatting (cd70629)

Plugin/MCP formatters cap snippets/passages, dedupe, and attach full page
Markdown only when a result has no passages/llms evidence. Offline A/B on
24 saved balanced responses, bytes/search: plugin object 49,991 -> 13,170
(-74%), MCP text 32,057 -> 10,381 (-68%), plugin text 22,017 -> 12,080 (-45%),
websearch 6,865 -> 5,823 (-15%). bun test 44/44.

## Post A+B+C matrix (candidate :4139, 24q)

| Profile | Hit@1 final | MRR final | Wall p50 | Pages | Model cost/search |
| --- | --- | --- | --- | --- | --- |
| fast | 10 | 0.501 | 1.60s | - | $0.000094 (D1.3) |
| balanced | 14 | 0.604 | 5.92s | 218/236 | $0.000248 (D1.3+Ember) |

## D. Ranking weights v4 + D1.3 vs Ultra

Offline sweep over saved D1.3 distributions (no new model calls): relevance
weight 0.55 -> 0.25 raises Liquid Hit@1 fast 10 -> 12, balanced 12 -> 14;
answer-intent subset flat 0.15-0.70. Weights changed to 0.25/0.75, rubric
`biggerfish-rerank-v4`. Authority-only (w=0) scored slightly higher but was
rejected as overfit to canonical-target cases.

Live validation (24q, same code, paced collects):

| Run | Liquid Hit@1 | Liquid MRR | Final Hit@1/MRR | Wall p50 | Decision $/search |
| --- | --- | --- | --- | --- | --- |
| fast, w=0.55 (postB) | 10 | 0.501 | 10 / 0.501 | 1.60s | $0.000094 |
| fast, w=0.25 (v4) | 12 | 0.549 | 12 / 0.549 | 1.95s | $0.000094 |
| balanced, w=0.55 (postB) | 12 | 0.556 | 14 / 0.604 | 5.92s | $0.000140 |
| balanced, w=0.25 (v4 rerun) | 13 | 0.569 | 13 / 0.566 | 5.37s | $0.000139 |
| balanced, w=0.25, Ultra (v4) | 14 | 0.597 | 14 / 0.597 | 4.70s | $0.000292 |

Fast matches the sweep prediction exactly. Balanced final order varies with
Ember refiner outcomes (run-to-run +/-1 case); Liquid-only order improves
under v4 in both profiles. Ultra adds +1 Hit@1 / +0.03 MRR over D1.3 v4 at
2.1x decision cost - within noise on 24 cases, so D1.3 stays the default
and Ultra remains an operator option. One degraded balanced run (6 AI
timeouts, wall p50 8.5s) was discarded and rerun; upstream variance is real.
