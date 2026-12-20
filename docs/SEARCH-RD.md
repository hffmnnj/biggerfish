# BiggerFish search R&D · December 19, 2026

[PDF report with all four presets and examples](SEARCH-REPORT.pdf) · [Machine-readable aggregate results](search-rd-results.json) · [Original ranking-only evaluation](EVALUATION.md)

## What changed

The standalone Bun API runs Muse Ember 1.1 through Vercel's `libfx` and OpenRouter, in parallel with Liquid D1.3. BiggerFish does not start an OpenCode model session. Balanced is still the default. A standard request makes one TinyFish retrieval and returns ranked links and existing snippets.

| If you want… | Use | What can be added |
| --- | --- | --- |
| A known page | `profile=fast` | Liquid rerank, no Muse |
| Better ordering for ordinary questions | `profile=balanced` | Parallel Muse refinements |
| More evidence in the model's input | `profile=thorough` or `deep` | Larger context and reasoning budgets |
| A source-backed summary | `answer=true` | One or two sentences with quotes from the initial snippets; may abstain |
| A second opinion on the summary's citation support | `answer=true&verify_answer=true` | One bounded D1.3 check; withhold a brief if unsupported or unavailable |
| The quotes without a summary | `evidence=true` | Up to two verbatim snippets with URL and position |
| A second shot at weak retrieval | `followup=true` | One focused TinyFish query and one D1.3 comparison, up to 2.8 seconds |

None of these options automatically opens pages. An explicit fetch is appropriate for dates, numbers, quotes, or decisions that should be checked against the full text. Muse's output is untrusted, even with a matching quote. The optional support check tests the sentence against the snippet and does not verify the publisher's claim.

## Source lookup · 24 queries

Same query text, one predeclared target URL per question, up to 10 results. TinyFish ranks are recovered from BiggerFish's native positions so those two rows use identical candidate pools. Exa was called directly with Auto search; Firecrawl was called directly for web results. Firecrawl's initial 14 rate-limited requests were rerun at 7.5-second intervals. All 24 then had results. Latency below is the successful search call, excluding external benchmark queue time.

| Search | Hit@1 | Hit@3 | Hit@10 | MRR@10 | p50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Exa Auto | 14/24 | 16/24 | 16/24 | 0.625 | 0.42 s |
| BiggerFish Balanced | 12/24 | 14/24 | 15/24 | 0.545 | 1.19 s |
| TinyFish native order | 8/24 | 12/24 | 15/24 | 0.432 | Same calls as Balanced |
| Firecrawl web | 7/24 | 8/24 | 9/24 | 0.321 | 3.82 s |

This measures whether one known URL appears. It does not measure whether a writer can answer the question, and can count valid alternative sources as misses.

## Paired answer benchmark

The [fixture protocol](../scripts/fixtures/README.md) preselected 20 public DeepSearchQA questions and 12 public BrowseComp questions. All provider-swap arms get the same Luna medium reader and budgets: up to three searches (including the initial question), up to 10 text results per search, two common fetches, and six reader turns. A separate Luna medium judge compares the final answer with the official expected items. DeepSearchQA gives item-set F1; BrowseComp uses exact answer accuracy with unambiguous equivalents accepted. Failed tasks score zero. If a fetch failed but the reader still answered, the answer is graded.

The common fetch does a direct public IPv4 GET with a pinned address and no redirects, with a 15-second HTTP time limit and a bounded HTML/text body. It is not TinyFetch. Benchmark URLs and recognizable benchmark text are removed from custom-tool results. This cannot prove zero contamination. Candidate searches may run their own second TinyFish retrieval within the same reader tool call.

The OpenRouter OpenAI-native arm requests one generated answer with OpenAI's built-in web search. It is a separate bundle because its internal searches, sources and limits are not observable. The local `openai_websearch` utility uses Codex OAuth, not an API key. No fresh local Codex token was available for this run, so the OpenRouter results do not measure that utility.

The first TinyFish-backed answer run had 36 HTTP 429s across 96 scheduled arm–question pairs. It is excluded from the headline quality estimate. The repeat used identical fixtures and the same hash-verified candidate with one shared four-second queue across the three TinyFish-backed arms. The benchmark honors `Retry-After` for queued calls and does not immediately retry a failed request. Queue wait, provider time and reader time are separate in the receipts.

| Arm | DeepSearchQA item F1 (20) | BrowseComp exact (12) | Exact across both (32) | Search call p50, excluding queue |
| --- | ---: | ---: | ---: | ---: |
| TinyFish Web | 85.35% | 58.33% (7) | 22 | 0.99 s |
| BiggerFish Balanced, live | 83.00% | 50.00% (6) | 21 | 2.46 s |
| BiggerFish Balanced + follow-up, isolated | 87.17% | 50.00% (6) | 20 | 3.69 s |
| Exa Auto | 87.29% | 33.33% (4) | 19 | 0.53 s |
| Firecrawl Web | 61.71% | 25.00% (3) | 12 | 3.14 s |
| OpenAI native via OpenRouter, separate bundle | 91.33% | 75.00% (9) | 25 | 19.89 s per generated answer request |

