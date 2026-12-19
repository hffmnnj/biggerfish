# BiggerFish API

Standalone HTTP API over TinyFish TinySearch/TinyFetch. By default it reranks each TinySearch page with the Liquid D1.2 decision model (`liquid/d1.2-20261116` via OpenRouter Decisions), using per-result relevance and source-authority score distributions. On any decision failure it returns native TinyFish order with a receipt.

## Run

Requires Bun 1.4+ and Node-compatible filesystem access.

```sh
bun install
bun run --cwd packages/api start
```

Defaults: `127.0.0.1:4137`. Configuration comes from environment variables; credentials are read from files, never CLI arguments:

- `OPENCODE_CONFIG_DIR` (default `$XDG_CONFIG_HOME/opencode-v2` or `~/.config/opencode-v2`)
- `secrets/tinyfish.key` — existing TinyFish key (owner-only regular file, mode 0600). Falls back to `TINYFISH_API_KEY` only when the file is missing.
- `secrets/openrouter-jev-router.key` — existing OpenRouter key shared with other OpenCode V2 plugins (owner-only regular file, mode 0600). Falls back to `OPENROUTER_API_KEY` only when the file is missing.
- `BIGGERFISH_HOST`, `BIGGERFISH_PORT` (default `127.0.0.1`, `4137`)
- `BIGGERFISH_RERANK=off` — kill switch to native TinyFish order while keeping the API up
- `BIGGERFISH_DECISION_TIMEOUT_MS` (default `4000`, range 250–30000)

Systemd user unit: `deploy/biggerfish.service`. Install with:

```sh
cp deploy/biggerfish.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now biggerfish.service
curl -s http://127.0.0.1:4137/health
```

## Endpoints

### `GET /health`

Returns `{ ok, service, version, model, rubric, weights, rerank_enabled, rerank_available, tinyfish_key, tinyfish_key_source, openrouter_key, openrouter_key_source }`. Returns 503 when the TinyFish key is missing. No credential values or credential paths are exposed.

### `GET /v1/search` or `POST /v1/search`

Takes TinySearch parameters plus `rerank` (boolean, default `true`). GET uses query parameters; POST takes a JSON object of the same names.

Supported fields: `query` (required, ≤2000 chars), `purpose` (≤2000), `location`, `language`, `include_domains`, `exclude_domains`, `domain_type` (`web`|`news`|`research_paper`), `after_date`, `before_date`, `recency_minutes`, `pub_year_min`, `pub_year_max`, `page` (0–10), `include_thumbnail`, `fetch` (JSON-encoded object, ≤256 chars), `rerank`.

Example:

```sh
curl -sG http://127.0.0.1:4137/v1/search \
  --data-urlencode 'query=best open source search engine' \
  --data-urlencode 'purpose=Find a production-ready self-hosted search engine to embed in a small app'
```

Response:

```json
{
  "query": "best open source search engine",
  "results": [
    {
      "position": 1,
      "original_position": 1,
      "site_name": "typesense.org",
      "title": "Typesense | Open Source Alternative to Algolia + Pinecone",
      "url": "https://typesense.org/",
      "snippet": "..."
    }
  ],
  "total_results": 10,
  "page": 0,
  "ranking": {
    "applied": true,
    "model": "liquid/d1.2-20261116",
    "rubric": "biggerfish-rerank-v1",
    "weights": { "relevance": 0.55, "authority": 0.45 },
    "fallback": null,
    "reason": "reranked",
    "latency_ms": 312,
    "usage": { "input_tokens": 2500, "output_tokens": 0, "cost": 0.00008 },
    "scores": [
      { "original_position": 1, "relevance": 2.71, "authority": 3, "combined": 2.84 }
    ]
  }
}
```

`position` is the final order; `original_position` is TinyFish's native order (1-based within the returned page). `ranking.scores` is ordered by final rank. Send `rerank=false` for raw native TinyFish order with `ranking.reason = "disabled_by_request"`.

Errors use `{ "error": { "code", "message", "details"? } }`. TinyFish rate limits return 429 with `Retry-After` when supplied. Request validation failures return 400. Missing server-side keys return 503. Upstream TinyFish auth/billing failures return safe 502 messages without echoing credentials.

### `POST /v1/fetch`

Wraps TinyFetch with validated fields: `urls` (1–10 http/https URLs), `purpose`, `format` (`markdown`|`html`|`json`), `links`, `image_links`, `iframe_links`, `page_metadata`, `ttl`, `per_url_timeout_ms`, `if_none_match`, `if_modified_since` (validators require a single URL), `include_etag_and_last_modified`, `include_selectors`, `exclude_selectors`, `highlights` (`query`, `max_passages`, `max_total_characters`). Returns TinyFish's `{ results, errors }`.

## Ranking contract

See `../../docs/DECISIONS.md`. The model judges relevance and authority per result; code combines the distributions with versioned weights, sorts stably, and falls back to native TinyFish order on every failure. No LLM is used in this package; an LLM answer layer is a planned future addition under the biggerfish name.
