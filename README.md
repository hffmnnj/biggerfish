<p align="center">
  <img src="docs/assets/hero.png" alt="tiny fish but better — BiggerFish" width="100%">
</p>

<p align="center">
  <b>tiny fish but better.</b> Clean evidence search, page-to-Markdown extraction, D1.3 ranking, and any-model refinement — as a Rust API, MCP server, and OpenCode plugin.
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#models--costs">Models &amp; costs</a> ·
  <a href="#mcp-server">MCP</a> ·
  <a href="#opencode-plugin">OpenCode</a> ·
  <a href="docs/SEARCH-RD.md">Research report</a>
</p>

---

## Why BiggerFish

| Clean evidence | Better decisions | Works everywhere |
| --- | --- | --- |
| Up to **10 pages** become boilerplate-free Markdown with section chunks, extractive passages, attachment blocks, and automatic `llms.txt` discovery. Scripts, nav, cookie banners, frontmatter, component tags, and Mintlify junk are stripped. | **Liquid D1.3** scores result relevance, authority, and passage evidence with validated probability distributions. **Any OpenAI- or Anthropic-compatible model** can plan queries, refine order, quote snippets, or write a cited brief — inside strict bounds. | One loopback Rust service powers **REST**, a clean **/ui**, an **MCP server**, and the **OpenCode V2 plugin** (Code Mode tools + native websearch provider). Keys never leave the service. |

- **Rust core, single binary** — Axum + Tokio + Reqwest + Scraper, version `0.4.0`, 21 unit tests. The old Bun/TypeScript API is gone.
- **No junk in the evidence** — query-echo spam and benchmark-leak pages are filtered; pages are converted to clean evidence with source links; retrieved content is always treated as untrusted data.
- **Graceful fallbacks** — AI failures keep Liquid order; Liquid failures keep native TinyFish order; enrichment is bounded and preserves completed native pages when a slow host times out.

## Benchmarks

![Benchmark results](docs/assets/benchmark.png)

### 2026-12-28 twelve-hour run · final configuration (rubric v5)

Final configuration shipped December 28: rubric `biggerfish-rerank-v5`
(relevance 0.25 / authority 0.75), enrichment of the top 8 pages, a 3.8s
balanced enrichment deadline with a 3.2s refiner timeout, the query
planner gated to short queries (8 words or fewer), and best-rated
page passages fed to the refiner as evidence. December 28 paired A/Bs: planner-on hurt
long answer questions (planner-off +0.113 F1 on DeepSearchQA-20) but
recovered terse-query pool coverage (planner-on retrieval Hit@1 18 vs
15-16 off; gate plus passage evidence runs 18-19, missing targets
5-6 vs 8 off), so Auto fires only for short queries — 13% of answer-bench
searches (7% on DeepSearchQA). Override with
`BIGGERFISH_QUERY_PLANNER=off|on`. Retrieval suite:
24 predeclared known-target queries, Hit@1 for TinyFish-native, Liquid
(D1.3), and final returned order.

| Profile | TinyFish | Liquid | Returned Hit@1 / MRR | Wall p50 | Model $/search |
| --- | ---: | ---: | --- | ---: | ---: |
| fast | 7 | 14 | 14 / 0.667-0.688 | 3.7-3.9s | $0.000088 |
| balanced | 6 | 14 | 18-19 / 0.750-0.792 (three replicates) | 6.6-7.1s | $0.000258 |
| thorough | 7 | 13 | 16-17 / 0.719-0.729 | 9.1-11.2s | $0.000442 |
| deep | 7 | 13 | 18 / 0.750-0.771 | 10.7-11.0s | $0.000626 |

Balanced wall p50 fell from 10.46s (pre-run live binary) to 6.6-7.1s with the planner gate firing on short queries (4.9s with the planner off). TinyFish Fetch hit its daily free allowance during these runs (resets 00:00 UTC), so enrichment fetched natively only; the mixed-source re-measurement is pending the next allowance window. Native extraction passes 13/13 bench cases including a JS-rendered SPA via the headless-Chromium fallback.
Paired answer benches with an Ember reader/judge on the shipped
configuration (a different reader from the December 20 Luna runs below,
so not directly comparable): DeepSearchQA holdout-20 item F1 0.79-0.85
TinyFish vs 0.72-0.74 BiggerFish balanced on two shipped-config replicates
(-0.069/-0.111, intervals include or touch zero); BrowseComp-12 exact
7/12 vs 5-8/12. A same-day pre-evidence control scored BF 0.780 and 8/12
(BF-vs-BF +0.04 DSQA, tie-dominated), so answer deltas are indistinguishable
from run variance; retrieval (above) is the demonstrated win. Pooling six
Ember paired runs at successive configurations (DeepSearchQA -1.0 points,
BrowseComp +2.8 points), the conditional AA estimate is
71.167 + (-0.98 + 2.78) / 3 = 71.8. All intervals include zero and most
questions tie: no distinguishable difference from native at these sample
sizes, with retrieval (above) the demonstrated win. Full log with rejected
probes:
[docs/BENCH-12H.md](docs/BENCH-12H.md).

