# BiggerFish live demo: TinyFish before vs after

> Historical baseline from the pre-Rust TS service (Liquid D1.2, no page enrichment). Current Rust architecture and paired answer results are in [SEARCH-RD.md](SEARCH-RD.md).

Generated against http://127.0.0.1:4137 on 2026-12-20T00:03:39.007Z. Each section uses one live TinyFish result page; **before** is the same page sorted by TinyFish's native `original_position`, **after** is BiggerFish's returned order. Ranking uses `liquid/d1.2-20261116`; no LLM is involved.

## Query: `opencode v2 plugin tools codemode`

Intent: Find the official OpenCode V2 documentation for registering custom tools in Code Mode

| Rank | Before: native TinyFish | After: BiggerFish |
| ---: | --- | --- |
| 1 | [www.opencode.asia] OpenCode v2.4.0–v2.4.2: a signed-in desktop browser, automations, and video ge | [opencode.ai] Server |
| 2 | [opencode.ai] Create, install and share Desktop plugins (experimental) | [opencode.ai] Tools |
| 3 | [opencode.ai] Server | [kimaki.dev] OpenCode V2 migration guide: config, plugins and SDK - Kimaki |
| 4 | [kimaki.dev] OpenCode V2 migration guide: config, plugins and SDK - Kimaki | [github.com] V2: revisit tool plugin APIs and execute integration architecture ... |
| 5 | [opencode.ai] Tools | [opencode.ai] Create, install and share Desktop plugins (experimental) |
| 6 | [github.com] V2: revisit tool plugin APIs and execute integration architecture ... | [gist.github.com] Executor app tools in OpenCode native Code Mode: working V2 bridge and setup |
| 7 | [gist.github.com] Executor app tools in OpenCode native Code Mode: working V2 bridge and setup | [www.opencode.asia] OpenCode v2.4.0–v2.4.2: a signed-in desktop browser, automations, and video ge |
| 8 | [fossies.org] opencode: V2 Tools - doxygen documentation | [fossies.org] opencode: V2 Tools - doxygen documentation |
| 9 | [github.com] codemode: execute and plugin tool calls have no timeout, so one slow call bloc | [github.com] Custom plugin tools intermittently 'not available' on first direct call of a f |
| 10 | [github.com] Custom plugin tools intermittently 'not available' on first direct call of a f | [github.com] codemode: execute and plugin tool calls have no timeout, so one slow call bloc |

Receipt: applied=true, reason=reranked, model=liquid/d1.2-20261116, rubric=biggerfish-rerank-v1, latency=543ms, cost=0.00009452.

## Query: `best open source search engine`

Intent: Find a production-ready self-hosted search engine to embed in a small app

| Rank | Before: native TinyFish | After: BiggerFish |
| ---: | --- | --- |
| 1 | [typesense.org] Typesense \| Open Source Alternative to Algolia + Pinecone | [typesense.org] Typesense \| Open Source Alternative to Algolia + Pinecone |
| 2 | [appsgit.com] Best open source search engines | [opensearch.org] OpenSearch: Home |
| 3 | [www.elastic.co] Elasticsearch: The Official Distributed Search & Analytics Engine | [www.elastic.co] Elasticsearch: The Official Distributed Search & Analytics Engine |
| 4 | [shortlisted.tools] Best Open Source Search Engines (2026) | [shortlisted.tools] Best Open Source Search Engines (2026) |
| 5 | [opensearch.org] OpenSearch: Home | [opensourcealternative.dev] Best Open Source Site Search Engines (2026) |
| 6 | [sourceforge.net] Best Open Source Search Engines 2026 | [finds.dev] The Best Open Source Search Engines in 2026 |
| 7 | [pickopensource.com] 6 best open-source Algolia alternatives | [appsgit.com] Best open source search engines |
| 8 | [magendoo.ro] Top 20 Open-Source Search Engines and Product Discovery Tools for E-Commerce | [sourceforge.net] Best Open Source Search Engines 2026 |
| 9 | [opensourcealternative.dev] Best Open Source Site Search Engines (2026) | [pickopensource.com] 6 best open-source Algolia alternatives |
| 10 | [finds.dev] The Best Open Source Search Engines in 2026 | [magendoo.ro] Top 20 Open-Source Search Engines and Product Discovery Tools for E-Commerce |

Receipt: applied=true, reason=reranked, model=liquid/d1.2-20261116, rubric=biggerfish-rerank-v1, latency=280ms, cost=0.00009278.

## Query: `liquid d1.2 decision model`

Intent: Find official documentation and model details for Liquid D1.2

