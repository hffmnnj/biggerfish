# BiggerFish

BiggerFish is a standalone Rust web search API and OpenCode V2 plugin. TinyFish retrieves candidates, a clean page-forge extracts query-relevant evidence, Liquid D1.3 scores results and passages, and any configured OpenAI- or Anthropic-compatible chat model can refine ordering or write cited briefs.

- **Rust API** (`packages/api-rs`): Axum service wrapping TinySearch/TinyFetch, clean page-to-Markdown extraction and chunking, automatic `llms.txt` discovery, optional AI query planning, Liquid D1.3 result and passage ranking, and generic provider AI refinement. It also serves a clean evidence UI at `/ui` and a `/v1/extract` page-forge endpoint.
- **OpenCode V2 plugin** (`packages/opencode-biggerfish`): exposes `tools.biggerfish.search`, `tools.biggerfish.page_markdown`, and `tools.biggerfish.fetch_content` in Code Mode, plus a native `biggerfish` websearch provider.
- **Clean evidence by default**: Balanced and above enrich top results with boilerplate-free Markdown passages, D1.3 ratings, extractive snippets, attachment blocks, and relevant `llms.txt` excerpts. Search results carry `passages`, `attachment`, and `llms_txt`; the plugin and UI render them without raw page junk. Query-echo SEO pages and benchmark-leak pages are filtered.
- **Generic model/provider config**: `BIGGERFISH_AI_PROTOCOL=openai|anthropic`, `BIGGERFISH_AI_BASE_URL`, `BIGGERFISH_AI_MODEL`, and `BIGGERFISH_AI_KEY_FILE`. No model id is hardcoded; when unset, AI refinement and query planning are off. Liquid decisions are configured separately with `BIGGERFISH_DECISION_*`.

## Quick start

```sh
cargo build --release --manifest-path packages/api-rs/Cargo.toml
./packages/api-rs/target/release/biggerfish-api   # http://127.0.0.1:4137 (+ /ui)
bun test packages/opencode-biggerfish/test scripts/bench-answers
cargo test --manifest-path packages/api-rs/Cargo.toml
bun run --cwd packages/opencode-biggerfish typecheck
```

The service reads owner-only keys from `$OPENCODE_CONFIG_DIR/secrets/` (`tinyfish.key`, `ai.key` or legacy `openrouter-jev-router.key`). See [`packages/api-rs/README.md`](packages/api-rs/README.md) for every endpoint, request field, environment variable and security boundary.

## Layout

- `packages/api-rs` — Rust API, page forge, query planner, ranking, AI client, UI, docs
- `packages/opencode-biggerfish` — OpenCode V2 plugin with Code Mode tools and native websearch provider
- `deploy/biggerfish.service` — systemd user unit for the Rust service
- `scripts/bench-answers.ts` — paired provider-swap benchmark harness
- `scripts/bench-score.ts` — scoring, paired bootstrap and conditional AA-scale arithmetic
- `scripts/capture-ui.sh` — reproducible UI screenshots with Vercel Agent Browser
- `scripts/demo.ts` — before/after ranking demo
- `docs/SEARCH-RD.md` / [PDF report](docs/SEARCH-REPORT.pdf) — architecture, presets, measured paired answer quality, costs and conditional Artificial Analysis estimate
- `docs/DECISIONS.md` — ranking truth table, receipts, security boundaries and rollout/rollback
- `docs/DEMO.md`, `docs/EVALUATION.md` — historical pre-Rust baselines

## UI and screenshots

Open `/ui` after starting the service for clean result cards, attached Markdown evidence, evidence-relevance bars, `llms.txt` links, and loading/error/empty states. Screenshots can be reproduced with Vercel Agent Browser:

```sh
scripts/capture-ui.sh http://127.0.0.1:4137 "TinyFish TinySearch API reference purpose" docs.tinyfish.ai docs/screenshots
```

The captured images are embedded in the PDF report and `docs/screenshots/`.

## Notes

- The old Bun TS API in Git history used Vercel `libfx`; the Rust service is the production path and makes provider-native HTTP calls.
- Benchmark fixtures with gold answers stay local/ignored; do not copy expected answers into production prompts or queries.
