# BiggerFish search evaluation

> Historical baseline from the pre-Rust TS service (December 19, 2026). Current Rust architecture and paired answer results are in [SEARCH-RD.md](SEARCH-RD.md).

Measured December 19, 2026 (local time) against the BiggerFish Linux service. The final model pair was `liquid/d1.3-20261210` and `meta/muse-ember-1.1`.

Read the [PDF report](SEARCH-REPORT.pdf) for presets, worked examples, cost, and the Artificial Analysis Search Index. The [HTML source](SEARCH-REPORT.html) can be printed at US Letter size. The [follow-up R&D report](SEARCH-RD.md) covers Exa, Firecrawl, OpenAI native, and the downstream answer comparison.

## Balanced: paired retrieval evaluation

The 24 [predeclared queries](../scripts/eval-search-cases.ts) cover 16 exact lookups and 8 answer-intent searches. One request produced each candidate pool; `original_position` recovers TinyFish order, `ranking.scores` recovers Liquid order, and the response gives the final order. One target per query; paths match after normalizing the host and trailing slash and dropping parameters and fragments. Hits count where the target appears; MRR@10 assigns `1 / rank` for the first match in the top 10 and zero for a miss. Alternative credible URLs may count as misses.

| Ranking | Hit@1 | Hit@3 | MRR@10 |
| --- | ---: | ---: | ---: |
| TinyFish | 9/24 | 13/24 | 0.467 |
| Liquid | 12/24 | 14/24 | 0.550 |
| BiggerFish Balanced | 14/24 | 15/24 | 0.597 |

Pool coverage was 15/24. Muse changed order 17 times, agreed with Liquid five times, and timed out twice. All fallbacks are included. End-to-end p50/p95: 2.85/4.32 s. Muse stage p50/p95: 1.19/2.24 s. Muse averaged $0.000116 for the 22 searches with usage; two attempts had unknown cost. Liquid averaged $0.0000956.

| Query | Predeclared target | TinyFish | Liquid | Final | Muse receipt |
| --- | --- | ---: | ---: | ---: | --- |
| URLSearchParams.get() MDN documentation | [MDN URLSearchParams.get reference](https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams/get) | 9 | 1 | 1 | refined |
| Python dataclasses field default_factory documentation | [Python dataclasses documentation](https://docs.python.org/3/library/dataclasses.html) | 2 | 1 | 1 | refined |
| git gitignore pattern format documentation | [Git gitignore documentation](https://git-scm.com/docs/gitignore) | 1 | 1 | 1 | refined |
| RFC 9110 Retry-After header field | [RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html#field.retry-after) | — | — | — | refined |
| PostgreSQL ALTER TABLE ADD COLUMN IF NOT EXISTS documentation | [PostgreSQL ALTER TABLE reference](https://www.postgresql.org/docs/current/sql-altertable.html) | 1 | 1 | 1 | agreement |
| Kubernetes livenessProbe httpGet documentation | [Kubernetes liveness/readiness/startup probes guide](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/) | — | — | — | refined |
| Rust std::sync::Arc documentation | [Rust std::sync::Arc reference](https://doc.rust-lang.org/std/sync/struct.Arc.html) | 1 | 1 | 1 | agreement |
| Go net/http Server.Shutdown documentation | [Go net/http package reference](https://pkg.go.dev/net/http#Server.Shutdown) | 2 | 1 | 1 | refined |
| Bash set builtin pipefail option manual | [GNU Bash The Set Builtin manual](https://www.gnu.org/software/bash/manual/html_node/The-Set-Builtin.html) | 2 | 1 | 1 | agreement |
| curl --resolve option documentation | [curl command-line manual](https://curl.se/docs/manpage.html#--resolve) | 2 | 5 | 3 | refined |
| nginx client_max_body_size directive documentation | [nginx ngx_http_core_module reference](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size) | — | — | — | agreement |
| SQLite json_each function documentation | [SQLite JSON functions documentation](https://www.sqlite.org/json1.html) | 10 | 1 | 1 | refined |
| Terraform S3 backend DynamoDB state locking documentation | [Terraform S3 backend documentation](https://developer.hashicorp.com/terraform/language/backend/s3) | 1 | 1 | 1 | refined |
| TypeScript 4.9 satisfies operator release notes | [TypeScript 4.9 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html) | 1 | 1 | 1 | refined |
| requests Session.request source code | [psf/requests sessions.py source](https://github.com/psf/requests/blob/main/src/requests/sessions.py) | — | — | — | timeout |
| how to make git forget a tracked .env file now in gitignore | [Stack Overflow canonical question 1274057](https://stackoverflow.com/questions/1274057/how-do-i-make-git-forget-about-a-file-that-was-tracked-but-is-now-in-my-gitignore) | — | — | — | timeout |
| linux find exclude directory prune | [GNU findutils manual](https://www.gnu.org/software/findutils/manual/) | — | — | — | refined |
| openssl check certificate expiration date command | [OpenSSL x509 documentation (3.0)](https://docs.openssl.org/3.0/man1/openssl-x509/) | 1 | 1 | 1 | agreement |
| Docker build cache invalidation COPY package.json npm install | [Docker build cache invalidation documentation](https://docs.docker.com/build/cache/invalidation/) | 1 | 2 | 1 | refined |
| GitHub Actions workflow_dispatch inputs required default | [GitHub Actions events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) | — | — | — | refined |
| FastAPI dependency yield cleanup after response | [FastAPI dependencies with yield tutorial](https://fastapi.tiangolo.com/tutorial/dependencies/dependencies-with-yield/) | 1 | 2 | 1 | refined |
| SQLAlchemy ORM delete-orphan cascade relationship | [SQLAlchemy 2.0 ORM cascades documentation](https://docs.sqlalchemy.org/en/20/orm/cascades.html) | — | — | — | refined |
| React useEffect cleanup function documentation | [React useEffect reference](https://react.dev/reference/react/useEffect) | 1 | 1 | 1 | refined |
| OAuth 2.0 PKCE code_challenge_method S256 RFC | [RFC 7636 Proof Key for Code Exchange](https://www.rfc-editor.org/rfc/rfc7636.html#section-4.2) | — | — | — | refined |

Re-run (current results can differ as the web changes):

```sh
bun scripts/eval-search.ts --profile balanced --concurrency 2 --json /tmp/biggerfish-eval.json
bun scripts/eval-search.ts --profile deep --limit 6
```

## Interpretation

The AA Search Index measures downstream answer quality across DeepSearchQA F1, BrowseComp accuracy, and AA-Omniscience accuracy with a fixed reader. The retrieval metrics above cannot be converted to AA points. See the [paired answer study](SEARCH-RD.md) for a conditional comparison anchored to AA's measured TinyFish Web score of 71.17. Sources: [AA methodology](https://artificialanalysis.ai/methodology/search-api) and [leaderboard](https://artificialanalysis.ai/agents/search-api).
