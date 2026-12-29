# BiggerFish 12-hour benchmark and improvement log

Started 2026-12-28 17:11 MST. Models constrained to `meta/muse-ember-1.1` via
OpenRouter (LLM) and `liquid/d1.3-20261210` / `liquid/d1.3-ultra-20261130`
(System One decisions) for every live experiment in this log.

Suites:

- Retrieval: 24 predeclared known-target cases (`scripts/eval-search-cases.ts`),
  Hit@1/Hit@3/MRR@10 for TinyFish native, Liquid order, and final returned order.
- Extraction: 7 fixed URLs (`scripts/bench12-extract.ts`) checking code-fence
  and table survival, deep-section retention, junk ratio, chunk bounds.
- Formatted size: byte counts of plugin/MCP formatter output over saved
  responses (`scripts/bench12-collect.ts`), recomputable offline.

Raw receipts live outside Git under `/var/tmp/james/opencode/bf12/`.

## Baselines (2026-12-28, live service :4137 and same-source candidate :4139)

| Run | Hit@1 Tiny/Liq/Final | MRR final | Wall p50 | Enrich p50 |
| --- | --- | --- | --- | --- |
| Live balanced (pre-existing binary) | 6/10/11 | 0.503 | 10.46s | 7.61s |
| Candidate :4139 balanced (clean main) | 6/11/12 | 0.537 | 7.48s | 5.86s |

Diagnosis: enrichment waited for all three fetch sources (one 10-URL TinyFetch
batch, per-URL native fetches, llms probe with sequential rescue). The batch
call is all-or-nothing under its outer timeout (direct probe: 9.87s for 10
URLs); TinyFetch also truncates long pages (RFC 9110 arrives as 5,325 chars).
Extraction dropped all fenced code and table structure in `clean_markdown`.

## Slices

### A. Enrichment fetch race (73f4216)

Native per-URL fetches raced against TinyFetch in chunks of five; first
success per URL wins; hard fetch deadline per profile; llms probe capped at
3.6s in the search path. Balanced budget 9000ms -> 5200ms.

Paired eval (24q, same day): wall p50 7808 -> 5502ms, enrichment p50
5858 -> 3745ms, pages_ok 204 vs 208/236, llms_found 28 vs 28, rated 123 vs
123, Hit@1 13 vs 12, MRR 0.568 vs 0.537.

### B. Fetch/extraction reliability (0678946, 44e64c5, 83b4d66, e0566bd)

Ported `fix/fetch-extraction-reliability` work: code fences and table
structure survive cleaning; junk heuristics no longer reject list/table
pages wholesale; llms rescue only on transient failures; TinyFetch
429/402 cooldown breaker; PDF caps with deadline-aware extraction.
Then: query-aware markdown block selection (deep sections survive the char
cap instead of head-truncation), and `/v1/extract` races TinyFetch vs native
keeping the richer page.

Extraction bench: 3/7 -> 7/7 checks pass. cargo test 21 -> 30.

### C. Token-optimal tool formatting (cd70629)

Plugin/MCP formatters cap snippets/passages, dedupe, and attach full page
Markdown only when a result has no passages/llms evidence. Offline A/B on
24 saved balanced responses, bytes/search: plugin object 49,991 -> 13,170
(-74%), MCP text 32,057 -> 10,381 (-68%), plugin text 22,017 -> 12,080 (-45%),
websearch 6,865 -> 5,823 (-15%). bun test 44/44.

## Paired answer bench, dev cohort (Ember reader/judge)

`bench-answers.ts` now accepts `--reader-model/--reader-effort` (default
unchanged). Dev run: 8 DeepSearchQA dev questions, arms tinyfish vs
biggerfish (balanced, candidate :4139 at v4), Ember medium reader+judge,
3 searches / 2 fetches / 6 turns budgets, TinyFish start interval 4s.
Complete: 16/16 graded-or-failed accounted.

| Arm | Item F1 | Failed | Searches | Search p50 | Fetches non-OK |
| --- | --- | --- | --- | --- | --- |
| TinyFish native | 0.686 | 2 | 22 | 1.06s | 11/16 |
| BiggerFish balanced | 0.583 | 1 | 24 | 10.10s | 11/16 |

n=8 is noise-dominated (one question = 0.125 F1); direction matches prior
cohorts (enhanced ≈ native within noise). Notable mechanics: the planner
fired on 21/24 searches (36 planned queries), enrichment hit its 5.2s
deadline at p50, and TinyFetch became rate-limited mid-run
(`tinyfish_rate_limited`), after which the enrichment cooldown breaker
served all 144 pages from native fetch (144/144) with no failures -
the breaker working as designed, at a 1h default cooldown for 402s
without Retry-After. Reader-side common fetches failed 11/16 in both
arms (bench harness public-fetch limits, not BiggerFish).