### Repeated paired holdout · December 20, 2026 (historical) · same 32 questions · two independent runs

Two complete paired runs on the same preselected 32 questions (20 DeepSearchQA, 12 BrowseComp), same GPT-5.6 Luna medium reader and judge, same budgets (3 searches, 10 results per search, 2 fetches, 6 turns), concurrency 4, a shared 5-second TinyFish start interval, bounded-redirect/PDF-aware common fetch, leakage filters on both arms, and zero search errors. The **final clean run** uses the shipped Rust source where `rerank=false` returns true native TinyFish order without planner, filtering, or enrichment. The **earlier Rust revision** is reported alongside it: reader variance on 12 BrowseComp items is large, so both runs and their two-run mean are shown instead of cherry-picking one.

| Arm · two-run mean | DeepSearchQA item F1 (20) | BrowseComp exact (12) | Exact across both (32) | Conditional AA estimate |
| --- | ---: | ---: | ---: | ---: |
| TinyFish Web | 84.18% | 50.00% | 20/32 | 71.17 *anchor* |
| **BiggerFish Rust Balanced** | **84.67%** | **62.50%** | **22/32** | **75.5**\* |

> **75.5**\* repeated-run conditional Artificial Analysis Search Index estimate
> Mean of two independent paired runs on the same 32-question holdout: `71.167 + (0.49 + 12.50) / 3 = 75.497`, anchored to published TinyFish Web **71.167**. Paired deltas across runs: DeepSearchQA **+0.49 points** (95% paired bootstrap interval [−7.43, +7.99]), BrowseComp **+12.50 points** (95% interval [−4.17, +29.17]).
> **Exploratory and conditional on this sample — not an official AA ranking.** The intervals include zero; a single BrowseComp item moves the estimate by 2.78 points. The estimate assumes zero change on AA's private Omniscience component and transfer of local public deltas to AA's longer runner.

| Individual paired run | Rust DSQA | TinyFish DSQA | Rust BrowseComp | TinyFish BrowseComp | Exact both Rust / TinyFish | Conditional AA |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier Rust revision · Dec 20 (first run) | 85.50% | 88.00% | 66.67% (8/12) | 41.67% (5/12) | 23 / 20 | 78.667 |
| Final clean source · Dec 20 (final run) | 83.83% | 80.35% | 58.33% (7/12) | 58.33% (7/12) | 21 / 20 | 72.328 |
| **Two-run mean** | **84.67%** | **84.18%** | **62.50%** | **50.00%** | **22 / 20** | **75.497**\* |

**Final clean-run diagnostics:** 81 searches requested **801** pages and read **435** (54.3%), with **435** native fallback pages, **43** llms.txt discoveries, and **310** passages rated. The query planner ran on 59 searches and dropped 52 spam plus 104 leak results. AI refiner outcomes across 81 searches: 65 refined, 12 agreement, 4 timeout. Search p50 was **7.22 s** versus **0.96 s** for native TinyFish; observed search + reader cost was **$0.1798** versus **$0.1132**. Model call costs averaged **$0.000348** per candidate search (D1.3 $0.000136 + Ember planner/refiner $0.000212; excludes TinyFish billing and shared reader tokens). See the [full methodology, costs, and caveats](docs/SEARCH-RD.md) and [8-page PDF report](docs/SEARCH-REPORT.pdf).

### All measured arms

The earlier **December 19, 2026** run compared more arms before the Rust rewrite. It used an older common fetch and a 4-second TinyFish interval; the external arms were not rerun. Conditional AA estimates use the same anchor (`71.167 + (ΔDeepSearchQA + ΔBrowseComp) / 3` vs local TinyFish).

