# BiggerFish search R&D · December 20, 2026

[PDF report](SEARCH-REPORT.pdf) · [Machine-readable results](search-rd-results.json) · [UI screenshots](screenshots/) · [Ranking decisions and truth table](DECISIONS.md) · [README](../README.md)

## Result

BiggerFish is a Rust service in `packages/api-rs` (version `0.4.0`) with a clean page forge, clean evidence UI, MCP server, and OpenCode plugin. TinyFish retrieves and fetches; up to ten pages become boilerplate-free Markdown with section chunks, rated passages, attachments, and automatic `llms.txt` discovery; Liquid D1.3 scores results and passages; any configured OpenAI- or Anthropic-compatible model can plan queries, refine ordering, quote evidence, or write a cited brief. The old Bun/TypeScript API is retired and removed from the tree.

On the same complete 32-question holdout (20 DeepSearchQA, 12 BrowseComp), two independent paired reader/judge runs were completed. Both runs and their two-run mean are reported because reader variance on 12 BrowseComp items is large:

- **Two-run mean conditional Artificial Analysis Search Index estimate: 75.497**, computed as `71.167 + (0.49 + 12.50) / 3` against the published TinyFish Web anchor of 71.167. This is exploratory arithmetic on this sample under the stated zero-private-component-change assumption, **not an official AA ranking**.
- **Two-run mean quality:** Rust Balanced **84.67%** DeepSearchQA item F1 vs **84.18%** for native TinyFish Web; **62.50%** BrowseComp exact vs **50.00%**; **22/32** exact across both vs **20/32**. Paired deltas across runs: DeepSearchQA **+0.49 points** (95% bootstrap interval **[−7.43, +7.99]**), BrowseComp **+12.50 points** (**[−4.17, +29.17]**).
- **Earlier Rust revision run:** Rust **85.50%** DeepSearchQA F1, **66.67%** BrowseComp exact (**8/12**), **23/32** exact across both; TinyFish **88.00%**, **41.67%** (**5/12**), **20/32**; conditional AA estimate **78.667**.
- **Final clean source run (native `rerank=false` for TinyFish):** Rust **83.83%**, **58.33%** (**7/12**), **21/32**; TinyFish **80.35%**, **58.33%** (**7/12**), **20/32**; conditional AA estimate **72.328**. Zero search errors in both runs.
- **Final clean run latency and cost:** candidate search call p50 **7.22 s** versus **0.96 s** for native TinyFish Web; observed search-plus-reader cost **$0.1798** versus **$0.1132** across 32 tasks. D1.3, Ember planner, and Ember refiner averaged **$0.000348** per candidate search (D1.3 $0.000136, Ember $0.000212), excluding TinyFish billing and shared reader tokens.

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

1. **Retrieve and plan.** TinyFish returns the primary page of results. For complex non-`site:` queries, an optional AI planner runs concurrently with the primary search and uses at most two compact clue-preserving queries. Planned searches are filtered and merged round-robin with the primary top six reserved. Benchmark-leak pages and query-echo SEO/marketplace pages are filtered; a cleaned fallback query runs when fewer than three clean results remain. Requests with `rerank=false` (or server `BIGGERFISH_RERANK=off`) return native TinyFish order without planning, filtering, or enrichment.
2. **Enrich with clean extracted evidence.** Up to ten top pages are fetched concurrently through TinyFetch and a public-IP-pinned native fallback. The page forge strips scripts, styles, navigation, cookie banners, footers, frontmatter, blockquote markers, component tags such as `[card]`/`[accordion]`, and Mintlify boilerplate; it renders clean Markdown, splits by section, and selects query-relevant passages. Each native page fetch is independently bounded so one slow host cannot discard completed pages.
3. **Discover `llms.txt`.** The service probes page routes and site roots, validates candidates as Markdown rather than HTML/404 fallbacks, and extracts relevant excerpts for ranking and the AI refiner.
4. **Rank results and passages.** Liquid D1.3 (`liquid/d1.3-20261210`) answers bundled relevance and authority questions on a 0–3 ordered scale. Code validates the full probability distributions and rejects wrong or missing answers rather than treating them as zero. Result score is `0.55 * relevance + 0.45 * authority`; passage questions rate up to four page and four llms.txt excerpts. Best evidence replaces weak native snippets before ranking. Up to four passages per result are returned, with three page passages plus one llms.txt passage attached.
5. **Optional AI refinement.** The configured model receives bounded candidate JSON with enriched snippets and rated llms.txt evidence. It may reorder up to three candidate IDs with small bonuses, propose a follow-up query, quote visible snippets, or write a short cited brief. It cannot add results or cite text not in supplied evidence. Failures and timeouts fall back to Liquid order.
6. **Attach and deliver.** Search responses include per-result `passages`, `attachment.markdown`, `llms_txt`, and a top-level `attachments` array. `/v1/extract` exposes the same forge directly. The same API powers the Rust UI, MCP server, and OpenCode plugin.