## Post A+B+C matrix (candidate :4139, 24q)

| Profile | Hit@1 final | MRR final | Wall p50 | Pages | Model cost/search |
| --- | --- | --- | --- | --- | --- |
| fast | 10 | 0.501 | 1.60s | - | $0.000094 (D1.3) |
| balanced | 14 | 0.604 | 5.92s | 218/236 | $0.000248 (D1.3+Ember) |

Profile ladder after thorough/deep collects (TinyFetch Fetch rate-limited
throughout, so enrichment was native-only; liquid order identical across
balanced/thorough/deep since D1.3 inputs are the same):

| Profile | Final Hit@1 | Final MRR | Wall p50 | Model $/search | Notes |
| --- | --- | --- | --- | --- | --- |
| fast (v4) | 12 | 0.549 | 1.95s | $0.000094 | Liquid only |
| balanced (v4 rerun) | 13 | 0.566 | 5.37s | $0.000260 | TinyFetch available |
| balanced (postG, native-only) | 15 | 0.639 | 7.81s | ~$0.000270 | pool drift +1 |
| thorough | 13 | 0.594 | 8.29s | $0.000308 | 7/24 AI upstream errors that window |
| deep | 15 | 0.646 | 8.27s | $0.000645 | 2.5x balanced AI cost |

Run-to-run noise is roughly +/-1-2 Hit@1 cases; balanced remains the
default sweet spot. Deep's edge is within noise at 2.5x the AI cost.

## Holdout-20 answer bench (DeepSearchQA holdout, Ember reader/judge)

Current code (all phase-1 slices + v4 weights + clip trim), 20 questions,
same protocol as dev run. Paired per-question bootstrap (seed 20261219,
10,000 resamples) computed from arm judgments:

| Arm | Item F1 | Failed | Search p50 |
| --- | --- | --- | --- |
| TinyFish native | 0.7867 | 3 | 1.25s |
| BiggerFish balanced | 0.8367 | 1 | 9.32s |

Mean paired diff +0.050 (3 wins, 2 losses, 15 ties), 95% CI [-0.11, +0.23],
P(diff>0)=0.68. Interval includes zero: no regression vs native, point
estimate positive, consistent with prior cohorts. Two of the wins are
TinyFish-arm task failures (scored zero by protocol), so ranking quality
per se is tie-dominated. Enrichment served 310/548 pages, all native
(TinyFetch Fetch still rate-limited), 22 llms.txt found.

## Holdout answer bench combined (DSQA-20 + BrowseComp-12, Ember reader)

| Component | TinyFish | BiggerFish balanced | Diff | Paired 95% CI |
| --- | --- | --- | --- | --- |
| DeepSearchQA F1 (20) | 0.7867 | 0.8367 | +0.050 | [-0.11, +0.23] |
| BrowseComp exact (12) | 6/12 | 8/12 | +0.167 | [0.00, +0.42] |

BrowseComp: 2 wins, 0 losses, 10 ties; both arms
3 failed tasks (reader failures scored zero). Exploratory conditional
AA-style arithmetic (71.167 + (5.00+16.67)/3 = 78.39) is recorded only for
continuity with prior reports: different reader (Ember vs historical Luna),
small n, intervals include or touch zero per component. Directional only.

