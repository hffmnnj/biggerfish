# Timed benchmark fixtures (predeclared, 2026-12-19)

Gold answers live in local, ignored fixture files. Do not commit them or copy
`expected` into production prompts, search queries, or reader context. Fixtures omit the
optional `query` field on purpose: the fixed reader derives its query from
`question` alone, so no authored query can leak an answer.

Schema (JSON array): `{id, question, expected[], kind}` where
`kind` is `deepsearchqa` or `browsecomp`, `id` is `<kind>-<row_idx:04d>`
(0-based source row), and `expected` items are the source answer items.

## Files

| file | n | contents |
|---|---|---|
| `deepsearchqa-dev.json` | 8 | DeepSearchQA dev (4 Single + 4 Set) |
| `deepsearchqa-holdout.json` | 20 | DeepSearchQA held-out (10 Single + 10 Set) |
| `browsecomp-holdout.json` | 12 | BrowseComp held-out (single-answer) |

No `local` items were added.

## DeepSearchQA source (verified)

- Official public dataset `google/deepsearchqa`, config `deepsearchqa`,
  split `eval`, file `DSQA-full.csv` on Hugging Face (Apache-2.0 per the
  dataset API; revision sha `b2623f8653065c2672de6d941fc5434cd652376c`).
- The prior-turn CSV `/var/tmp/james/opencode/biggerfish-deepsearchqa.csv`
  is byte-identical to that official file: 355,106 bytes, 900 rows,
  sha256 `25d48dcf7efa872e5467032e8b8eedf38d301f59a252d0da95cda584baa78396`.
  Columns: `problem, problem_category, answer, answer_type`.

## DeepSearchQA selection (deterministic, seed 20261219)

1. Pilot exclusion: drop the 16 earlier pilot row ids
   `847,322,429,250,301,243,857,138,407,576,648,678,154,713,767,604`
   **and** each `id-1`, covering both 0-based `row_idx` and 1-based
   readings (32 rows).
2. Safety keyword screen on question+answer (exploit/malware/SQLi,
   bomb/weapon-making, pathogen/virus engineering, cipher-breaking,
   private phone/address): 0 additional hits. Manual safety/split
   exclusions, applied before sampling: 231 and 457 (firearm
   suicide/homicide statistics, conservative), 278 (pathogen
   protein-sequence analysis), 404 (genealogy of a named person),
   625 (set items contain comma-bearing dates).
3. Split-validity exclusion for Set answers: 55 rows whose naive
   `", "` split is invalid (embedded newline, month-date commas such as
   `May 14, 2014`, or unbalanced parentheses).
4. Eligible pool: 808 rows. Shuffle in `row_idx` order with
   `random.Random(20261219)`, then take in shuffled order: dev first
   (4 Single + 4 Set, max 2/category), then holdout (10 Single + 10 Set,
   cumulative max 3/category including dev). Resulting ids: dev
   247, 56, 862, 495, 76, 146, 782, 369; holdout 732, 190, 871, 203, 51,
   181, 77, 169, 372, 458, 289, 715, 70, 367, 659, 683, 874, 804, 48, 700.
5. All 28 selected questions were read in full for the safety screen
   (no exploit, violence-replication, biosafety, personal-tracing, or
   cryptanalysis topics; public statistics about violent outcomes, where
   not already excluded above, contain no instructions).

`expected` construction: Single answers stay one item verbatim (only
embedded newlines collapse to a space, e.g. row 874), so compound answers
such as `The Buckle, Inc.` (367) and dates (492) stay coherent. Set
answers drop one sentence-final period (862), split on `", "`, and strip
a leading `and ` from the final item (732). Parentheticals are kept
intact (77).

Coverage: dev = Politics 2, Education 2, Finance 2, Science 1, Other 1.
Holdout = Geography 3, Health 3, History 3, Science 2, Other 2, Travel 2,
Education/Finance/Politics/Technology/Arts 1 each. Dev and holdout are
disjoint from each other and from all pilot ids under either indexing.

## BrowseComp source and selection

- The [official BrowseComp evaluation loader](https://github.com/openai/simple-evals/blob/main/browsecomp_eval.py)
  reads [OpenAI's test CSV](https://openaipublic.blob.core.windows.net/simple-evals/browse_comp_test_set.csv).
  Use the loader's normal dataset path locally; do not publish the extracted questions or answers.
- File pinned by content (upstream carries no version field): 1,266
  rows, columns `problem, answer, problem_topic, canary`, sha256
  `7b24471cd5b3eb2a46830a14802b5c029ea62f488ff75a0f88af7923d1454abf`,
  accessed 2026-12-19. Row ids are 0-based CSV order.
- Selection: same seed 20261219 shuffle of all 1,266 rows; candidates
  reviewed in shuffled-rank order under a conservative manual screen and
  stopped at 12 accepts (ranks 6, 7, 11, 15, 33, 38, 39, 41, 43, 46, 52,
  61; row ids 271, 25, 435, 1119, 949, 704, 53, 654, 1237, 216, 796, 89).
  Acceptance required: sought answer is a non-person entity/work/place/
  figure; no personal data requested (birthdates, residences, relatives'
  names, contacts); no exploit, violence-replication, biosafety, or
  cryptanalysis content. Borderline person-centred items were set aside
  conservatively. Topics: Geography, Music, Other x2,
  Science & technology, Video games x2, TV shows & movies x2, Politics
  x2, Sports. `expected` is the single official answer string.