### Generic AI, costs, and model options

No chat model ID is pinned in code. Set `BIGGERFISH_AI_PROTOCOL=openai|anthropic`, `BIGGERFISH_AI_BASE_URL`, and `BIGGERFISH_AI_MODEL`; when the model is unset, AI refinement and query planning are off. Key files must be owner-only (`0600`) and fail closed. Liquid decisions use separate `BIGGERFISH_DECISION_*` settings.

The default path is **Meta Muse Ember 1.1 + Liquid D1.3**. In the final clean run, 81 candidate searches averaged **$0.000136** for D1.3 decisions and **$0.000212** for Ember planner plus refiner (total **$0.000348** per search, excluding TinyFish and shared reader). Planner cost was **$0.005839**, refiner cost **$0.011366**, and observed D1.3 cost **$0.011018**. Unit prices below are from the OpenRouter catalog checked December 20, 2026; per-search estimates assume observed Balanced token volume (1,950 input + 245 output for refiner + planner; 6,801 input for decisions). Only the default path has a full paired holdout; other options are configuration choices and should be re-evaluated on your own workload.

| Tier | Option | Price | Est. $ / Balanced search |
| --- | --- | ---: | ---: |
| LLM budget | `qwen/qwen4-35b-a3b` | $0.02 in / $0.15 out per M | $0.000076 |
| LLM budget | `openai/gpt-5-nano` | $0.05 in / $0.40 out per M | $0.000196 |
| **LLM default** | **`meta/muse-ember-1.1`** | **$0.07 in / $0.35 out per M** | **$0.000222** |
| LLM premium | `openai/gpt-5.6-luna` | $0.20 in / $1.20 out per M | $0.000684 |
| LLM premium | `meta/muse-glimmer-1.5` | $0.30 in / $1.20 out per M | $0.000879 |
| LLM ultra | `anthropic/claude-sonnet-5.5` | $2.00 in / $10.00 out per M | $0.006350 |
| LLM ultra | `anthropic/claude-opus-5` | $5.00 in / $25.00 out per M | $0.015880 |
| Decision budget | `perplexity/pplx-decider-flash-v1.2-20261016` | $0.01 / M in | $0.000068 |
| **Decision default** | **`liquid/d1.3-20261210`** | **$0.02 / M in** | **$0.000136** |
| Decision premium | `liquid/d1.3-ultra-20261130` | $0.042 / M in | $0.000286 |
| Decision premium | `google/gemini-decision-2-20261215` | $0.10 / M in | $0.000680 |
| Decision premium | `cloudflare/clef-2-20261211` | $0.24 / M in | $0.001632 |

All listed paid decision models were probed live against BiggerFish's 0–3 score rubric and returned valid score distributions with exact model-id echo. Configure the exact dated/canonical model ID; the service rejects responses whose resolved model differs, so short/free aliases that return a different dated ID are not accepted. Tier combos: budget ≈ $0.000144/search, default ≈ $0.000358/search, premium ≈ $0.00798/search. The live service explicitly configures Ember 1.1 and D1.3; code defaults remain unpinned.

### Clean UI and MCP

`GET /ui` renders ranked result cards with expandable clean Markdown attachments, evidence relevance bars, `llms.txt` links, loading/empty/error states, and a strict CSP (self-only connections, no external scripts/styles/images). It was captured with Vercel Agent Browser through `scripts/capture-ui.sh`; the checked desktop capture showed 10 result cards, 10 open attachments, 1 llms.txt link, 48 focusable controls, zero console messages, and no horizontal overflow at 1280 px. The narrow capture is 430 px wide. `biggerfish-mcp` is a zero-dependency Node.js stdio MCP server exposing `search`, `page_markdown`, `fetch_content`, and `health` over the same loopback API (package `biggerfish-mcp`).

