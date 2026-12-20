# BiggerFish search R&D · December 20, 2026

[PDF report](SEARCH-REPORT.pdf) · [Machine-readable results](search-rd-results.json) · [UI screenshots](screenshots/) · [Ranking decisions and truth table](DECISIONS.md)

## Result

BiggerFish is now a Rust service in `packages/api-rs` (version `0.4.0`). TinyFish retrieves and fetches; a native page forge turns pages into clean, query-relevant Markdown; Liquid D1.3 scores results and passages; and any configured OpenAI- or Anthropic-compatible model can plan queries, refine ordering, quote evidence, or write a cited brief. The old Bun/TypeScript API is retired and removed from the tree. The OpenCode plugin stays a thin TypeScript adapter over the HTTP API.

On the complete 32-question paired holdout (20 DeepSearchQA, 12 BrowseComp), the Rust Balanced candidate with enrichment, query planning, and AI refinement scored:

- **DeepSearchQA item F1 85.50%** (20 graded, 8 reader-partial, 0 failed) versus **88.00%** for TinyFish Web. Paired delta **−2.5 points**, 95% bootstrap interval **[−14.17, +5.83]**.
- **BrowseComp exact 8/12 = 66.67%** versus **5/12 = 41.67%** for TinyFish Web. Paired delta **+25 points**, 95% bootstrap interval **[0, +50]**.
- **Exact across both splits: 23/32** versus **20/32**. Zero search errors in either arm.
- **Conditional Artificial Analysis Search Index estimate: 78.667**, computed as `71.167 + (−2.5 + 25) / 3` against the published TinyFish Web anchor of 71.167. This is exploratory arithmetic on this sample under the stated zero-private-component-change assumption, **not an official AA ranking**. The paired point estimate clears the exploratory 75+ target; the intervals include zero and the sample is small.

The gain came with a latency and cost tradeoff: candidate search call p50 was **12.387 s** (p95 19.303 s) versus **1.567 s** (p95 4.924 s) for raw TinyFish Web. Observed search-plus-reader cost was **$0.2338** versus **$0.1119** per 32-task run; the query planner and refiner added an estimated **$0.00566** and **$0.00970**. TinyFish and Liquid billing are not included in those receipts.

## Rust architecture

`packages/api-rs` is an Axum/Tokio/Reqwest/Scraper binary with 21 unit tests. It keeps all credentials server-side and exposes:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Version, runtime, configured AI/decision models and modes |
| `GET` | `/` | Endpoint index |
| `GET` | `/ui` | Clean evidence UI with result cards, attachments, evidence bars and llms.txt links |
| `GET\|POST` | `/v1/search` | Retrieval, optional query plan, enrichment, D1.3 ranking, optional AI refinement and briefs |
| `POST` | `/v1/fetch` | Validated TinyFetch proxy |
| `POST` | `/v1/extract` | Page-to-Markdown forge, chunks, passages, llms.txt discovery and optional D1.3 passage rating |

### Retrieval and evidence pipeline

1. **Retrieve and plan.** TinyFish returns the primary page of results. For complex non-`site:` queries, an optional AI planner runs concurrently with the primary search and returns up to two compact clue-preserving queries. Up to two planned searches are merged round-robin with the primary top six reserved. Benchmark-leak pages and query-echo SEO/marketplace pages are filtered; a cleaned fallback query runs when fewer than three clean results remain. The planner was skipped for 21 `site:` queries and failed cleanly on 4 of 79 benchmark searches.
2. **Enrich with clean extracted evidence.** Up to ten top pages are fetched concurrently through TinyFetch and a public-IP-pinned native fallback. The page forge strips scripts, styles, navigation, cookie banners, footers, frontmatter, blockquote markers, component tags such as `[card]`/`[accordion]`, and Mintlify boilerplate; it renders clean Markdown, splits by section, and selects query-relevant passages. It prefers TinyFetch output and falls back to native extraction.
3. **Discover `llms.txt`.** The service probes page routes and site roots, validates candidates as Markdown rather than HTML/404 fallbacks, and extracts relevant excerpts for both ranking and the AI refiner.
4. **Rank results and passages.** Liquid D1.3 (`liquid/d1.3-20261210`) answers bundled relevance and authority questions on a 0–3 ordered scale. Code validates the full probability distributions and rejects wrong/missing answers rather than treating them as zero. Result score is `0.55 * relevance + 0.45 * authority`; passage questions rate up to four page and four llms.txt excerpts. Best evidence replaces weak native snippets before ranking. Up to four passages per result are returned, with three page passages plus one llms.txt passage attached.
5. **Optional AI refinement.** The configured model receives bounded candidate JSON and may reorder up to three candidate IDs with small bonuses, propose a follow-up query, quote visible snippets, or write a short cited brief. It cannot add results or cite text not in the supplied evidence. Failures and timeouts fall back to Liquid order.
6. **Attach and render.** Search responses include per-result `passages`, `attachment.markdown`, `llms_txt`, and a top-level `attachments` array. `/v1/extract` exposes the same forge directly for one or more URLs or inline HTML.