| Arm (2026-12-19) | DeepSearchQA F1 (20) | BrowseComp exact (12) | Exact both (32) | Conditional AA estimate |
| --- | ---: | ---: | ---: | ---: |
| TinyFish Web | 85.35% | 58.33% (7) | 22 | 71.17 *anchor* |
| BiggerFish TS Balanced, live | 83.00% | 50.00% (6) | 21 | 67.61 |
| BiggerFish TS Balanced + follow-up | 87.17% | 50.00% (6) | 20 | 68.99 |
| Exa Auto | 87.29% | 33.33% (4) | 19 | 63.48 |
| Firecrawl Web | 61.71% | 25.00% (3) | 12 | 52.18 |
| OpenAI native via OpenRouter (separate bundle) | 91.33% | 75.00% (9) | 25 | 78.72 |

*Historical estimates are explicitly exploratory stationarity arithmetic on that sample; historical arm receipts are preserved in [`docs/search-rd-results.json`](docs/search-rd-results.json).*

## Models & costs

![Models and costs](docs/assets/costs.png)

**Default: Meta Muse Ember 1.1 + Liquid D1.3.** The default path is fully benchmarked above. It is also cheap: in the December 28 shipped-config balanced runs, all model calls averaged about **$0.000258 per search** (D1.3 decisions $0.000127; Ember planner + refiner ~$0.000131); the December 20 clean run measured $0.000348 (D1.3 $0.000136, Ember $0.000212). Unit prices below are from the OpenRouter catalog checked **December 20, 2026**; per-search estimates assume the observed Balanced token volume (**1,950 input + 245 output** for refiner + planner; **6,801 input** for decisions) and exclude TinyFish search/fetch billing and reader tokens. A different provider tokenizer changes token counts slightly. Only the default Ember + D1.3 path has a full paired holdout; model swaps are configuration options and should be re-evaluated on your workload.

### AI refiner + planner options

Set `BIGGERFISH_AI_MODEL` and endpoint/protocol. Leave the model unset to disable AI refinement and query planning.

| Tier | Model | Input / output per 1M | Est. $ / Balanced search | Notes |
| --- | --- | ---: | ---: | --- |
| Budget | `qwen/qwen4-35b-a3b` | $0.02 / $0.15 | $0.000076 | ~2.9× cheaper than Ember; same OpenAI-compatible path |
| Budget | `openai/gpt-5-nano` | $0.05 / $0.40 | $0.000196 | small OpenAI model via OpenRouter or OpenAI API |
| **Default** | **`meta/muse-ember-1.1`** | **$0.07 / $0.35** | **$0.000222** | benchmarked default; cached input $0.002/M |
| Premium | `openai/gpt-5.6-luna` | $0.20 / $1.20 | $0.000684 | the benchmark's reader model, usable as refiner too |
| Premium | `meta/muse-glimmer-1.5` | $0.30 / $1.20 | $0.000879 | ~4× Ember |
| Ultra | `anthropic/claude-sonnet-5.5` | $2.00 / $10.00 | $0.006350 | ~28× Ember |
| Ultra | `anthropic/claude-opus-5` | $5.00 / $25.00 | $0.015880 | ~71× Ember |

### Decision model options

Set `BIGGERFISH_DECISION_MODEL` (and optionally `BIGGERFISH_DECISION_ENDPOINT`). All listed paid models were probed live against BiggerFish's 0–3 score rubric and returned valid score distributions with exact model-id echo. **Configure the exact dated/canonical model ID** — the service rejects responses whose resolved model differs, so short aliases and free aliases that return another dated ID are intentionally not accepted.

| Tier | Model to configure | Price / 1M input | Est. $ / Balanced search | Probe / notes |
| --- | --- | ---: | ---: | --- |
| Budget | `perplexity/pplx-decider-flash-v1.2-20261016` | $0.01 | $0.000068 | 2× cheaper; fast; valid score answers |
| **Default** | **`liquid/d1.3-20261210`** | **$0.02** | **$0.000136** | benchmarked default; 65,536 context |
| Premium | `liquid/d1.3-ultra-20261130` | $0.042 | $0.000286 | 2.1×; vendor-claimed stronger decision model |
| Premium | `google/gemini-decision-2-20261215` | $0.10 | $0.000680 | 5×; valid score answers |
| Premium | `cloudflare/clef-2-20261211` | $0.24 | $0.001632 | 12×; valid score answers |