![BiggerFish UI desktop](screenshots/ui-desktop.png)

## Repeated paired holdout benchmark (2026-12-20)

The fixture protocol preselected 20 public DeepSearchQA questions and 12 public BrowseComp questions. Both arms received identical fixtures, the same GPT-5.6 Luna medium reader and judge, and the same budgets: up to three searches (including the initial question), up to 10 results per search, two common fetches, and six reader turns. Runs used concurrency 4 and a shared 5-second TinyFish start interval, giving zero HTTP 429s and zero search errors. The common public fetch used pinned public IPs with bounded redirects and PDF extraction for both arms; benchmark-leak and recognizable benchmark-text filters were applied to both arms.

Two independent complete runs were collected on the same fixtures. The **earlier Rust revision** run used an earlier Rust candidate build; the **final clean source** run used the shipped Rust source and sent the TinyFish arm to `rerank=false` (native TinyFish order; query planner, filters, and enrichment disabled) on the same binary as the candidate.

| Run | Arm | DeepSearchQA item F1 (20) | BrowseComp exact (12) | Exact across both (32) | Conditional AA estimate |
| --- | --- | ---: | ---: | ---: | ---: |
| Earlier Rust revision | TinyFish Web | 88.00% | 41.67% (5/12) | 20/32 | anchor 71.17 |
| Earlier Rust revision | BiggerFish Rust Balanced | 85.50% | 66.67% (8/12) | 23/32 | 78.667 |
| Final clean source | TinyFish Web | 80.35% | 58.33% (7/12) | 20/32 | anchor 71.17 |
| Final clean source | BiggerFish Rust Balanced | 83.83% | 58.33% (7/12) | 21/32 | 72.328 |
| **Two-run mean** | **TinyFish Web** | **84.18%** | **50.00%** | **20/32** | **anchor 71.17** |
| **Two-run mean** | **BiggerFish Rust Balanced** | **84.67%** | **62.50%** | **22/32** | **75.497**\* |

Paired deltas across the two-run mean: DeepSearchQA **+0.49 points** (95% paired bootstrap **[−7.43, +7.99]**, 20 questions) and BrowseComp **+12.50 points** (95% **[−4.17, +29.17]**, 12 questions). A paired percentile bootstrap (10,000 resamples, seed 20261219) resampled fixtures within each split using per-question means across the two runs.

### Final clean run budgets and diagnostics

- **Enrichment:** 81 searches requested **801** pages and read **435** (54.3%), with **435** native fallback pages, **43** llms.txt discoveries, and **310** passages rated.
- **Query planner:** 59 searches planned; dropped **52 spam** and **104 leak** results. Estimated planner cost **$0.005839**.
- **AI refiner:** 65 refined, 12 agreement, 4 timeout. Estimated refiner cost **$0.011366**.
- **Search timing and shared fetches:** candidate search p50 **7.22 s** (p95 13.46 s), TinyFish **0.96 s** (p95 2.73 s); candidate public reader fetches: 25 (8 ok); TinyFish: 38 (11 ok). Enrichment's own native fallback pages above are separate from the benchmark's shared reader fetch.

### Cost, receipts, and caveats

Observed search + reader cost in the final clean run was $0.1798 for Rust Balanced versus $0.1132 for TinyFish Web; shared judge costs and all per-run receipts are in [search-rd-results.json](search-rd-results.json). These are model-token receipts/estimates from the harness and configured pricing, not a full provider bill; TinyFish search/fetch billing was not present in receipts. Missing costs are `null`, never zero. Default model cost averaged $0.000136 for D1.3 and $0.000212 for Ember planner/refiner ($0.000348 total per candidate search).

Artificial Analysis weights DeepSearchQA F1, BrowseComp accuracy, and private AA-Omniscience accuracy equally. Its published leaderboard checked on December 19, 2026 listed Exa Auto Objective 82.36, OpenAI Web Search Medium 74.40, Firecrawl 73.49, and TinyFish Web 71.17. BiggerFish has no official result. The conditional estimate transfers local paired public-component deltas against TinyFish: `71.167 + (DeepSearchQA change + BrowseComp change) / 3`. It assumes zero change on the private component and that local deltas transfer to AA's longer runner and question sets; neither is verified. Our three-search/six-turn limits, shared fetch rules, smaller sample, and judge differ from AA's setup, and a paired sampling interval does not cover transfer risk. The individual run estimates were 78.667 and 72.328; the two-run mean is 75.497. Both repeated-run intervals include zero, and a single BrowseComp item moves the estimate by 2.78 points. This is a directional result on this holdout, not proof of official placement.