### Generic AI configuration

No chat model ID is pinned in code. Set `BIGGERFISH_AI_PROTOCOL=openai|anthropic`, `BIGGERFISH_AI_BASE_URL`, and `BIGGERFISH_AI_MODEL`; when the model is unset, AI refinement and query planning are disabled. Key files are owner-only (`0600`) with environment fallbacks, and insecure key files fail closed. Reasons/usage/latency appear in receipts. The live service explicitly sets `meta/muse-ember-1.1` through OpenRouter with Meta provider routing and reasoning style, while the same code path accepts OpenAI- or Anthropic-compatible endpoints. Liquid decisions use separate `BIGGERFISH_DECISION_*` settings.

### Clean UI and screenshots

`/ui` renders ranked result cards with expandable clean Markdown attachments, evidence relevance bars, `llms.txt` links, loading/empty/error states, and a strict CSP (self-only connections, no external scripts/styles/images). It was captured with Vercel Agent Browser through the reproducible `scripts/capture-ui.sh` harness. The checked desktop capture showed 10 result cards, 10 open attachments, 1 llms.txt link, 48 focusable controls, zero console errors, and no horizontal overflow at 1280 px; the narrow capture is 430 px wide.

![BiggerFish UI desktop](screenshots/ui-desktop.png)

![BiggerFish UI narrow](screenshots/ui-narrow.png)

Full-page capture: [ui-desktop-full.png](screenshots/ui-desktop-full.png).

## Final paired holdout benchmark (2026-12-20)

The fixture protocol preselected 20 public DeepSearchQA questions and 12 public BrowseComp questions. Both arms received identical fixtures, the same GPT-5.6 Luna medium reader and judge, and the same budgets: up to three searches (including the initial question), up to 10 results per search, two common fetches, and six reader turns. Runs used concurrency 4 and a shared 5-second TinyFish start interval (the observed provider limit was 30 calls per window), giving zero HTTP 429s and zero search errors in both arms. The common public fetch used pinned public IPv4 with bounded redirects and PDF extraction for both arms; benchmark-leak and recognizable benchmark-text filters were applied to both arms. The candidate is the Rust service with Balanced profile, enrichment, query planner, and AI refiner enabled.

| Arm | DeepSearchQA item F1 (20) | BrowseComp exact (12) | Exact across both (32) | Search calls | Search p50 | Search p95 | Public fetch used/ok | Observed search + reader cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| TinyFish Web | 88.00% | 41.67% (5) | 20 | 85 | 1.567 s | 4.924 s | 40 / 17 | $0.1119 |
| BiggerFish Rust Balanced | 85.50% | 66.67% (8) | 23 | 79 | 12.387 s | 19.303 s | 25 / 11 | $0.2338 |

Paired outcomes: BrowseComp **3 wins / 0 losses / 9 ties**; DeepSearchQA **2 wins / 1 loss / 17 ties**. A paired percentile bootstrap (10,000 resamples, seed 20261219) gave:

| Split | Delta vs TinyFish | 95% paired interval |
| --- | ---: | ---: |
| DeepSearchQA | −2.5 points | [−14.17, +5.83] |
| BrowseComp | +25 points | [0, +50] |

### How the candidate used its budgets

- **Enrichment** ran on all 79 candidate searches: 785 pages requested, **500 read** (63.7%), **146 native fallback pages**, **25 `llms.txt` discoveries**, **301 passages rated** by D1.3. Aggregate enrichment latency was 546.5 s (about 6.9 s per search).
- **Query planner**: 54 searches planned, 21 skipped as `site:` queries, 3 upstream errors, 1 invalid response. Filtering dropped **43 spam** and **108 leak** results. Estimated planner cost **$0.005664**.
- **AI refiner**: 57 searches refined, 9 agreed with Liquid, 12 timed out, 1 upstream error. Estimated refiner cost **$0.009699**.
- **Reader fetches**: candidate used 25 common public fetches (11 ok), TinyFish 40 (17 ok), because the candidate reader relied more on the pre-enriched passages. Enrichment's own native fallback page count above is separate from the benchmark's shared reader fetch.

### Cost and receipts

| Cost component | TinyFish Web | Rust Balanced |
| --- | ---: | ---: |
| Observed search + reader model cost | $0.111884 | $0.233822 |
| Shared judge cost | $0.008235 | $0.007796 |
| Planner estimate | — | $0.005664 |
| AI refiner estimate | — | $0.009699 |

These are model-token receipts/estimates from the benchmark harness and configured pricing, not a full provider bill; TinyFish search/fetch billing and Liquid billing were not present in the receipts. Missing costs are `null`, never zero.