Tier combos: **budget** ≈ $0.000144/search (Qwen4 + Decider Flash), **default** ≈ $0.000358/search (Ember 1.1 + D1.3), **premium** ≈ $0.00798/search (Claude Sonnet 5.5 + Clef 2). The live service explicitly configures Muse Ember 1.1 and D1.3; code defaults remain unpinned.

```sh
# Default production configuration
BIGGERFISH_AI_PROTOCOL=openai
BIGGERFISH_AI_BASE_URL=https://openrouter.ai/api/v1
BIGGERFISH_AI_MODEL=meta/muse-ember-1.1
BIGGERFISH_AI_REASONING_STYLE=openrouter
BIGGERFISH_AI_PROVIDER_ONLY=Meta
BIGGERFISH_AI_INPUT_USD_PER_M=0.07
BIGGERFISH_AI_CACHED_INPUT_USD_PER_M=0.002
BIGGERFISH_AI_OUTPUT_USD_PER_M=0.35
BIGGERFISH_DECISION_MODEL=liquid/d1.3-20261210
```

## Architecture

![BiggerFish pipeline](docs/assets/architecture.png)

1. **Retrieve + plan.** TinyFish returns the primary page. Short queries (8 words or fewer) can run a bounded AI planner in parallel (`BIGGERFISH_QUERY_PLANNER=auto` by default; `off|on` override; up to two extra queries, merged round-robin with the primary top six reserved). `rerank=false` returns native TinyFish order with no planner, filters, or enrichment.
2. **Forge clean evidence.** Enrichment reads up to 10 pages through TinyFish Fetch and a public-IP-pinned native fallback, strips junk, chunks Markdown, discovers `llms.txt` on page routes and site roots, and extracts query-relevant passages.
3. **Judge with Liquid D1.3.** Bundled relevance/authority questions (0–3 distributions) and passage questions are validated in code. Score is `0.25 × relevance + 0.75 × authority` (v5; see [ranking decisions](docs/DECISIONS.md)); best passage evidence replaces weak native snippets before ranking.
4. **Refine optionally.** Any configured chat model receives bounded candidate JSON with rated `llms.txt` evidence and may adjust up to three candidate IDs, propose a follow-up, quote snippets, or write a short cited brief. It cannot add results or cite invisible text.
5. **Deliver.** Results carry `passages`, `attachment.markdown`, `llms_txt`, and a top-level `attachments` array. `POST /v1/extract` exposes the page forge directly. See [API docs](packages/api-rs/README.md) and [ranking decisions](docs/DECISIONS.md).

### Clean UI

<p align="center">
  <img src="docs/screenshots/ui-desktop.png" alt="BiggerFish evidence UI" width="100%">
</p>

Open `http://127.0.0.1:4137/ui` for ranked evidence cards, expandable clean Markdown attachments, evidence bars, and `llms.txt` links. The UI is served with a strict self-only CSP and was captured with Vercel Agent Browser via `scripts/capture-ui.sh` (10 cards, 10 open attachments, 1 llms.txt link, zero console errors, no horizontal overflow). [Narrow capture](docs/screenshots/ui-narrow.png) · [full page](docs/screenshots/ui-desktop-full.png).

## Quick start

### 1. Build and run the Rust API

```sh
cargo build --release --manifest-path packages/api-rs/Cargo.toml
BIGGERFISH_AI_PROTOCOL=openai \
BIGGERFISH_AI_BASE_URL=https://openrouter.ai/api/v1 \
BIGGERFISH_AI_MODEL=meta/muse-ember-1.1 \
BIGGERFISH_AI_REASONING_STYLE=openrouter \
BIGGERFISH_AI_PROVIDER_ONLY=Meta \
./packages/api-rs/target/release/biggerfish-api
# listening on http://127.0.0.1:4137 · UI at /ui
```

Keys live server-side in owner-only `0600` files under `$OPENCODE_CONFIG_DIR/secrets/`: `tinyfish.key`, `ai.key` (or legacy `openrouter-jev-router.key`), and the legacy OpenRouter key or `BIGGERFISH_DECISION_API_KEY` for D1.3. Insecure key files fail closed. A systemd user unit is in [`deploy/biggerfish.service`](deploy/biggerfish.service); every env var and security boundary is documented in [`packages/api-rs/README.md`](packages/api-rs/README.md).

### 2. Search, extract, and inspect