The paced TinyFish-backed repeat had **zero** HTTP 429s. TinyFish had one reader tool-argument failure; both BiggerFish arms graded all 32 tasks. Firecrawl had one truncated reader answer; the native OpenAI bundle had three responses hit the completion limit. The shared fetch returned readable text on only **28 of 234** attempts across the five provider-swap arms. Host/URL restrictions, redirects, oversized bodies, blocked or non-HTML content, and network failures all contributed. That fetch gap matters especially for BrowseComp.

The follow-up found **32 new sources** across 17 of 44 attempted expansions (86 candidate search calls). Eleven attempts timed out and 16 added nothing after screening. Against current BiggerFish it gained 4.17 DeepSearchQA F1 points, changed BrowseComp by 0 points, and added 1.23 seconds to the median search call. That is not enough evidence to turn it on by default.

We also tested a stricter cutoff for very weak first pages. Based on eight development searches, we predeclared a cutoff of 1.82 for the best Liquid relevance score, then tested what it would have skipped on 16 disjoint queries. It would have prevented just one of eight attempts, and that attempt added three sources. We did not adopt the cutoff.

Observed search costs: Exa reported **$0.007/search** for 81 answer-run searches; Firecrawl reported **144 credits** for 95 searches. OpenAI's native answer requests reported **$2.377** across 32 tasks, excluding judging. TinyFish search billing was not present in our receipts. BiggerFish's observed Muse token usage implies **$0.000137** per measured current Balanced search (76 of 87) and **$0.000165** for candidate searches (72 of 86), excluding TinyFish, Liquid, and the reader.

### BrowseComp budget sensitivity

We repeated the **same 12 questions** on the three TinyFish-backed arms, raising the reader budget from three searches and six turns to five searches and nine turns. The cap of two shared fetches and the four-second TinyFish queue were unchanged. These are repeated questions, not new evidence from an independent set.

| Arm | Three searches / six turns | Five searches / nine turns | Larger-budget wins / losses / ties versus its own first run |
| --- | ---: | ---: | ---: |
| TinyFish Web | 7/12 | 4/12 | 0 / 3 / 9 |
| BiggerFish Balanced | 6/12 | 5/12 | 1 / 2 / 9 |
| BiggerFish + follow-up | 6/12 | 6/12 | 2 / 2 / 8 |

The repeat used **178 vs. 104** search calls, with no search errors or 429s. There was one candidate grading failure (invalid judge JSON), counted as zero. The candidate beat TinyFish on two questions and tied on ten in the repeat, reversing the first-run ordering because TinyFish scored lower, not because the candidate answered more. The candidate's paced median task time rose from **44.9 s to 96.3 s**, including reader, judge, and queue time. This test cannot distinguish the effect of the budget from run-to-run model or web variation. It does not justify raising the default budget or replacing the primary AA-scale estimate.

### How to read the AA-scale estimate

