# BiggerFish

BiggerFish is a standalone web search API and OpenCode V2 plugin built on TinyFish search and fetch, with result ranking enhanced by the Liquid D1.2 decision model.

- **Standalone API** (`packages/api`): wraps TinySearch and TinyFetch, reranks TinyFish results with per-result relevance and source-authority judgments from `liquid/d1.2-20261116` through OpenRouter Decisions, and falls back to native TinyFish order on any decision failure.
- **OpenCode V2 plugin** (`packages/opencode-biggerfish`): exposes `biggerfish` Code Mode tools (`tools.biggerfish.search`, `tools.biggerfish.fetch_content`) and a native websearch provider that call the standalone API.
- **Future LLM layer**: the biggerfish name and API are intended to later host an LLM answer/synthesis stage over the same ranked results. No LLM is used today; ranking uses a decision model only.

## Status

The standalone API is available in `packages/api` (run `bun run --cwd packages/api start`, then `bun run demo`). The OpenCode V2 plugin lands in a follow-up pull request. See package READMEs, `deploy/biggerfish.service`, and `docs/DECISIONS.md` for the ranking contract, truth table, deployment, and rollback.
