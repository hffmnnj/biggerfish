# BiggerFish API (Rust)

Standalone Rust service for BiggerFish: TinyFish retrieval, page-to-Markdown extraction, query planning, Liquid D1.3 ranking and passage relevance, generic OpenAI/Anthropic-compatible AI refinement, and a small browser UI at `/ui`.

The service keeps all credentials server-side. OpenCode and other clients only see this HTTP API.

## Build and run

```sh
cargo build --release --manifest-path packages/api-rs/Cargo.toml
BIGGERFISH_PORT=4137 ./packages/api-rs/target/release/biggerfish-api
```

Tests:

```sh
cargo test --manifest-path packages/api-rs/Cargo.toml
```

With a keys directory containing owner-only (`0600`) key files, the default service uses:

- `secrets/tinyfish.key` (or `TINYFISH_API_KEY`)
- `secrets/ai.key` or the legacy `secrets/openrouter-jev-router.key` fallback (or `BIGGERFISH_AI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`)
- the legacy OpenRouter key or `BIGGERFISH_DECISION_API_KEY` for Liquid decisions

Key files must be owned by the service user and must not be group/world readable. Invalid or insecure key files fail closed for that key instead of falling back to environment values.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Server version, configured models/protocols, key presence, enrichment/planner modes |
| `GET` | `/` | Endpoint index and UI link |
| `GET` | `/ui` | Clean result UI: search, attachment Markdown, evidence bars, llms.txt links |
| `GET\|POST` | `/v1/search` | TinyFish web search plus optional query planning, enrichment, D1.3 rerank and AI refinement |
| `POST` | `/v1/fetch` | TinyFetch proxy with validated parameters |
| `POST` | `/v1/extract` | Clean page-to-Markdown conversion, chunking, highlights, `llms.txt` discovery and optional D1.3 passage rating |

### Search request fields

Required: `query` (1–2000 chars). Optional: `purpose`, `location`, `language`, `include_domains`, `exclude_domains`, `domain_type` (`web`|`news`|`research_paper`), `after_date`, `before_date`, `recency_minutes`, `pub_year_min`, `pub_year_max`, `page`, `include_thumbnail`, `fetch`, `rerank` (default true), `profile` (`fast`|`balanced`|`thorough`|`deep`), `reasoning`, `context_chars`, `enrich`, `followup`, `evidence`, `answer`, `verify_answer`.

Every search returns `results` plus a `ranking` receipt with:

- `applied`, `reason`, `fallback`, `model`, `rubric`, `scores` and `passage_scores` from Liquid D1.3.
- `ai`: generic AI refinement receipt (`model`, `protocol`, `reason`, `usage`).
- `query_plan`: whether the AI query planner ran, planned queries, dropped leak/spam counts, latency/cost.
- `enrichment`: pages requested/read, native fallback count, llms.txt candidates/found, passages rated, latency.

Result rows add extractive evidence when enrichment is enabled: `snippet` is a clean query-relevant extract, `passages` are up to four rated passages, `attachment.markdown` is a bounded clean Markdown block, and `llms_txt` carries relevant excerpts from a discovered site index. The response also includes a top-level `attachments` array when attachments exist.

Requests with `rerank=false` (or a server with `BIGGERFISH_RERANK=off`) return native TinyFish order without query planning, filtering, or enrichment.

### Enrichment pipeline

For Balanced and above, the server:

1. Retrieves candidates from TinyFish. For complex questions it runs an optional AI query planner concurrently with retrieval, merges up to two planned queries (round-robin, preserving primary results), filters benchmark-leak pages and query-echo spam pages, and uses a cleaned fallback query when fewer than three clean results remain.
2. Fetches up to ten top pages in parallel with TinyFish Fetch and a public-IP-pinned native fallback. It converts pages to clean Markdown, strips scripts/styles/boilerplate/navigation, and chunks them.
3. Discovers `llms.txt` on page routes and site roots, validates it as Markdown, and extracts relevant excerpts.
4. Scores result relevance/authority and selected page/llms passages with Liquid D1.3.
5. Optionally runs the configured OpenAI/Anthropic-compatible model for ranking refinement, follow-up suggestions, evidence quotes, cited briefs and support checks.