## How to read the estimate

[Artificial Analysis](https://artificialanalysis.ai/methodology/search-api) weights DeepSearchQA F1, BrowseComp accuracy, and private AA-Omniscience accuracy equally. Its published leaderboard checked on December 19, 2026 listed Exa Auto Objective 82.36, OpenAI Web Search Medium 74.40, Firecrawl 73.49, and TinyFish Web 71.17. BiggerFish has no official result.

The conditional estimate transfers the local **paired** public-component changes against TinyFish in percentage points: `71.167 + (DeepSearchQA change + BrowseComp change) / 3`. It assumes zero change on the private component and that the local public deltas transfer to AA's longer runner and question sets. Those assumptions are unverified. Our three-search/six-turn limits, shared fetch rules, smaller sample, and judge differ from AA's setup, and a paired sampling interval does not cover transfer risk. A single BrowseComp item moves the estimate by 2.78 points. The DSQA delta interval crosses zero and the BrowseComp interval starts at zero, so the point estimate is a directional result on this holdout, not proof of an official leaderboard placement.

## Earlier pre-Rust results (preserved)

The previous 2026-12-19 run on the retired TypeScript API compared more arms before the Rust rewrite. It used an older common fetch without redirects/PDF support and a 4-second TinyFish interval; the external arms were not rerun in the final paired run.

| Arm (2026-12-19) | DeepSearchQA F1 (20) | BrowseComp exact (12) | Exact across both (32) |
| --- | ---: | ---: | ---: |
| TinyFish Web | 85.35% | 58.33% (7) | 22 |
| TypeScript Balanced, live | 83.00% | 50.00% (6) | 21 |
| TypeScript Balanced + follow-up | 87.17% | 50.00% (6) | 20 |
| Exa Auto | 87.29% | 33.33% (4) | 19 |
| Firecrawl Web | 61.71% | 25.00% (3) | 12 |
| OpenAI native via OpenRouter (separate bundle) | 91.33% | 75.00% (9) | 25 |

Old conditional estimates (67.6 current Balanced, 69.0 follow-up) and the full historical arm data remain in [search-rd-results.json](search-rd-results.json). The 24-query known-source lookup had Exa at 14/24 Hit@1, BiggerFish at 12/24, TinyFish at 8/24, and Firecrawl at 7/24. The earlier four-paper title/aspect probe placed the target at #1 for Exa Publication 8/8 lookups, BiggerFish 7/8, Firecrawl Research Index 6/8, and Firecrawl academic web 1/8.

Research signals that informed the pipeline:

- [Attribution, Citation, and Quotation](https://aclanthology.org/2026.acl-long.1430/) (ACL 2026): evaluate citation support separately from answer correctness.
- [Adaptive Reasoning for Efficient Generative Retrieval](https://aclanthology.org/2026.emnlp-main.2224/) (EMNLP 2026): spend extra reasoning only when the query warrants it.
- [Learning When to Think](https://aclanthology.org/2026.findings-emnlp.1617/) (Findings of EMNLP 2026): weigh extra reasoning against latency, not only retrieval score.
- [MAPLE](https://arxiv.org/abs/2608.15624) (arXiv 2026): queries can be easy by title and hard by methodology or findings, so planning should preserve distinctive clues.

## Reproduce and verify

Rust build and tests, plugin/harness tests, and typecheck:

```sh
cargo test --manifest-path packages/api-rs/Cargo.toml
cargo build --release --manifest-path packages/api-rs/Cargo.toml
bun test packages/opencode-biggerfish/test scripts/bench-answers
bun run --cwd packages/opencode-biggerfish typecheck
```

Run the Rust candidate on loopback (for example port 4139) with TinyFish, Liquid, and generic AI settings, then run the paired benchmark and scorer:

```sh
bun scripts/bench-answers.ts --fixtures /path/to/holdout.json --limit 32 --concurrency 4 \
  --current http://127.0.0.1:4139 --candidate http://127.0.0.1:4139 \
  --arms tinyfish,candidate --tinyfish-interval-ms 5000 > run.jsonl
bun scripts/bench-score.ts run.jsonl --bootstrap 10000 > score.json
```

Keep raw answers, quotes, and gold fixtures out of Git. `--search-budget` and `--turn-budget` vary shared reader limits for sensitivity runs. Capture UI screenshots with:

```sh
scripts/capture-ui.sh http://127.0.0.1:4137 "TinyFish TinySearch API reference purpose" docs.tinyfish.ai docs/screenshots
```

The candidate source manifest hash for this run is `1bd4f77e21e2ccf0ecb75aba38b6a8218f969e2895b9a03f361ab36cac5a75fe`; the paired fixture hash and full receipts are recorded in [search-rd-results.json](search-rd-results.json). Revisions listed there are the pre-rewrite base commit; the manifest covers the Rust source and UI used for the final run.