| Rank | Before: native TinyFish | After: BiggerFish |
| ---: | --- | --- |
| 1 | [docs.liquid.ai] d1.2 | [docs.liquid.ai] d1.2 |
| 2 | [liquid.ai] d1.2: State-of-the-Art Omnimodal Decision Models | [docs.liquid.ai] Decision Models |
| 3 | [pydantic.dev] d1.2 by Liquid AI | [liquid.ai] d1.2: State-of-the-Art Omnimodal Decision Models |
| 4 | [docs.liquid.ai] Decision Models | [pydantic.dev] d1.2 by Liquid AI |
| 5 | [anyrouter.dev] Liquid d1.2 | [cellcog.ai] Liquid AI d1.2: Price, Benchmarks, vs Jev |
| 6 | [modelbrief.app] Liquid d1.2 Deployment: Decisions API Guide | [anyrouter.dev] Liquid d1.2 |
| 7 | [openrouter.ai] d1.2 - API Pricing & Benchmarks | [modelbrief.app] Liquid d1.2 Deployment: Decisions API Guide |
| 8 | [theresanaiforthat.com] d1.2 \| AI Model | [openrouter.ai] d1.2 - API Pricing & Benchmarks |
| 9 | [x.com] Liquid AI just released d1.2 and d1.2-ultra, decision models that now read tex | [theresanaiforthat.com] d1.2 \| AI Model |
| 10 | [cellcog.ai] Liquid AI d1.2: Price, Benchmarks, vs Jev | [x.com] Liquid AI just released d1.2 and d1.2-ultra, decision models that now read tex |

Receipt: applied=true, reason=reranked, model=liquid/d1.2-20261116, rubric=biggerfish-rerank-v1, latency=580ms, cost=0.0000969.

## Query: `systemd user service environment variables`

Intent: Find official systemd documentation for setting environment variables in a user service

| Rank | Before: native TinyFish | After: BiggerFish |
| ---: | --- | --- |
| 1 | [github.com] Specifiers in user units don't use environment.d values | [www.freedesktop.org] environment.d |
| 2 | [man7.org] systemd(1) - Linux manual page | [www.freedesktop.org] environment.d |
| 3 | [www.freedesktop.org] environment.d | [man7.org] systemd(1) - Linux manual page |
| 4 | [www.freedesktop.org] environment.d | [wiki.archlinux.org] systemd/User - ArchWiki |
| 5 | [unix.stackexchange.com] In a user service, it possible to inherit environment variables from the user  | [unix.stackexchange.com] Starting A DBus Session Application from systemd User Mode |
| 6 | [unix.stackexchange.com] Starting A DBus Session Application from systemd User Mode | [unix.stackexchange.com] In a user service, it possible to inherit environment variables from the user  |
| 7 | [unix.stackexchange.com] Why is `systemctl show-environment --user` different from the environment avai | [documentation.suse.com] Working with systemd Timers \| SUSE Linux Enterprise Server 15 SP7 |
| 8 | [wiki.archlinux.org] systemd/User - ArchWiki | [github.com] Specifiers in user units don't use environment.d values |
| 9 | [askubuntu.com] Running Systemd Service as User Rather Than Root | [unix.stackexchange.com] Why is `systemctl show-environment --user` different from the environment avai |
| 10 | [documentation.suse.com] Working with systemd Timers \| SUSE Linux Enterprise Server 15 SP7 | [askubuntu.com] Running Systemd Service as User Rather Than Root |

Receipt: applied=true, reason=reranked, model=liquid/d1.2-20261116, rubric=biggerfish-rerank-v1, latency=345ms, cost=0.00009568.

## Query: `postgres 18 uuidv7 built-in functions`

Intent: Find official PostgreSQL documentation for generating UUIDv7 values

| Rank | Before: native TinyFish | After: BiggerFish |
| ---: | --- | --- |
| 1 | [postgresql.org] E.7. Release 18 | [postgresql.org] 9.14. UUID Functions |
| 2 | [uuiddev.com] PostgreSQL 18 Ships Native UUID v7 | [postgresql.org] E.7. Release 18 |
| 3 | [postgresql.org] 9.14. UUID Functions | [www.thenile.dev] UUIDv7 Comes to PostgreSQL 18 |
| 4 | [github.com] GitHub - dverite/postgres-uuidv7-sql: Pure SQL functions to use UUIDs v7 in Po | [neon.com] The pg_uuidv7 extension |
| 5 | [www.thenile.dev] UUIDv7 Comes to PostgreSQL 18 | [github.com] GitHub - dverite/postgres-uuidv7-sql: Pure SQL functions to use UUIDs v7 in Po |
| 6 | [uuiddev.com] PGDay UK 2026 — UUID v7 in PostgreSQL 18 | [www.devya.dev] UUIDv7 Primary Keys in PostgreSQL 18 |
| 7 | [pgxn.org] pg_uuidv7: Create UUIDv7 values in Postgres / PostgreSQL Extension Network | [uuiddev.com] PostgreSQL 18 Ships Native UUID v7 |
| 8 | [github.com] upgrading-to-postgres-18.md | [uuiddev.com] PGDay UK 2026 — UUID v7 in PostgreSQL 18 |
| 9 | [www.devya.dev] UUIDv7 Primary Keys in PostgreSQL 18 | [pgxn.org] pg_uuidv7: Create UUIDv7 values in Postgres / PostgreSQL Extension Network |
| 10 | [neon.com] The pg_uuidv7 extension | [github.com] upgrading-to-postgres-18.md |

Receipt: applied=true, reason=reranked, model=liquid/d1.2-20261116, rubric=biggerfish-rerank-v1, latency=267ms, cost=0.00009684.