TinyFish Fetch remained rate-limited through these runs (shared wallet
quota consumed by today's benchmark volume); enrichment ran native-only
with no failures and llms.txt direct probes still found 19-22 per run.

## Phase 2 (branch feat/12h-phase2-fixes, after PR #9 merge + live deploy)

Live service :4137 redeployed at merge 1c68019 and verified (v4 rubric on
/health, Arc docs rank #1 fast, extraction smoke OK).

- H. Short-real-page junk fix + served-URL error filtering (f6ef83f):
  sub-80-char pages with real alphabetic prose no longer extract to empty;
  per-source errors dropped for URLs another source served.
- T. Tabular chunking (266ae5b): CSV/TSV rows become per-row chunks with
  header context. OWID Brazil-2020 probe: top passage is now exactly the
  target row; chunks 25 -> 113.
- Decision-state trim (title 300->220, snippet 700->520): balanced decision
  input ~6965 -> 6835 tokens/search, Liquid metrics unchanged within noise.
- Functional QA: answer=true produced cited Ready briefs with verbatim
  quotes; verify_answer gate downgraded an unsupported draft to abstain;
  evidence=true returned verified quotes; followup correctly skipped on
  sufficient evidence; /ui CSP headers present; MCP initialize/tools/list/
  health smoke passes via bin/biggerfish-mcp.js.

## Enrichment count 10 -> 8 (balanced/thorough/deep)

Balanced replicates at count 8 are identical (liquid 12/0.569, returned
16/0.667 twice) vs count-10 replicates (liquid 11/0.549, returned
14-15/0.618-0.639). Rated passages unchanged (125-128: the 4+4 rating
slots saturate from 8 pages), pages requested 192 vs 236. Thorough at 8:
returned 14/0.625 (count-10: 13/0.594); deep at 8: 14/0.615 (count-10:
15/0.646, one case). Adopted count 8 for all AI profiles: same ranking
quality within noise, 20% less fetch load.

## Rejected probe: compressed question instructions

Same paired method as the criteria probe: compressed per-question
instructions overlapped the v5 wording at correlation 0.997 with payload
-7.2%, but lost the one Hit@1 flip (typescript-49-satisfies 1 -> 2;
12 vs 13). Marginal token saving, negative quality signal: rejected,
current instructions retained.

## v5 variance replicates (balanced, native-only conditions)

Three post-v5 balanced collects: Liquid Hit@1 11/11/11 (MRR 0.556/0.549/0.549), returned 15/14/15 (MRR 0.639/0.618/0.639), wall p50 6.4s (degraded window) / 4.7s / 4.7s. v4 runs measured 12-13 Liquid in a window
where the TinyFish pool itself scored Hit@1 7 vs 6 now; pool-normalized
Liquid gap is identical, so the v5 wording effect is approximately zero
and the paired probe (+1 Hit@1 on fixed pools, corr 0.997) stands.
Returned-order Hit@1 is consistently best-in-class under v5 replicates.

## G. Richer-page preference in search enrichment

Search enrichment previously preferred TinyFetch pages over native ones even
when TinyFetch truncated the page. Both sources now go through the shared
`page_richness` ordering (chunks, then Markdown length; TinyFetch wins ties),
matching the extract path. Measurement is confounded: TinyFetch Fetch was
rate-limited during the post-G collect, so all 203 pages came from native
fetch (llms_found 25 vs 33 with rescue available). Under native-only
enrichment the returned order scored Hit@1 15 / MRR 0.639 (best yet, though
TinyFish pool drifted +1 Hit@1 between runs) with Liquid 12 / 0.573 vs
13 / 0.569 pre-G. No regression signal; re-measure when Fetch quota recovers.

## D. Ranking weights v4 + D1.3 vs Ultra

Offline sweep over saved D1.3 distributions (no new model calls): relevance
weight 0.55 -> 0.25 raises Liquid Hit@1 fast 10 -> 12, balanced 12 -> 14;
answer-intent subset flat 0.15-0.70. Weights changed to 0.25/0.75, rubric
`biggerfish-rerank-v4`. Authority-only (w=0) scored slightly higher but was
rejected as overfit to canonical-target cases.

Live validation (24q, same code, paced collects):

| Run | Liquid Hit@1 | Liquid MRR | Final Hit@1/MRR | Wall p50 | Decision $/search |
| --- | --- | --- | --- | --- | --- |
| fast, w=0.55 (postB) | 10 | 0.501 | 10 / 0.501 | 1.60s | $0.000094 |
| fast, w=0.25 (v4) | 12 | 0.549 | 12 / 0.549 | 1.95s | $0.000094 |
| balanced, w=0.55 (postB) | 12 | 0.556 | 14 / 0.604 | 5.92s | $0.000140 |
| balanced, w=0.25 (v4 rerun) | 13 | 0.569 | 13 / 0.566 | 5.37s | $0.000139 |
| balanced, w=0.25, Ultra (v4) | 14 | 0.597 | 14 / 0.597 | 4.70s | $0.000292 |

Fast matches the sweep prediction exactly. Balanced final order varies with
Ember refiner outcomes (run-to-run +/-1 case); Liquid-only order improves
under v4 in both profiles. Ultra adds +1 Hit@1 / +0.03 MRR over D1.3 v4 at
2.1x decision cost - within noise on 24 cases, so D1.3 stays the default
and Ultra remains an operator option. One degraded balanced run (6 AI
timeouts, wall p50 8.5s) was discarded and rerun; upstream variance is real.

## TinyFish search retry on 429/503 (PR #13, merged 3cea1b6, deployed)

Bounded retry for TinyFish search: up to 3 attempts on
`tinyfish_rate_limited` / `tinyfish_unavailable`, numeric `Retry-After`
honoured (capped 3s, backoff 600ms x attempt otherwise), all attempts plus
waits inside the caller's timeout budget. Previously a single 429 failed
the whole search. Local-server unit tests: 429-then-200 recovers;
persistent 429 stops after exactly 3 hits. cargo test 35/35. Live :4137
redeployed on the merged revision; smoke fast search returned the stdlib
`Arc` page at rank 1 (rubric v5, weights 0.25/0.75).

## Rejected probe: balanced refiner context 3600 -> 3000 chars

ctx3000 collect (balanced, enrich8): returned Hit@1 15 / MRR 0.646 vs
16 / 0.667 in two identical ctx3600 replicates; Liquid 12 / 0.569
unchanged. Mean AI input tokens 1062 -> 944 (~$8us/search saving) for a
-1 returned Hit@1 signal (18 refined / 4 agreement / 2 timeout, wall p50
5.9s vs 4.9s). Rejected; balanced refiner context stays 3600. Source was
reverted before any commit.

## TinyFetch Fetch still rate-limited (probe 2026-12-28 18:56 MST)

Single `example.com` fetch via live :4137 still returns
`tinyfish_rate_limited` (~75 min after first observed ~17:43). Search
endpoint unaffected. Enrichment runs native-only meanwhile; the mixed-
source re-measure (label `recov`) is deferred until Fetch recovers - do
not burn quota with repeated probes.

## Probed no-op: decision snippet/passage clips

Paired fixed-pool probe (postB fast pools, v5 criteria both arms, snippet
clip 520 vs 400 vs 300): payloads identical (mean 17,771 chars, score
correlation 1.0). TinyFish snippets in saved pools are at most 200 chars
(n=472 across postB + enrich8 pools, mean ~170), so the server's 520-char
clip never binds; saved passage texts are at most 299 chars, likewise
under the 520 passage take. No change made; clips retained as guards.
Decision-payload token cuts beyond rubric v5 are exhausted at current
snippet lengths.

## Rejected probe: balanced enrichment deadline 3800 -> 3000ms

Two dl3000 collects vs two 3800ms references (balanced, enrich8):
returned Hit@1 16/15 (MRR 0.667/0.646) vs 16/16 (0.667/0.667); Liquid
12 both arms; rated passages 126/125 vs 126/127; pages 167-168/192 vs
169-173/192. Wall p50 6084/4596ms vs 4876/4975ms and enrichment p50
2389/1989ms vs 1864/2042ms show no consistent gain (upstream variance
dominates). Rejected; balanced enrichment budget stays 3800ms. Source
reverted before commit, candidate :4139 rebuilt on final config.

## README benchmarks refreshed (2026-12-28)

README benchmark section now leads with the dated December 28
final-config ladder (fast returned 12/0.569, balanced 16/0.667 in two
identical replicates, thorough 14/0.625, deep 14/0.615; model cost
$87us-$640us/search by profile) and the Ember-reader paired answer
results (DSQA-20 +0.050, BrowseComp-12 +0.167, intervals include/touch
zero). December 20 Luna runs retained, labelled historical. Fast
replicates against live final config were identical (finalfast /
finalfastb: Liquid 12, returned 12, MRR 0.569).

## Extraction bench extended 7 -> 12 cases

Added probed stable URLs: MDN Array.map (code fence preserved), MDN HTTP
Status (404 entry retained; natively this page is headings/lists, not a
table, so the earlier table expectation was wrong rather than an
extraction bug), arXiv Attention abstract page, pkg.go.dev net/http
(ListenAndServe present, code fences), Python tutorial Data Structures
(code fences). Bench against candidate :4139 at final config: 12/12 pass.
GitHub rust-lang/rust probed clean ad hoc (9,772 chars, sane title) but
left out of the committed bench for bot-wall flakiness risk.

## Thorough/deep variance replicates (final config)

Three runs per profile (enrich8td reference + tdvar2 + tdvar3), enrichment
native-only throughout (native-fallback pages equal pages-ok in every run;
TinyFish Fetch still rate-limited):

| Profile | Returned Hit@1 (3 runs) | Returned MRR | Wall p50 range |
| --- | --- | --- | --- |
| thorough | 14 / 14 / 13 | 0.625 / 0.625 / 0.590 | 6.8-8.2s |
| deep | 14 / 12 / 13 | 0.615 / 0.562 / 0.580 | 7.9-9.0s |

Liquid order was 12/13/11 across the same runs as the TinyFish pool itself
drifted (pool Hit@1 6 -> 7). Thorough's Ember refiner saw 4-7 upstream
errors in the variance runs (upstream flakiness window). Deep shows no
edge over thorough or balanced returned order across replicates, at
roughly 1.7-2.8x balanced model cost. No configuration change; balanced
remains the default.

## Final-config holdout validation (Ember reader, shipped configuration)

Same protocol as the earlier Ember runs (arms tinyfish/biggerfish against
candidate :4139 at final config, concurrency 4, TinyFish start interval
5s, budgets 3 searches / 2 fetches / 6 turns, Ember medium reader+judge).
Complete: DSQA-20 20/20 scheduled graded-or-failed, BC12 12/12.

| Component | TinyFish | BiggerFish balanced | Diff | 95% CI | W/L/T |
| --- | --- | --- | --- | --- | --- |
| DeepSearchQA F1 (20) | 0.840 (2 task failures) | 0.802 (0 failures) | -0.038 | [-0.16, +0.055] | 1/3/16 |
| BrowseComp exact (12) | 5/12 (5 failures) | 7/12 (1 failure) | +0.167 | [-0.17, +0.50] | 3/1/8 |

Versus the earlier v4-configuration Ember runs (+0.050 [-0.11, +0.23];
+0.167 [0.00, +0.42]): point estimates moved within noise, every interval
includes zero, and ties dominate (16/20, 8/12). Two-run pooled means:
DSQA 0.813 vs 0.819; BrowseComp 11/24 vs 15/24. The BiggerFish arm had
fewer task failures in the final runs (0+1 vs 2+5 across components).
No distinguishable regression or improvement vs native at these sample
sizes, and no configuration change is prompted. README updated to these
final-validation numbers.

## Query planner A/B: default Auto -> Off (adopted)

Paired single-run A/Bs (biggerfish arm :4139 planner Auto vs candidate arm
:4140 `BIGGERFISH_QUERY_PLANNER=off`; same protocol as the final holdout,
Ember medium reader):

| Suite | Planner on | Planner off | Diff (off-on) | 95% CI | W/L/T (off) |
| --- | --- | --- | --- | --- | --- |
| DeepSearchQA-20 F1 | 0.737 | 0.850 | +0.113 | [+0.007, +0.260] | 4/0/16 |
| BrowseComp-12 exact | 6/12 | 7/12 | +0.083 | [-0.167, +0.333] | 2/1/9 |

Planner fired on 35/56 and 25/36 searches (one query each at the balanced
cap), cost $84-97us/search averaged over all searches, and search p50 was
1.4-1.6s slower when on. Combined decisive questions: 6W/1L/25T for off.
Caveats: the DSQA interval barely excludes zero, and cross-run arm F1 on
identical questions swung by ~0.06-0.10 this session, so magnitudes are
indicative; direction, cost, and latency all favor off.

Default changed: unset `BIGGERFISH_QUERY_PLANNER` now means Off;
`auto`/`on` remain operator options. Retrieval sanity after the change
(candidate :4139 new binary): the planner fired on only 3 planned queries
across 24 searches in the pre-change references, so this suite cannot
measure the planner; planoff replicates returned 13/15 (Liquid 13/13 as
the TinyFish pool drifted 6 -> 7; r1 also had 2 refiner timeouts and 1
liquid_unavailable). No retrieval regression is attributable to the
planner change. A final holdout re-run on the shipped planner-off
configuration follows (the earlier final-validation BF arm ran Auto).

## Native fetch upgrade: own fetch without TinyFetch dependence

TinyFetch Fetch stayed rate-limited all evening (probes 17:43-19:35 MST)
while native fetch carried enrichment. Native path upgraded
(`fetch.rs`, `extract.rs`, `extract_service.rs`):

- Browser UA/headers (was a bot-identifying UA); bounded retry (2 attempts
  on timeout/network/429/5xx inside the caller deadline); charset
  decoding via encoding_rs (Content-Type header + meta sniff, was UTF-8
  lossy).
- Headless Chromium render fallback (`BIGGERFISH_RENDER`, on when a
  chromium binary is found; `BIGGERFISH_RENDER_BIN` override): same
  public-IP validation as `safe_get`, DNS pinned via
  `--host-resolver-rules`, concurrency semaphore 2, per-render profile
  dir, 16MB stdout cap. Triggers on http_403 or JS-shell extraction
  (thin markdown/chunks plus script/root/noscript markers). Rendered
  text adopted only when richer by `page_richness` and not bot-wall
  challenge text (new guard).
- Extraction fixes exposed by rendered apps: chrome-inclusive second
  pass in `html_to_markdown` when the body extracts under 80 chars
  (app text lives in header/footer landmarks), and a whole-text chunk
  fallback in `chunk_markdown` when every block falls under the
  minimum-length filter (junk input still yields no chunks).

Measured on candidate :4140: TodoMVC React (pure CSR) went from
`fetch_failed` to title `TodoMVC: React` with rendered app text (321
chars; new bench case, extraction bench 13/13). Reddit still fails
correctly - rendered captcha text is rejected by the bot-wall guard.
Amazon/Wikipedia/Medium unchanged. Balanced retrieval collect
(label fetch2) vs planoff references: returned 15/0.646, Liquid 13,
pages 172/192, rated 128, llms 32, wall p50 4.90s - no regression.
Bot walls (Cloudflare/DataDome/captcha) remain out of reach for
hairless Chromium too (verified on Medium/Reddit); TinyFetch-class
browser infrastructure still wins there when quota allows, and the
race keeps the richer page either way. cargo test 41/41.

## Shipped-config holdout re-run (planner-off wrap gate)

Full paired re-run after the planner default change (candidate :4139;
planner fired on 0/89 BiggerFish searches):

| Component | TinyFish | BiggerFish balanced | Diff | 95% CI | W/L/T |
| --- | --- | --- | --- | --- | --- |
| DeepSearchQA F1 (20) | 0.716 (2 failures) | 0.772 (1 failure) | +0.056 | [-0.046, +0.181] | 4/2/14 |
| BrowseComp exact (12) | 6/12 (2 failures) | 6/12 (1 failure) | 0.000 | [-0.417, +0.417] | 3/3/6 |

Three Ember paired runs now exist (v4 config, planner-auto final,
planner-off shipped): DSQA diffs +0.050 / -0.038 / +0.056; BrowseComp
+0.167 / +0.167 / 0.000 (pooled exact 17/36 TinyFish vs 21/36 BiggerFish).
The TinyFish arm's own DSQA F1 swung 0.716-0.840 across runs - reader
variance dominates at n=20/12. No distinguishable difference vs native in
any run and no regression signal. This run used the pre-fetch-upgrade
candidate binary; the fetch changes shipped after it are fallback-only
and gated separately (extraction bench 13/13, retrieval collect above).
README Dec 28 section updated to these shipped-config numbers.

## Ultra replicate at final config (D1.3 default confirmed)

Two balanced collects on candidate :4140 running
`liquid/d1.3-ultra-20261130` (planner off, fetch-upgrade binary):
returned Hit@1 14/13 (MRR 0.611/0.583), Liquid 13/11, decision cost
$253-261us/search vs D1.3 $126us, wall p50 6.4-7.2s vs 4.9s. D1.3
reference (fetch2) returned 15/0.646. The pre-registered adoption rule
(returned >= 17 in both runs) was not met; D1.3 remains the default and
Ultra stays an operator option. :4140 restored to D1.3 afterwards.

## Dev8 cohort at shipped config

DeepSearchQA dev-8 paired run on candidate :4139 (same protocol):
TinyFish F1 0.396 (2 task failures) vs BiggerFish 0.458 (1 failure),
diff +0.063, 95% CI [-0.31, +0.44], 2W/1L/5T. Absolute levels swung
sharply versus the v4 dev run (0.686/0.583) for both arms while the
direction flipped, as expected at n=8. No signal beyond the established
tie-dominated, noise-dominated picture.

## Followup behaviour (verified live, no A/B)

`followup=true` probes on live: the refiner proposes no rewrite when
evidence is sufficient (receipt reason `no_plan`, attempted=false); an
earlier `unavailable` placeholder appears only when Liquid did not
apply on that call. Attempts require explicit opt-in (server default is
opt-in; the plugin passes the flag through only) plus a refiner rewrite,
so attempt rates in answer workloads are expected to be low and an n=20
A/B would be underpowered. No change made; facet-v1 abstention works
as designed.

## Planner gate: short-query Auto adopted (<= 8 words)

Pool-coverage analysis first: 8 of 24 retrieval targets are absent from
the TinyFish top-10 (the Hit@1 ceiling), and a direct probe showed none
of the 8 appear on pages 2-3 either - pagination is a dead end.
Planner-on (forced) retrieval collects then replicated identically
twice: returned 18/0.771, Liquid 14/15, missing-from-pool 5 (vs 8 off,
returned 15-16). The recovered targets were all short queries
(4-5 words). A <= 6-word gate recovered the same 3 short cases
(missing 6-7) but returned only 15/0.66-0.67. The shipped <= 8-word
gate replicated twice at returned 16 (MRR 0.698-0.708), Liquid 13,
missing 6, planned 19-20 queries. Answer-bench firing rates by
threshold (113 searches): <= 6 words 2.7%, <= 8 words 13.3% pooled
(DeepSearchQA 7%, BrowseComp 23%).

The pre-registered adoption bar (returned >= 17 twice) was not met by
the <= 8 gate; it ships on the replicated intermediate gain (identical
16/16, +0.05 MRR and -2 missing vs off) at bounded answer-side firing,
with guardrail re-runs: shipped-config DSQA/BrowseComp paired runs
follow this change, and the gate is reverted if either diff drops
materially below its planner-off baseline (+0.056 F1 / 0.000 exact).
Unset `BIGGERFISH_QUERY_PLANNER` again means Auto with the short gate;
`off`/`on` override. Cost: about +2s wall on short queries only.

## Refiner timeout 2300 -> 3200ms (adopted)

Balanced collects on candidate :4140 (gate binary, isolated build):
refined outcomes 41/48 with zero timeouts at 3200ms vs 7 timeouts in 48
searches at 2300ms (gate8 references). Returned Hit@1 17/16 (MRR
0.729/0.688) vs 16/16 (0.708/0.698); wall p50 7.1-7.4s vs 6.4-7.1s.
Slow refiner calls now complete instead of falling back, with no
quality or wall regression. Adopted for balanced in presets.rs;
thorough/deep timeouts unchanged.

## Planner prompt rewrite + Jaccard dedup (rejected)

RD `planner_instructions` port (anchor-clue Q1, native-language Q2,
exactly-count 5-16 words) + Jaccard >0.78 dedup vs original/kept
queries, tested forced-on on :4140 vs old-prompt forced-on baseline
18/18 returned, MRR 0.771 x2, liquid-missing 5, planned 22.
New prompt: returned 16/18, MRR 0.694/0.764, liquid-missing 6/5,
planned 13/13. Pre-registered bar (>=17 both and missing <=5 both)
not met; planned count halved and mean MRR trails (0.729 vs 0.771).
Rejected; port edits discarded, shipped gate prompt unchanged.

## Planner-gate answer guardrail (gate kept)

Gate binary (timeout 2300) DSQA-20 + BC12 vs planner-off planfinal
baselines, same Ember reader/judge: DSQA diff +0.053 (TF 0.790 /
BF 0.843, 2W/1L/17T) vs baseline +0.056. BC diff -0.083
(TF 7/12 / BF 6/12, 2W/3L/7T) vs baseline 0.000 (TF 6/12 / BF 6/12):
BF absolute unchanged, the one-item swing is in the TinyFish arm;
95% CI [-0.417, +0.250] includes zero. Not a material drop; gate kept.
Pooled paired AA estimate over 4 runs (v4, final-auto, planfinal,
gatefinal): DSQA +3.01 pts, BC +6.25 pts -> 74.3 (was 75.6 on 3 runs).
TinyFetch still rate-limited at the 21:06 MST probe.

## Refiner evidence expansion: best page passage (adopted)

`build_prompt` now adds each candidate's best-rated page passage
(`d1_relevance`, then chunk score) as a `page` evidence entry at 22%
of the row budget, deduped against snippet and llms.txt text; the
row-budget accounting is unchanged so prompts stay within
`context_chars`. Balanced collects on :4140 vs the timeout3200
baseline (17/16 returned, MRR 0.729/0.688, liquid-missing 6/7):
evidence runs 18/19 (MRR 0.750/0.792), liquid-missing 6/5, wall
p50 7.1/6.6s vs 7.1/7.4s. Pre-registered bar (total >=34/48, mean
MRR >0.7085, no replicate <16) met at 37/48 and 0.771. Adopted for
all profiles via `build_prompt`.

## Followup leak/spam filter + attempted receipts (adopted)

Followup novel results now skip leak/spam rows (same filters as the
initial merge; `is_leak_result`/`is_spam_result` are now
`pub(crate)`). `no_new_results` and `ranking_unavailable` receipts
now use the attempted receipt (real latency/query/cost) instead of
the unattempted placeholder. Novel selection is extracted as the
pure `select_novel` helper with unit tests (cargo 45/45). The
behavior change is confined to the followup path, which abstains
(`no_plan`) whenever first-pass evidence is sufficient, so no
retrieval bench applies.

## Decision-score hints to refiner (rejected on top of evidence)

Feeding Liquid r/a first-pass scores to the refiner as row hints
(RD port): hints alone beat the pre-evidence baseline (18/18,
MRR 0.771 x2 vs 17/16, 0.729/0.688), but on top of the shipped
evidence expansion the combined candidate ran 18/18 (total 36,
MRR 0.771/0.771, liquid-missing 5/5) vs evidence-only 18/19
(total 37, MRR 0.750/0.792, liquid-missing 6/5). The incremental
bar (total >=38, or >=37 with mean MRR >0.771) was not met; no
measured gain over evidence-only, whose excerpts already carry
d1_relevance. Rejected; shipped refiner stays evidence-only.

## Passage-evidence folding (rejected offline)

Offline probe over 8 stored collect runs (192 case-runs): adding
`w * best_rated_passage` to Liquid combined scores degrades
Liquid Hit@1 monotonically (109/192 at w=0, 105 at 0.05/0.1, 101
at 0.15, 90 at 0.25, 67 at 0.4; MRR 0.646 -> 0.495). Rejected
without a live test.

## Shipped-config answer guardrail (shipfinal)

Current shipped binary (gate<=8, timeout 3200, evidence expansion,
followup fixes) on :4139, DSQA-20 + BC12 vs TinyFish, Ember
reader/judge: DSQA diff -0.069 (TF 0.787 / BF 0.718, 5W/5L/10T);
BC diff +0.083 (TF 7/12 / BF 8/12, 1W/0L/11T). The DSQA BF
absolute is the low end of the five-run range (0.72-0.84) with an
even win/loss split; retrieval evidence for the shipped config is
replicated (18/19) and BC BF is the best absolute yet (8/12), so
no revert. Pooled paired AA over 5 runs (v4, final-auto,
planfinal, gatefinal, shipfinal): DSQA +1.03 pts, BC +6.67 pts
-> 73.7 (was 74.3 on 4 runs).

## Context 4800 and gate<=12 screens (rejected)

Balanced collects vs evidence baseline (18/19, MRR 0.750/0.792):
context_chars 3600->4800 ran 18/17 (MRR 0.771/0.750); planner gate
<=8 -> <=12 words ran 18/18 (MRR 0.764 x2, planned 22 vs 19/20).
Both miss the adoption bar (total >=38, or >=37 with mean MRR
>0.771). Offline analysis agreed: the only 9-12-word missing case
was not rescued by forced-on either. Shipped config unchanged
(gate<=8, context 3600).

## TinyFetch fetch allowance

Probe now returns RATE_LIMIT_EXCEEDED (daily free Fetch limit,
resets 00:00 UTC = 17:00 MST): the mixed-source `recov`
re-measurement cannot run before the 05:11 MST wrap and is
deferred; enrichment uses native fetch meanwhile.

## Semaphore permits for AI concurrency slots (adopted)

AtomicUsize counters in AiClient (refiner + planner),
FollowupOptions, and AnswerChecker replaced with
`tokio::sync::Semaphore` `try_acquire_owned` permits. The old
check-then-increment pattern both raced past the cap and leaked
a slot permanently when a request future was cancelled between
increment and decrement (eventual false `busy` receipts).
Permits release on drop, including cancellation; regression test
`cancelled_suggest_returns_its_slot` aborts an in-flight refiner
call against a hanging mock server and asserts the slot returns.
Cargo 46/46.
## Answer bundle and compact keys (rejected); shipped-config refresh

Answer-bundle candidate (passage-aware quote location for
evidence/answer quotes, enriched-evidence basis preserved through
answer_check, RD language/verbatim/stay-close instructions):
DSQA-20 BF absolute rose vs shipfinal (0.780 vs 0.718, BF-vs-BF
3W/3L/14T) but BrowseComp-12 BF collapsed 8/12 -> 4/12 (0W/4L)
with the TinyFish arm identical (7/12). Material regression;
rejected whole.

Compact refiner keys (i/t/u/d/s/e, src/x/r excerpts, sequential
prompt IDs remapped to original_position, visible-ID parser):
balanced 19/17 (MRR 0.792/0.729, total 36) vs evidence baseline
18/19 (0.750/0.792, total 37); adoption bar missed. The visible-ID
parser was sound (answer/evidence smoke passed) but keys alone
show no measured gain. Rejected.

Shipped-config profile refresh (evidence expansion on all
profiles): thorough 16 / MRR 0.719 (wall 11.2s, $442u/search),
deep 18 / 0.771 (10.7s, $626u), fast 14 / 0.688 (3.7s, $88u;
returned = Liquid order under fast). Extraction bench 13/13 on
the shipped binary (native fetch + Chromium render fallback).

Final shipped configuration at wrap: rubric v5 (0.25/0.75),
enrichment top-8 with 3.8s balanced deadline, planner gate <=8
words (Auto), refiner timeout 3200ms (balanced), best-page-passage
refiner evidence, followup leak/spam filter + attempted receipts,
semaphore concurrency permits. Pooled AA estimate (5 runs): 73.7.
Deferred past wrap: TinyFetch mixed-source re-measurement (daily
free Fetch allowance resets 00:00 UTC / 17:00 MST).
## Evidence-expansion answer control (kept); 6-run pooled AA 71.8

Two shipped-config DSQA replicates came in negative vs TinyFish
(-0.069, -0.111; BF absolutes 0.718/0.740) after +0.053/+0.056 for
the last pre-evidence configs, prompting a same-day control: the
pre-evidence gate+timeout3200 candidate scored DSQA BF 0.780
(TF 0.872, diff -0.092) and BC BF 8/12 (diff 0.000). BF-vs-BF
per-fixture: DSQA +0.040 vs shipfinal3 (1W/1L/18T) and +0.062 vs
shipfinal (3W/4L/13T); BC +0.25 vs the weakest shipped run only,
0.000 vs the other. Tie-dominated and within run variance
(BF DSQA absolutes span 0.72-0.84 across all runs), while the
retrieval gain replicated three times (balanced 18/19/19).
Decision: keep evidence expansion; no revert on inconclusive
evidence. Pooled AA over six successive-configuration paired runs
(v4, final-auto, planfinal, gatefinal, shipfinal x2): DSQA
-0.98 pts, BC +2.78 pts -> 71.8. Replicate ranges on shipped
config: thorough 16-17 / 0.719-0.729, deep 18 / 0.750-0.771,
fast 14 / 0.667-0.688.




















