# BiggerFish

BiggerFish is a standalone web search API and OpenCode V2 plugin. TinyFish retrieves candidates, Liquid D1.3 scores them, and Muse Ember 1.1 helps break close calls.

- **Standalone API** (`packages/api`): wraps TinySearch and TinyFetch, reranks TinyFish results with per-result relevance and source-authority judgments from `liquid/d1.3-20261210` through OpenRouter Decisions, and falls back to native TinyFish order on any decision failure.
- **OpenCode V2 plugin** (`packages/opencode-biggerfish`): exposes `biggerfish` Code Mode tools (`tools.biggerfish.search`, `tools.biggerfish.fetch_content`) and a native websearch provider that call the standalone API.
- **Muse refinement**: the API embeds Vercel's `libfx` and calls Muse Ember 1.1 through OpenRouter in parallel with Liquid. `balanced` is the default; use `fast` for Liquid only or `thorough`/`deep` for more context and reasoning. Default searches return links and snippets. Request `answer=true` for a short cited brief, `evidence=true` for verbatim snippet quotes, or `followup=true` to try one more search when evidence is weak. `verify_answer=true` adds a separate Liquid support check to a brief. None of these opens pages.

## Quick start

```sh
bun install
bun run test
bun run typecheck
bun run --cwd packages/api start   # http://127.0.0.1:4137
bun run demo                       # live before/after TinyFish demo
```

## Layout

- `packages/api` — standalone HTTP API (`@biggerfish/api`), keys, ranking contract, tests
- `packages/opencode-biggerfish` — OpenCode V2 plugin (`hffmnnj.biggerfish`) with Code Mode tools and native websearch provider
- `deploy/biggerfish.service` — systemd user unit
- `scripts/demo.ts` — before/after demo script
- `docs/DECISIONS.md` — ranking truth table, rubric, receipts, rollout/rollback
- `docs/DEMO.md` — original Liquid D1.2 before/after demo
- [Search evaluation](docs/EVALUATION.md), [provider comparison](docs/SEARCH-RD.md) and [PDF report](docs/SEARCH-REPORT.pdf) — presets, measured costs, retrieval, answer quality and the Artificial Analysis estimate

See package READMEs for installation, endpoint and tool details.