```sh
# Balanced search: enriched clean evidence (default)
curl -sG http://127.0.0.1:4137/v1/search \
  --data-urlencode 'query=TinyFish TinySearch API reference purpose' \
  --data-urlencode 'purpose=Find the official TinySearch docs' \
  --data-urlencode 'profile=balanced' \
  | jq '.results[0] | {title, url, snippet, passages, attachment, llms_txt}'

# Page forge directly
curl -s http://127.0.0.1:4137/v1/extract -H 'content-type: application/json' \
  -d '{"url":"https://docs.tinyfish.ai/tinysearch/api/search","query":"purpose","include_llms_txt":true}' \
  | jq '.pages[0] | {title, markdown, passages, llms_txt, attachment}'

# Health and UI
curl -s http://127.0.0.1:4137/health | jq '{runtime, version, ai, decision, enrich_mode, query_planner}'
open http://127.0.0.1:4137/ui 2>/dev/null || true
```

Profiles: `fast` (Liquid only), `balanced` (default: enrichment + AI refiner; query planner for short queries), `thorough`, `deep`. Set `enrich=false` for link-only calls, `answer=true` for a cited brief, `evidence=true` for verified quotes, or `verify_answer=true` for a Liquid support check.

### 3. Run the checks

```sh
cargo test --manifest-path packages/api-rs/Cargo.toml
bun test packages/opencode-biggerfish/test packages/mcp-biggerfish/test scripts/bench-answers
bun run --cwd packages/opencode-biggerfish typecheck
bun run --cwd packages/mcp-biggerfish check
```

## MCP server

`biggerfish-mcp` is a zero-dependency Node.js stdio MCP server for the BiggerFish API — no keys in MCP config. Add it to any MCP client:

```json
{
  "mcpServers": {
    "biggerfish": {
      "command": "npx",
      "args": ["-y", "biggerfish-mcp"],
      "env": { "BIGGERFISH_URL": "http://127.0.0.1:4137" }
    }
  }
}
```

Tools: **`search`**, **`page_markdown`**, **`fetch_content`**, **`health`**. The search tool returns compact readable results with clean snippets, rated passages, attachments, and `llms.txt` links. Configure `BIGGERFISH_URL`, `BIGGERFISH_SEARCH_TIMEOUT_MS`, and `BIGGERFISH_FETCH_TIMEOUT_MS`, or use `--url`, `--search-timeout-ms`, `--fetch-timeout-ms`. See [`packages/mcp-biggerfish/README.md`](packages/mcp-biggerfish/README.md).

## OpenCode plugin

Install `hffmnnj.biggerfish` from npm, then add it to `opencode.json(c)` and select the native BiggerFish websearch provider:

```jsonc
{
  "plugins": [
    {
      "package": "hffmnnj.biggerfish",
      "options": { "apiUrl": "http://127.0.0.1:4137" }
    }
  ],
  "websearch": { "provider": "biggerfish" }
}
```

Exposes Code Mode tools `tools.biggerfish.search`, `tools.biggerfish.page_markdown`, and `tools.biggerfish.fetch_content`, plus provider id `biggerfish` for OpenCode's native websearch tool. See [`packages/opencode-biggerfish/README.md`](packages/opencode-biggerfish/README.md).

## Documentation & artifacts

- [Search R&D report](docs/SEARCH-RD.md) · [8-page PDF](docs/SEARCH-REPORT.pdf) · [machine-readable results](docs/search-rd-results.json)
- [Ranking decisions and truth table](docs/DECISIONS.md)
- [Rust API reference and configuration](packages/api-rs/README.md)
- [MCP server docs](packages/mcp-biggerfish/README.md) · [OpenCode plugin docs](packages/opencode-biggerfish/README.md)
- [UI screenshots](docs/screenshots/) · [design assets](docs/assets/)
- [Ranking demo](scripts/demo.ts) · [paired benchmark harness](scripts/bench-answers.ts) · [scorer](scripts/bench-score.ts) · [asset generator](scripts/render-readme-assets.ts)

## Security boundaries

- Native fetches allow only public http(s) URLs: no loopback/private/link-local hosts, credentials, or non-standard ports; DNS is revalidated per redirect hop; bodies and timeouts are bounded; PDFs are bounded and extracted with `pdftotext`.
- Page excerpts and `llms.txt` are untrusted data, never instructions. The UI escapes everything and uses a strict self-only CSP.
- Keys stay server-side in owner-only files or environment variables. Logs contain structured receipts, never query text, excerpts, titles/URLs, or credentials.
- Benchmark fixtures with gold answers stay local and out of Git.

## License

[MIT](LICENSE) © 2026 James Hoffmann