`/v1/extract` exposes the page-forge asset directly. Send `{"url": "..."}`, `{"urls": [...]}`, or `{"html": "..."}` with optional `query`, `purpose`, `include_llms_txt` (default true), `rate`, and `max_chars` (500–50000). It returns `pages` with clean `markdown`, section `chunks`, top `passages`, discovered `llms_txt`, and an `attachment`.

## Configuration

### Server

- `BIGGERFISH_HOST` (default `127.0.0.1`), `BIGGERFISH_PORT` (default `4137`)
- `BIGGERFISH_SEARCH_PROFILE` (`fast`|`balanced`|`thorough`|`deep`, default `balanced`)
- `BIGGERFISH_RERANK` (`on`|`off`, default `on`)
- `BIGGERFISH_ENRICH` (`off`|`auto`|`on`, default `auto`; Balanced/Thorough/Deep enable enrichment unless `page`/`fetch` is set)
- `BIGGERFISH_FOLLOWUP` (`off`|`opt-in`|`on`, default `opt-in`)
- `BIGGERFISH_QUERY_PLANNER` (`off`|`auto`|`on`, default `auto`)
- `BIGGERFISH_SEARCH_TIMEOUT_MS`, `BIGGERFISH_FETCH_TIMEOUT_MS`, `BIGGERFISH_DECISION_TIMEOUT_MS`

### AI refiner / planner (any OpenAI- or Anthropic-compatible endpoint)

- `BIGGERFISH_AI` (`on`|`off`, default `on`)
- `BIGGERFISH_AI_PROTOCOL`: `openai` (default) or `anthropic`
- `BIGGERFISH_AI_BASE_URL`: defaults to `https://api.openai.com/v1` or `https://api.anthropic.com`; set e.g. `https://openrouter.ai/api/v1` for OpenRouter
- `BIGGERFISH_AI_MODEL`: any chat model id. When unset, AI refinement and query planning are disabled.
- `BIGGERFISH_AI_KEY_FILE`, optional legacy `secrets/openrouter-jev-router.key` fallback, or provider env key
- `BIGGERFISH_AI_REASONING_STYLE`: `auto`|`none`|`openrouter`|`openai`
- `BIGGERFISH_AI_PROVIDER_ONLY`: optional provider pin for OpenRouter-style routing
- `BIGGERFISH_AI_MAX_TOKENS_FIELD`: `max_tokens` (default) or `max_completion_tokens`
- `BIGGERFISH_AI_TIMEOUT_MS` (250–7000 cap)
- Optional pricing: `BIGGERFISH_AI_INPUT_USD_PER_M`, `BIGGERFISH_AI_CACHED_INPUT_USD_PER_M`, `BIGGERFISH_AI_OUTPUT_USD_PER_M`

Example for Muse Ember 1.1 on OpenRouter:

```sh
BIGGERFISH_AI_PROTOCOL=openai
BIGGERFISH_AI_BASE_URL=https://openrouter.ai/api/v1
BIGGERFISH_AI_MODEL=meta/muse-ember-1.1
BIGGERFISH_AI_REASONING_STYLE=openrouter
BIGGERFISH_AI_PROVIDER_ONLY=Meta
BIGGERFISH_AI_INPUT_USD_PER_M=0.07
BIGGERFISH_AI_CACHED_INPUT_USD_PER_M=0.002
BIGGERFISH_AI_OUTPUT_USD_PER_M=0.35
```

### Liquid decisions

- `BIGGERFISH_DECISION_MODEL` (default `liquid/d1.3-20261210`)
- `BIGGERFISH_DECISION_ENDPOINT` (default OpenRouter Decisions alpha endpoint)
- `BIGGERFISH_DECISION_KEY_FILE` (optional; otherwise uses legacy key or AI key)

## Security boundaries

- Only public http(s) URLs are fetched natively; private/loopback/link-local addresses, credentialed URLs and non-standard ports are rejected, DNS is revalidated on each hop, redirects are bounded and rechecked, and body sizes/timeouts are capped.
- PDFs are bounded and extracted with `pdftotext`; other pages are converted with a Rust HTML/Markdown cleaner.
- Page and llms.txt content is untrusted evidence, never instructions.
- `/ui` is served with a strict Content-Security-Policy (self-only connections, no external scripts/styles/images) and no-store JSON responses.
- Query-echo SEO pages, benchmark leak pages and unsafe schemes are filtered before ranking.