## Earlier pre-Rust results (preserved)

The previous 2026-12-19 run on the retired TypeScript API compared more arms before the Rust rewrite. It used an older common fetch without redirects/PDF support and a 4-second TinyFish interval; external arms were not rerun in the final paired run.

| Arm (2026-12-19) | DeepSearchQA F1 (20) | BrowseComp exact (12) | Exact across both (32) | Conditional AA estimate |
| --- | ---: | ---: | ---: | ---: |
| TinyFish Web | 85.35% | 58.33% (7) | 22 | 71.17* |
| TypeScript Balanced, live | 83.00% | 50.00% (6) | 21 | 67.61 |
| TypeScript Balanced + follow-up | 87.17% | 50.00% (6) | 20 | 68.99 |
| Exa Auto | 87.29% | 33.33% (4) | 19 | 63.48 |
| Firecrawl Web | 61.71% | 25.00% (3) | 12 | 52.18 |
| OpenAI native via OpenRouter (separate bundle) | 91.33% | 75.00% (9) | 25 | 78.72 |

*Anchor row. Old conditional estimates and full historical arm receipts remain in [search-rd-results.json](search-rd-results.json). The earlier 24-query known-source lookup had Exa at 14/24 Hit@1, BiggerFish at 12/24, TinyFish at 8/24, and Firecrawl at 7/24. The earlier four-paper title/aspect probe placed the target at #1 for Exa Publication 8/8 lookups, BiggerFish 7/8, Firecrawl Research Index 6/8, and Firecrawl academic web 1/8.

Research signals that informed the pipeline:

- [Attribution, Citation, and Quotation](https://aclanthology.org/2026.acl-long.1430/) (ACL 2026): evaluate citation support separately from answer correctness.
- [Adaptive Reasoning for Efficient Generative Retrieval](https://aclanthology.org/2026.emnlp-main.2224/) (EMNLP 2026): spend extra reasoning only when the query warrants it.
- [Learning When to Think](https://aclanthology.org/2026.findings-emnlp.1617/) (Findings of EMNLP 2026): weigh extra reasoning against latency, not only retrieval score.
- [MAPLE](https://arxiv.org/abs/2608.15624) (arXiv 2026): queries can be easy by title and hard by methodology or findings, so planning should preserve distinctive clues.

## Reproduce and verify

```sh
cargo test --manifest-path packages/api-rs/Cargo.toml
cargo build --release --manifest-path packages/api-rs/Cargo.toml
bun test packages/opencode-biggerfish/test packages/mcp-biggerfish/test scripts/bench-answers
bun run --cwd packages/opencode-biggerfish typecheck
bun run --cwd packages/mcp-biggerfish check
```

Run the Rust candidate on loopback (for example port 4139) with TinyFish, Liquid, and generic AI settings, then run the paired benchmark and scorer. Both arms can use the same service: the `tinyfish` arm sends `rerank=false`.

```sh
bun scripts/bench-answers.ts --fixtures /path/to/holdout.json --limit 32 --concurrency 4 \
  --current http://127.0.0.1:4139 --candidate http://127.0.0.1:4139 \
  --arms tinyfish,candidate --tinyfish-interval-ms 5000 > run.jsonl
bun scripts/bench-score.ts run.jsonl --bootstrap 10000 > score.json
```

Keep raw answers, quotes, and gold fixtures out of Git. `--search-budget` and `--turn-budget` vary shared reader limits for sensitivity runs. Capture UI screenshots and regenerate README design assets with:

```sh
scripts/capture-ui.sh http://127.0.0.1:4137 "TinyFish TinySearch API reference purpose" docs.tinyfish.ai docs/screenshots
bun scripts/render-readme-assets.ts
```

The candidate source manifest hash for this run is recorded in [search-rd-results.json](search-rd-results.json) under `frozen_candidate_source_manifest_sha256`, alongside the paired fixture hash and full receipts.
