# BiggerFish

BiggerFish is a standalone web search API and OpenCode V2 plugin built on TinyFish search and fetch, with result ranking enhanced by the Liquid D1.2 decision model.

- **Standalone API** (`packages/api`): wraps TinySearch and TinyFetch, reranks TinyFish results with per-result relevance and source-authority judgments from `liquid/d1.2-20261116` through OpenRouter Decisions, and falls back to native TinyFish order on any decision failure.
- **OpenCode V2 plugin** (`packages/opencode-biggerfish`): exposes `biggerfish` Code Mode tools (`tools.biggerfish.search`, `tools.biggerfish.fetch_content`) and a native websearch provider that call the standalone API.
- **Future LLM layer**: the biggerfish name and API are intended to later host an LLM answer/synthesis stage over the same ranked results. No LLM is used today; ranking uses a decision model only.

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
- `docs/DEMO.md` — generated live TinyFish before/after demo

See package READMEs for installation, endpoint and tool details.
