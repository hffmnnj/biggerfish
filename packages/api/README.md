# BiggerFish API

Standalone HTTP API over TinyFish TinySearch/TinyFetch. Liquid D1.3 scores relevance and source authority; Muse Ember 1.1 can refine close calls using the existing snippets. Both models use OpenRouter. When Muse fails, the search keeps the Liquid ranking. When Liquid fails, it keeps TinyFish's order.

## Run

Requires Bun 1.4.2+, Node-compatible filesystem access, and a supported `libfx` native addon for Muse (Linux glibc or macOS, x64/arm64). Without the addon, ordinary Liquid and TinyFish search still work.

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
- `BIGGERFISH_SEARCH_PROFILE` (default `balanced`) selects the server-wide preset for omitted `profile` values.
- `BIGGERFISH_MUSE=off` disables Muse while preserving Liquid. `BIGGERFISH_MUSE_TIMEOUT_MS` optionally caps all Muse deadlines (250–7000).
- `BIGGERFISH_FOLLOWUP=opt-in` (default) honors `followup=true`. Use `off` to disable expansion or `on` to opt eligible searches in by default. Clients can still request `followup=false` with `on`.

Systemd user unit: `deploy/biggerfish.service`. Install with:

```sh
cp deploy/biggerfish.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now biggerfish.service
curl -s http://127.0.0.1:4137/health
```

## Endpoints

### `GET /health`

Returns the API version, Liquid configuration, Muse model, harness, default profile, and key readiness. `muse.configured` describes configuration, not an upstream availability probe. Returns 503 when the TinyFish key is missing. No credential values or paths are exposed.

### `GET /v1/search` or `POST /v1/search`

Takes TinySearch parameters plus ranking settings. GET uses query parameters; POST takes a JSON object of the same names.

Supported fields: `query` (required, ≤2000 chars), `purpose` (≤2000), `location`, `language`, `include_domains`, `exclude_domains`, `domain_type` (`web`|`news`|`research_paper`), `after_date`, `before_date`, `recency_minutes`, `pub_year_min`, `pub_year_max`, `page` (0–10), `include_thumbnail`, `fetch` (JSON-encoded object, ≤256 chars), `rerank`.

| `profile` | Muse reasoning | Context limit | Muse deadline | When to use |
| --- | --- | ---: | ---: | --- |
| `fast` | Off | — | — | Known pages and quick follow-up queries |
| `balanced` (default) | `minimal` | 3,600 chars | 2.3 s | Everyday search |
| `thorough` | `low` | 6,400 chars | 3.6 s | Similar pages, specific versions and author intent |
| `deep` | `medium` | 11,000 chars | 7 s | Difficult comparisons where waiting is acceptable |

`reasoning=minimal|low|medium` and `context_chars=1500..14000` override a Muse preset. The context limit counts serialized query, purpose, and candidate snippets, excluding the fixed system prompt. It is not a token count. Overrides do not raise the preset's deadline. `rerank=false` bypasses both models.

Optional outputs and search refinement:

| Parameter | What it adds | Extra work |
| --- | --- | --- |
| `evidence=true` | Up to two exact quotes selected from returned snippets, with URLs and positions. An empty array means none passed validation. | Same Muse call; no extra search or fetch. |
| `answer=true` | A brief with one or two cited sentences, or an explicit `insufficient_evidence` / `unavailable` status. | Same Muse call, with a larger output budget; no extra search or fetch. |
| `verify_answer=true` | With `answer=true`, D1.3 checks whether each quote supports the generated sentence. A failed check withholds the brief, leaving the results. | At most one extra D1.3 call, with a 1.2-second ceiling. Only runs when there is a draft with matching quotes. |
| `followup=true` | On page 0 without embedded `fetch`, Muse can propose one focused query. D1.3 can skip it when evidence is already strong and screens new sources before insertion. | At most one additional TinyFish query and one D1.3 comparison, within 2.8 seconds. Filters carry over. |

These options use a Muse-enabled profile. The brief is labeled `initial_search_snippets` even if a follow-up adds links; it does not use the new snippets. A ready brief distinguishes `verification: "quote_match"` from `"liquid_support"`. The latter is an additional model judgment, not an independent fact check or a full-page read. The response includes `answer_check` timing and usage when a check runs. Use an explicit fetch if the result matters.

For a known paper, use its title as `query` and put the question you want answered in `purpose`. A single matching source can support a brief without needing a ranking decision.

Example:

```sh
curl -sG http://127.0.0.1:4137/v1/search \
  --data-urlencode 'query=best open source search engine' \
  --data-urlencode 'purpose=Find a production-ready self-hosted search engine to embed in a small app'
```

Search research papers published in 2026 with a brief:

```sh
curl -sG http://127.0.0.1:4137/v1/search \
  --data-urlencode 'query=citation faithfulness in generated web search answers' \
  --data-urlencode 'domain_type=research_paper' \
  --data-urlencode 'pub_year_min=2026' --data-urlencode 'pub_year_max=2026' \
  --data-urlencode 'profile=thorough' --data-urlencode 'answer=true'
```

Year ranges use TinyFish's indexed publication year. A bounded paper search omits results with no numeric year or a year outside the range. It cannot verify when a paper first appeared as a preprint. `original_position` on these requests starts at 1 within the eligible results.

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
    "model": "liquid/d1.3-20261210",
    "rubric": "biggerfish-rerank-v2",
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

`position` is the final order; `original_position` is TinyFish's native order (1-based within the page). `ranking.scores` keeps the Liquid-only order for comparison. `ranking.muse` reports the stage outcome and effective settings; `applied` means Muse actually changed the order. The optional `usage.estimated_cost_usd` uses reported token counts and OpenRouter catalog prices, not actual billed cost. Aborted/provider-failed attempts may still bill tokens even if usage wasn't returned.

A source added by the optional second search has `followup_position` instead of `original_position`. `ranking.followup` gives the decision, elapsed time, and number of added sources; `total_results` still describes the first upstream search. Follow-up errors, capacity limits and timeouts keep the original ranked page.

Errors use `{ "error": { "code", "message", "details"? } }`. TinyFish rate limits return 429 with `Retry-After` when supplied. Request validation failures return 400. Missing server-side keys return 503. Upstream TinyFish auth/billing failures return safe 502 messages without echoing credentials.

### `POST /v1/fetch`

Wraps TinyFetch with validated fields: `urls` (1–10 http/https URLs), `purpose`, `format` (`markdown`|`html`|`json`), `links`, `image_links`, `iframe_links`, `page_metadata`, `ttl`, `per_url_timeout_ms`, `if_none_match`, `if_modified_since` (validators require a single URL), `include_etag_and_last_modified`, `include_selectors`, `exclude_selectors`, `highlights` (`query`, `max_passages`, `max_total_characters`). Returns TinyFish's `{ results, errors }`.

## Ranking contract

See `../../docs/DECISIONS.md`. Muse reads titles, URL host/path, dates, and snippets. The harness makes one in-memory model request with no history or tools. It normally returns candidate IDs only. Original titles, snippets, and links remain untouched. To read stronger evidence, call `/v1/fetch` explicitly with `highlights` and a focused question.