[Artificial Analysis](https://artificialanalysis.ai/methodology/search-api) weights DeepSearchQA F1, BrowseComp accuracy, and private AA-Omniscience accuracy equally. Its [published leaderboard](https://artificialanalysis.ai/agents/search-api), checked December 19, lists Exa Auto Objective at 82.36, OpenAI Web Search Medium at 74.40, Firecrawl at 73.49, and TinyFish Web at 71.17. BiggerFish has no official result.

The estimate transfers the local **paired** public-component changes against TinyFish, in percentage points: `71.167 + (DeepSearchQA change + BrowseComp change) / 3`. It assumes no change on the private component, and assumes the two public changes generalize to AA's longer runner and question sets. Those assumptions are unverified. Our three-search and six-turn limits, common fetch rules, smaller sample, and judging prompt differ. A paired sampling interval does not cover that transfer risk.

| BiggerFish configuration | DeepSearchQA change vs TinyFish | BrowseComp change | Conditional AA-scale estimate |
| --- | ---: | ---: | ---: |
| Current Balanced | −2.35 points | −8.33 points | **67.6** |
| Candidate with one follow-up | +1.82 points | −8.33 points | **69.0** |

For the candidate, paired 95% bootstrap limits on this sample (10,000 resamples per split) were **−13.9 to +17.0** DeepSearchQA points and **−33.3 to +16.7** BrowseComp points. Against TinyFish it won one BrowseComp item, lost two, and tied nine. A single BrowseComp item moves the AA-scale scenario by 2.78 points. These results do not establish a ranking. The candidate's point estimate is below TinyFish's official score and the named AA comparators, even though TinyFish had the most exact answers among the provider swaps in our smaller local answer study. Different limits and question sets are sufficient to produce different rankings.

## Cited briefs and 2026 research

In a controlled test using public passages as fixed snippets, Muse produced seven correct cited briefs and abstained on all three questions the snippets could not support. The optional D1.3 support check retained all seven. A separate 21-case hand-constructed contrast correctly rejected 14 wrong or unsupported claims and accepted seven supported claims at the chosen threshold. These probes use known snippet content.

The extra check took a median **217 ms** across the seven verified drafts and cost about **$0.000005** each in reported D1.3 usage. Muse averaged **$0.000088** across the 10 quote-match-only searches in the controlled test. These costs do not include retrieval, base Liquid ranking, or any explicit fetch. The ranking-only Balanced cost estimate from the earlier per-preset test was **$0.000118 per search** with Muse usage available.

The first live trial was less favorable: only **1 of 12** natural searches produced a brief, with or without the support check. Replaying the same newer live result pools showed no coverage gain from giving fewer results more context, so we kept the existing candidate count. We did keep support for a brief from one strong result and validated it against the live API. Asking for each of four papers by title found one eligible result each; only the survey yielded a verified brief, two lacked the needed evidence in their snippets, and one Muse completion was unavailable. A separate six-question OpenAI native probe returned six cited answers (median **3.34 s**, average **$0.01125** per answer request). These small comparisons have different browsing and evidence budgets.

In a paired replay of those four one-paper searches, **2/4** generated a verified answer from the original snippets and **4/4** from the full publisher abstracts. Abstracts were downloaded from the primary pages and supplied as fixed test inputs; their fetch time is not included. A separate explicit TinyFetch attempt for MAPLE returned `tinyfish_forbidden`. The benchmark’s guarded public GET read all four primary pages in 46–341 ms on this host. This supports testing a deliberate, source-restricted reading step next, not allowing Muse to open arbitrary pages automatically.

Across 16 fixed live result pages, quote-only mode found seven usable verbatim excerpts on six requests. Checked brief mode produced three answers. Use the quote option for source discovery when the snippets may contain useful evidence without supporting a complete answer.

Live BiggerFish example using `profile=thorough`, `answer=true`, and `verify_answer=true`:

> The survey systematically analyzes 134 papers.
>
> [Source](https://aclanthology.org/2026.acl-long.1430/): “we systematically analyze 134 papers”.

The [example request and response](verified-paper-brief.example.json) include the returned paper year and citation position.

Pass `domain_type=research_paper&pub_year_min=2026&pub_year_max=2026` for 2026-only indexed papers. BiggerFish maps TinyFish's `year` and `cited_by_count` to `pub_year` and `citation_count`, and excludes unknown or out-of-range years when a bound is set. The year is provider metadata; verify first publication dates with the archive or publisher.

Four named papers, each queried by title and again by research aspect:

| Search | Title at #1 (4) | Aspect at #1 (4) |
| --- | ---: | ---: |
| Exa Publication | 4 | 4 |
| BiggerFish paper search | 4 | 3 |
| Firecrawl Research Index | 3 | 3 |
| Firecrawl academic web | 1 | 0 |

All 41 rows returned by BiggerFish in this paper probe had an indexed year of 2026. Firecrawl's web search was date-filtered but did not include per-row dates; we verified the matched paper separately. The test has only four distinct papers.

Useful 2026 papers:

- [Attribution, Citation, and Quotation](https://aclanthology.org/2026.acl-long.1430/) (ACL): evaluate citation support separately from answer quality.
- [Adaptive Reasoning for Efficient Generative Retrieval](https://aclanthology.org/2026.emnlp-main.2224/) (EMNLP): study when extra reasoning helps enough to justify its latency.
- [Learning When to Think](https://aclanthology.org/2026.findings-emnlp.1617/) (Findings of EMNLP): match the depth of reasoning to the value of the intermediate evidence.
- [MAPLE](https://arxiv.org/abs/2608.15624) (arXiv): test finding the same paper by motivation, method and result, not just by title.

## Reproduce

The answer runner writes JSONL. Its scorer prints aggregate scores, provider error counts, cost receipts and paired intervals. Keep raw model answers, quotes and local gold fixtures out of Git. For the TinyFish-backed lanes, start a separate BiggerFish candidate on loopback with `BIGGERFISH_FOLLOWUP=on`; keep the baseline service unchanged. First run the paired lanes without another benchmark using the same TinyFish key.

```sh
bun scripts/bench-answers.ts --fixtures /path/to/holdout.json --limit 32 --concurrency 4 \
  --current http://127.0.0.1:4137 --candidate http://127.0.0.1:4139 \
  --arms tinyfish,biggerfish,candidate --tinyfish-interval-ms 4000 > product.jsonl
bun scripts/bench-score.ts product.jsonl
```

Use `--arms exa,firecrawl,openai-native` for the external comparison and supply the matching credentials as environment variables or documented key-file flags. Firecrawl is paced separately, at least 7.5 seconds between starts. These queues coordinate only within one process.

Use `--search-budget` and `--turn-budget` to vary the shared reader limits in a separate sensitivity run. These flags do not change the provider-managed OpenAI native bundle.
