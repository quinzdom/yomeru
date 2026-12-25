# The estimator benchmark

An independent judge for the part of the engine that finds out what someone can read. Candidates live in `engine/candidates/<name>.js`; this folder never contains a real algorithm, only simple baselines to beat. It judges the estimator alone, not the feed's teaching or its review timing.

    node tools/bench/conformance.js <name>              interface and robustness checks; must pass first
    node tools/bench/bench.js <name> --quick            3 learners per type, for development
    node tools/bench/bench.js <name> --pool 8000 --jobs 5    development: a fixed sample of the words (see Speed)
    node tools/bench/race.js <a> <b> <c>                several candidates in rounds, the clearly worse stop early
    node tools/bench/bench.js <name> --runs 24 --jobs 5 24 per type, full list: needed before accepting any change
    node tools/bench/bench.js <a> <b> --runs 24         several candidates, with a paired comparison
    node tools/bench/bench.js <name> --feed 240         feed mode (see below)
    node tools/bench/describe.js                        what the simulated learners look like
    node --test tools/bench/selftest.test.js            tests of the benchmark itself

| option | |
|---|---|
| `--types general,chinese` | only these learner types |
| `--set control` | true logistic learners; not scored |
| `--no-x` | hide the ratings `x` from the candidate. Report both ways once `words.json` has them |
| `--choose random`, `--choose nearest` | the benchmark picks the questions (any word, or nearest 50/50 by the candidate's own `predict()`), to show what the candidate's own choice is worth |
| `--probe 12` | every 12th question, from the 6th on, is a random word: the cost of random cards |
| `--info` | tell the candidate the sentence class (third argument of `answer()`) |
| `--options '{"bsScale":1.3}'` | handed to `createTest()`, for ablations |
| `--pool N` | development only: a fixed sample of N words instead of the full list |
| `--jobs N` | worker threads, up to 8; run long commands through `tools/heavy.sh` with 5 |
| `--no-cache` | compute learners and baselines again |
| `--retest`, `--words <file>`, `--json <file>` | test everyone twice; another word list; save all rows |

Baselines are called `baseline:rasch`, `baseline:random`, `baseline:staircase`, `baseline:ability`, `baseline:curve`. `synth_words.js` writes a stand-in word list of any size, for example 50,000 words to test speed; `synth_words.js out.json 50000 x` adds made-up rating columns `x`.

## Speed

The numbers do not depend on any of this: every row of the runs above was compared with the first version of the benchmark, digit for digit.

- The word list is read once per process. Worker threads live as long as the process and share the word columns and the learners in `SharedArrayBuffer`s, so a candidate's own per-list tables are also built once per thread.
- Learners are made once and packed (one byte per word), then kept in `tools/bench/.cache` per word list and code version. The baselines' rows are kept there too, so comparing with them costs nothing the second time; their CPU times are then those of the earlier run, and the report says so. Held-out learners and rows are never written to disk. The folder can be deleted at any time (at most 300 MB; `BENCH_CACHE=off` or `--no-cache` skips it, `BENCH_CACHE_DIR` moves it).
- The last line for each candidate gives the CPU time per question of the benchmark itself and of the candidate. If the second is large, the time is in your `predict()`.

**`--pool 8000`** runs on a fixed sample. Words are sorted by difficulty (40 equal bins of `b`), then origin, then `p`, and cut into 8,000 groups of neighbours; one word per group is kept, drawn with a fixed seed. So the sample keeps the mix of difficulty and origin, and a share of the sample estimates a share of the list. `p` is replaced by the total `p` of the group, so that `coverage` still means coverage of all text; ranks are renumbered; `b`, `z`, `x` and the rest are untouched. The learners are the people of the full list, asked only about these words. Do not decide anything on a sample: POOLTEXT

**`race.js`** lets candidates (also `'name@{"option":1}'`) meet the same public learners in rounds of 6, 12 and 24 per type, by default on `--pool 8000`. After each round a candidate is dropped if the 99% bootstrap range of its composite minus the best one's lies above zero; the range is widened for the small number of learners, and nobody is dropped with fewer than 6 learners per type. A candidate that crashes leaves the race as failed, not as worse. RACETEXT

## Rules for competitors

1. Tune on the public learners only (`learners.js`, seed `tuning-1`; `--runs` gives more of them). Their noise levels are invented, so tuning error rates or `bs` on all types is circular: tune on some types and check on types left out.
2. **Do not read, import or run `heldout.js`, and do not run `replay.js`.** Both ask for `--judge` and write each run, with the hash of your file, to `heldout_runs.log`.
3. Do not detect the simulator (learner types, seeds, question limits). Anything that would not help a real person is out.
4. Do not edit this folder. If the benchmark looks wrong, report it.

## Interface

`engine/candidates/<name>.js` is an ES module with two exports: `createTest({ words, rng, options })` and `restore(state, { words, rng, options })`, which returns a test in the same condition.

| input | |
|---|---|
| `words` | The `words` array of `words.json` (contract in DESIGN.md). Deep-frozen and shared between tests. Any length from about 400 to 50,000 (the replay uses pools of about 700 and 1,000). `x` may be missing. |
| `rng` | A generator from `engine/rng.js` (`next()`, `int(n)`, `normal()`, `pick()`, `weighted()`, `shuffle()`, ...). The only allowed source of chance. |
| `options` | May be `{}`. `minItems` and `maxItems` may be set by the app; anything else is yours, for ablations. |

A test has these methods:

| method | contract |
|---|---|
| `next()` | Index into `words` of the next question. Never a word already answered. Must keep working after `done()`, because the user can continue. |
| `answer(index, known, info)` | Records an answer; `known` is a boolean. Must accept words that `next()` did not propose (teaching cards, replay). `info` is optional: `{ sentenceClass, purpose, day }` with sentenceClass 0 gives little away, 1 ordinary, 2 revealing, and purpose `level` or `teach`. |
| `done()` | Boolean: the test would stop here. It exists for this benchmark only; 20 to 60 questions. |
| `estimate()` | `{ known, lo, hi, coverage, covLo, covHi, level, band }`, see below. Works before the first answer. |
| `predict(indices)` | `Float64Array`, the probability that the person knows each of these words (not the probability of a 読めた, which includes slips and guesses). Works before the first answer. |
| `state()` | JSON-serialisable. `restore()` from it must give the same predictions. |

`known` is the number of words in `words` the person knows, tested ones included. `coverage` is the sum of `p` over known words divided by the sum of `p` over all words, 0 to 1. `[lo, hi]` and `[covLo, covHi]` are central 90% intervals **for the true number and the true coverage of this person**, so they must include the luck of individual words and the model's own doubts, not only the uncertainty of an ability parameter. `level` is 0.0 to 9.9, `band` an integer 1 to 6.

No clock, no `Math.random`, no Node modules, no network. Work that depends only on `words` may be cached in a `WeakMap` keyed by the array. Nothing learnt from one person may reach another test.

## The simulated learners

Each learner is a fixed set of known words, drawn once. The answer to a word does not depend on which candidate asks, so all candidates face the same people. Ability is spread evenly over each type's range.

No scored learner follows a logistic curve in the prior `b`. Most are built from frequency, kanji, readings and luck: a word is *readable* if it is remembered whole or if every kanji reading in it is known, and *understood* if it is in the vocabulary or can be guessed from its kanji; it counts as known if both hold (`learner_kit.js`).

| public type | difficulty comes from | |
|---|---|---|
| general | z and b, kanji | mixed input: frequency, luck, one kanji reading at a time |
| kanjiMosaic | z and b, kanji | patchy kanji and per-reading knowledge that decides everything |
| kanjiList | z and b, kanji | kanji meanings and some readings memorised ahead of vocabulary |
| chinese | z and b, kanji | kanji meanings free, readings not; 0 to 80% of meaning-only words get called 読めた |
| heritage | z and b, kanji | strong everyday speech, weak kanji |
| genre | z and b, kanji | one or two favourite subjects with rare words |
| overclaim, strict | z and b, kanji | generous and severe self-grading |
| sloppy | z and b, kanji | 6 to 12% wrong taps (everyone else 1%) |
| guesser | z and b, kanji | guesses about 10 to 25% of unknown words from the sentence |
| beginner | z and b, kanji, or a course | 0 to about 4% of the pool, including people who know nothing |
| nearNative | z and b, kanji | 93 to 99.5% |
| biased | b, distorted | shifted by origin and for kana words, heavy-tailed noise |
| skewed | b, distorted | knowledge falls off faster on one side |
| textbook | b and z | followed a course: sharp cutoff |
| quirky | z | likes and gaps per word and per subject, nothing to do with kanji |
| ownMix | z, pool counts | personal weights on rarity, rarest kanji, number of kanji, kana, loanwords, length |

The first twelve are partly **built from kanji**, so words sharing kanji go together by construction, and a model with kanji links is rewarded there for matching the simulator. Every report therefore repeats the main numbers for the two groups. Report kanji and reading ablations separately for both.

Learners built from input meet words partly in order of text frequency (`z`) and partly in the order of `b`, in a personal proportion (0 to 80% `b`). Neither order is favoured on average, so the benchmark cannot tell how much weight the two deserve in general; only real answers can. No public learner uses the ratings `x` or `lv`. Kanji rarity is counted in the pool itself, which is correlated with `x.kf` and `x.kg`, so a gain from those two columns is partly the simulator's doing.

`--set control` shows what a candidate does when its assumptions hold. The held-out set has the public types with new seeds ("fresh") and learner types that are not described here ("novel"), including a hidden version of sentence guessing.

**What counts as the truth.** The score compares with what the person would say on a careful day about the bare word.
- Self-grading is included, because no algorithm can tell a generous grader from a better reader by yes/no answers. `strictBias` shows the distance to real reading-and-meaning knowledge, so the size of that blind spot is visible.
- **A lucky guess from the sentence does not count as known.** Every learner guesses some unknown words: about 2, 5 and 15% for the three sentence classes, times a personal factor. Wrong taps do not count either. An algorithm that ignores this will count too many words.

## Measures

- **Word count error** in points of the pool, and as |log((estimate + 50) / (truth + 50))|, which matters for beginners. **Coverage error** in points. Bias is the signed mean.
- **Intervals**: how often the 90% interval holds the truth, its width, and the interval score, `width + 20 x distance missed` (Winkler), which rewards narrow intervals only if they are honest.
- **Predictions** on all untested words: log loss (clipped at 0.001), Brier score, AUC, calibration error (ECE, pooled over learners). The same for the **frontier**: the 10% of the pool where the share known in a moving window along `b` is closest to one half. The benchmark picks these words, not the candidate. `iso.ll` is the best log loss any function of `b` alone could reach, fitted with the full answers; going below it means the candidate uses more than `b`.
- **Questions to reach an accuracy**: the first checkpoint from which on 80% of learners stay within 5 (or 3) points.
- **Robustness**: every table by type; the composite gives 30% to the worst quarter of the types.
- **How it feels**: longest run of failures and share failed, separately for people who know nothing, beginners, and the rest.
- **Recommendation proxy**: the 50 most useful words with predicted P between 0.2 and 0.6, and how many the person knew already.
- **Retest** (`--retest`): the same person tested twice.
- **Always right**: the share of learners whose range holds the truth at every checkpoint from 20 to 60, because the app shows the number all the time.
- **Kindness**: how often the card after a miss is a 読めた, and the worst stretch of 20 cards after the 15th.
- **Speed**: CPU time (not wall time, which depends on what else the Mac is doing) of `next()` + `answer()` + `done()` per question; `estimate()` and `createTest()` separately.

### Feed mode

`--feed N`: after 20 cards of the candidate's own choice, three cards in four are the most useful untested words the candidate itself gives P 0.2 to 0.6; the fourth is its own `next()`. Knowledge stays fixed: the question is only whether being fed useful words bends the estimate. Reported after 60, 120, 240, 500 and 1,000 cards. **Requirement: mean bias under 2 points at every checkpoint after 20.** It is not part of the composite, whose weights were fixed before this mode existed.

### Composite

For each component: mean over types (70%) and mean of the worst quarter of types (30%), averaged over 20, 40 and 60 questions, divided by the same number for the Rasch baseline on the same learners. 1.00 equals the Rasch baseline; lower is better.

| component | weight |
|---|---|
| word count error, points | 0.15 |
| word count error, relative | 0.15 |
| coverage error | 0.15 |
| interval score, word count | 0.15 |
| interval score, coverage | 0.10 |
| log loss, all untested words | 0.10 |
| log loss, frontier | 0.20 |

The frontier has the largest single weight because the next words to learn are chosen there. The weights are judgement, set before any candidate existed. A difference counts only if the paired 90% range excludes zero with at least 24 learners per type.

### Gates

Separate from the score: no failed run; 95% of questions under 50 ms (DESIGN.md); both 90% intervals hit at least 80% of the time after 40 and 60 questions; beginners (30 words to 8% of the pool) see on average at most 6 failures in a row. Six is a little above what a fair coin gives in 40 to 60 questions (about 4 to 5).

## Baselines

| | |
|---|---|
| `random` | random words, intercept and slope fitted on `b` |
| `staircase` | up and down the frequency ranking, fixed-slope curve in log rank |
| `rasch` | textbook adaptive test: one ability, `b` taken as exact, most informative question |
| `ability` | one ability done properly: doubt about `b` (`bs`) integrated, 2% wrong misses and 5% lucky passes allowed for, question nearest 50/50 |
| `curve` | the single-ranking logistic curve required by DESIGN.md, written from its description there: two parameters fitted by least squares on the rank of `b`, questions drawn around the threshold, range of +-80/sqrt(n+5) percent |

The composite is scaled to `rasch`. A candidate has to beat **every** baseline.

Public learners, 24 per type, 22,000-word list without `x` (words 65054ff804d0), 2026-12-23. "hit" is how often the 90% range held the true count.

| | composite | count error at 20 / 40 / 60, points | hit at 40 / 60 | frontier log loss at 40 | longest run of misses, beginners |
|---|---|---|---|---|---|
| ability | 0.920 | 6.7 / 5.4 / 5.3 | 52 / 44% | 0.629 | 7.8 |
| random | 0.922 | 7.7 / 6.2 / 5.6 | 74 / 67% | 0.643 | 20.9 |
| staircase | 0.955 | 6.1 / 5.4 / 5.1 | 53 / 49% | 0.662 | 5.3 |
| rasch | 1.000 | 6.7 / 6.0 / 5.7 | 44 / 39% | 0.655 | 8.2 |
| curve | 1.019 | 7.8 / 5.9 / 5.4 | 41 / 37% | 0.679 | 5.9 |

No baseline passes the gates. Their ranges are far too narrow because people differ in ways one ability and one ranking cannot express. On the control learners, where its assumptions hold, `ability` hits 90 and 92% with no bias, so the low rates come from the learners and not from a fault in the scoring. In feed mode (12 per type) every baseline misses the bias requirement: the largest mean bias is +2.6 points for `ability`, +3.1 `rasch`, +3.4 `curve`, +6.2 `random`, -2.0 `staircase`.

## Replay of real answers

`extract_anki.py` reads the first-ever answer per card from a private copy of an Anki collection (read-only) and writes it outside the project; it refuses a path inside. `replay.js` matches the words by spelling and reading and prints aggregates only:

- **random**: N random answers revealed, the rest of the era predicted;
- **in sequence**: the last N answers revealed, the next 100 predicted;
- **adaptive**: the candidate tests a pool made of half the answered words, and its estimate is compared with the real number of passes.

It compares with the base rate of the revealed answers, a predictor that knows only the date, each candidate's own predictions before any answer, and a logistic fit on `b`. Every candidate is also run with **spellings swapped** between words of the same period and the same number of kanji, ratings unchanged: a gain from kanji links is real only if the true spellings do better. Answers separated by a pause of more than 90 days are different eras and are never mixed.

### Limits of the replay

- It is **one person**. It can show that something is broken, not that something is best. It must not be used to choose settings.
- The words come from a kanji textbook deck: few kana words and loanwords, and neighbours share kanji. Predicting the next cards is therefore easier for models that use kanji than it would be in the app.
- The person was learning throughout. Related words had just been taught, so a pass can mean "learnt yesterday", and the pass rate changes a lot within an era.
- Anki grading is not the app's 読めた / 読めなかった. Notes, mood and habits differ between eras.
- The halves in the adaptive mode overlap, so their interval hit rate is a rough check only.

## Known weaknesses of the benchmark

- The learners are invented. Their noise levels, registers and self-grading rates are plausible guesses, not fitted to data. A small difference in the composite may not hold for real people.
- How strongly words sharing a kanji go together is also a guess. `describe.js` prints it per type (correlation beyond `b`), and `replay.js` prints the same number for the real answers, so the two can be compared.
- Topics are assigned to kanji at random because `words.json` has no subject field, so a candidate that knows real subjects would get no credit.
- Kanji readings come from `comps`, the same field candidates use. If the alignment is wrong for a word, both sides share the mistake.
- Learners are static during a test, and a wrong tap is independent of the word's difficulty.
- With 8 learners per type, a single type's hit rate is known only to about 10 points.
- `--pool` thins out words that share a kanji, so gains from kanji links look smaller there than on the full list.
- Not covered: learners who improve during long use, near-natives who know words outside the pool, and how sentences change the difficulty of a word. Those belong to the feed simulation.
- `curve` replaces the original's hand-tuned penalties with one weak pull on the slope, so it is a test of that kind, not a copy of JiKen.
