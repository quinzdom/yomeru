# Conversation with Gemini 4 Neon

December 23, 2026. Asked through the Antigravity command-line tool on high. Gemini could only read the text I pasted in. It could not open files or run anything on this Mac.

## 1. How to save time

**Claude** (with the design document and the test bench manual attached):

> Everything you need is in this message. Do not use any tools, do not open files and do not run commands: answer directly in text.
>
> You are helping with Yomeru, a Japanese vocabulary app: one feed that finds which words a person can read (by yes/no answers on words shown inside real sentences), teaches the most useful next ones and reviews them with spaced repetition. The files at the end of this message describe it.
>
> Question: how can the rest of the project be finished sooner WITHOUT lowering quality? The algorithms are the core of the project and must stay carefully tested.
>
> Facts, measured tonight:
> - Work is done by AI coding agents running in parallel on one 8-core Mac with 16 GB of memory (swap nearly full at times).
> - In the big building agents, waiting for commands takes 70 to 90% of the time. Most scripts use one core. The estimator bench took 19 minutes for its final run (5 simple baselines, 17 learner types, 24 learners each, 60 questions, 22,000 words, 2 threads). The list grows to about 40,000 words.
> - Steps so far took 1 to 2 hours each: word list, test bench, difficulty ratings, sentence bank.
> Remaining: (1) finish word list and sentence bank, each with audit and repair; (2) study review histories of 294 real learners and set the simulated learners by them; (3) contest between estimator designs (Gaussian process with personal traits; hierarchical item response model with a few extra factors; a free entry), then an independent judge merges the best; (4) contest between feeds (what to show next, when to review), judged in simulated months; (6) easy Japanese definitions for words that lack one; (7) iPhone app (an older app of the same owner has working dictionary, SQLite and build scripts in Swift).
> Already decided: no web version, iPhone app only; build (4)'s test bench and the iPhone app now, side by side, against fixed interfaces, with the engine ported from JavaScript to Swift and proven by golden tests; tune on a fixed sample of 8,000 words and few learners and decide only on the full list; drop clearly worse rivals early; run audits as soon as each part is ready.
>
> Answer with at most 8 further suggestions, ordered by hours saved. For each: what exactly to do, a realistic estimate of time saved with the reason, the risk to quality and how to guard against it. Then name up to 3 things that look like savings but would hurt quality. Be concrete about numerical methods where they matter (for example low-rank updates, precomputed kernels, variance reduction with paired learners). Plain English, under 700 words.

**Gemini 4 Neon** (112 seconds, 49,287 tokens):

**8 further ways to finish sooner (ordered by hours saved)**

1. **Low-rank updates, binned totals, and shared arrays (saves 6–10 hrs)**
   *Do:* Since kanji links start off, the covariance is low-rank (a few personal traits plus per-word noise). Update the posterior per tap via rank-1 Cholesky updates (adjusting the existing matrix factor instead of rebuilding it), precompute static trait products once per pool, compute `estimate()` over ~200 difficulty/trait buckets instead of 40,000 words every tap, and store word columns once in `SharedArrayBuffer` (shared raw number buffers across threads without copying).
   *Why:* Cuts 40k-word runs from 30–60 min to 2–5 min, directly attacking the 70–90% wait time.
   *Risk & guard:* Bucketing can skew intervals; verify exact vs. binned `estimate()` within 0.1% in `conformance.js`, and run full-pool `predict()` at scored checkpoints.

2. **Queue heavy jobs and cap RAM (saves 3–5 hrs)**
   *Do:* Put a file lock around heavy builds and benchmarks so only one runs at a time on 5–6 cores while other agents edit or run tiny tests. Cap Node heap (`--max-old-space-size=2048`) and stream JSONL/SQLite files.
   *Why:* Ends 16 GB swap thrashing (3–5× slowdowns) and replaces 1-core crawls with 6-core runs.
   *Risk & guard:* Lock waits; keep `conformance.js` and `--quick` lock-free.

3. **Cache baselines/learners and pair random draws (saves 3–5 hrs)**
   *Do:* Cache generated learners and baseline scores per word-list hash so rivals never re-run baselines. Compare rivals with common random numbers (same learners, slips, guesses, and fuzz) plus antithetic draws (pairing high/low ability learners so random noise cancels).
   *Why:* Drops baseline compute and matches 24-learner precision with ~8–10 tuning learners.
   *Risk & guard:* Seed overfitting; rotate a second tuning seed before submitting and keep `heldout.js` judge-only.

4. **Scope Step (6) easy definitions to bands 1–3 (saves 2–4 hrs)**
   *Do:* Write and audit easy Japanese definitions only for band 1–3 words (top ~10,000) missing an `easy` entry in `例解学習国語`; bands 4–6 show standard definitions first anyway.
   *Why:* Cuts definition writing and auditing by ~70%.
   *Risk & guard:* Beginners hitting rare words see standard definitions; ensure furigana covers them and backfill logged hits.

5. **Stage and parallelize Step (1) builds (saves 2–3 hrs)**
   *Do:* Split word-list and sentence builds into hash-keyed stages: parse sources into indexed SQLite once, score/filter on 6 Python cores, and repair only audited diffs.
   *Why:* Avoids re-parsing JMdict and 100k book sentences on each fix.
   *Risk & guard:* Stale caches; hash script files too and run one clean final build.

6. **Single-pass Step (2) overlapped with Step (3) (saves 2–3 hrs)**
   *Do:* Extract the 294 histories in one 6-core pass into a compact summary (forgetting curves, answer-time signal, category spread) while building estimators on current public learners.
   *Why:* Takes Step (2) off the critical path and avoids re-scanning raw logs.
   *Risk & guard:* Missing real-learner traits early; re-tune and re-gate finalists after `learners.js` updates.

7. **Two-stage horizon for Step (4) feed tuning (saves 2–3 hrs)**
   *Do:* Precompute word value/cost tables once per pool. Screen feeds over 30 days plus a 14-day backlog test; run 90-day multi-memory checks only on finalists.
   *Why:* Cuts tuning compute ~3× while catching over-teaching and backlog traps.
   *Risk & guard:* Late review snowballs; decide winners only on the 90-day suite.

8. **Reuse `yomu`'s Swift harness with `swift test` (saves 1.5–3 hrs)**
   *Do:* Reuse `yomu`'s SQLite, dictionary, and build scripts; verify JS golden tests in a standalone Swift Package via `swift test` before opening Xcode/Simulator.
   *Why:* Avoids slow, RAM-heavy Xcode/Simulator loops while porting.
   *Risk & guard:* Headless tests miss gestures (400 ms reveal guard, VoiceOver); keep UI thin and run an on-device check.

**3 false savings that would hurt quality**

1. **Skipping Step (2) or tuning on the single Anki replay:** Simulated noise and kanji links are guesses, and the replay is one textbook learner; cutting Step (2) tunes for fake data or one person.
2. **Judging feeds on FSRS alone or stopping final tests at 30 days:** Testing a scheduler only against its own memory model hides recall-threshold fragility and late review snowballs (`DESIGN.md` #10, #13).
3. **Dropping `--feed` bias checks or held-out novel learners:** Every baseline fails feed-mode bias; skipping held-out novel types lets candidates overfit kanji-by-construction public learners.

## 2. What is wrong with the algorithms

**Claude** (with the parts of the design document and test bench manual about the algorithms attached):

> Everything you need is in this message. Do not use tools; answer directly in text.
>
> You are reviewing the algorithms of Yomeru, a Japanese vocabulary app: one feed that finds which words a person can read (yes/no answers on words inside real sentences), teaches the most useful next ones and reviews them with spaced repetition. Below are the design rules and a description of the test bench. In the bench so far, simple baselines miss the true word count by about 5 points of the word list after 60 questions, and their 90% ranges hold the truth only 40 to 70% of the time.
>
> Act as an expert in psychometrics, Bayesian computation and memory models who did not write this. Give the 6 most serious mistakes or missed opportunities, most serious first, about: the estimate of known words and its honest range, the choice of the next question, how teaching biases the estimate, when to review, and ways in which the bench could crown the wrong winner. For each: the claim in one sentence, the reasoning or a small example, the exact change, and a test in this bench that the change could fail. If you cite a paper, say how sure you are that it exists and says this. Mark points you are unsure about. Plain English, at most 600 words.

**Gemini 4 Neon** (197 seconds, 48,066 tokens):

1. **A straight-line prior in `b` plus a bell-curve (Laplace) shortcut under guessing drives the 40–70% interval collapse.**
Independent `bs` averages out across 20k words, leaving just level and slope, while guessing creates flat tails Laplace misses. Intervals collapse on `textbook`, `skewed`, and `guesser`; a constant floor widens honest and broken ranges alike. *(Unsure of the split across shape, errors, and Laplace.)*
*Change:* Add an 8-knot curve over `b`, a small prior on personal slip/guess rates, and grid integration; drop the floor.
*Could fail:* 50 ms gate or wider `--set control` intervals.

2. **Fading or capping old answers breaks the rule that stops teaching from biasing the estimate.**
Conditioning on all answers removes selection bias only if every answer guiding later picks stays in the likelihood (Rubin 1976; ~99% sure). Once early broad answers fade while the feed serves frontier misses or easy fillers, small model errors cause steady drift by card 1,000.
*Change:* Widen level uncertainty over calendar time instead of downweighting old answers, and keep 5–10% of cards as random difficulty-stratified untaught probes.
*Could fail:* 90-day coverage per hour and wasted cards, since probes displace teaching.

3. **Slicing `frontier` (20% weight) along `b` alone, and reusing exact 2/5/15% guess rates in the simulator, can crown the wrong estimator.**
For `heritage` or `ownMix`, a 50%-known `b` window mixes 95%-known and 5%-known words, missing their true learning edge and under-crediting multi-trait models; shared constants reward hardcoding over handling noisy sentence labels.
*Change:* Define each learner's frontier by true probability (0.3–0.7), and add per-sentence guess noise and label errors in the simulator.
*Could fail:* Multi-trait models losing to Rasch if priors overfit noisier labels.

4. **One flat recall threshold wastes reviews on low-value leeches, and stock binary FSRS misreads sentence-dependent passes.**
Common words give 10–50× more coverage than rare ones. At flat 0.85, hard rare words failing new sentences loop on short intervals and crowd out useful words; lucky passes on revealing or seen sentences inflate stability. *(Unsure of familiar-sentence inflation without real data.)*
*Change:* Scale thresholds up with coverage and down with difficulty, park low-value leeches after 4–6 lapses, and dampen stability gains on revealing or seen sentences.
*Could fail:* Raw words per hour under alternate memory models punishing lower thresholds.

5. **Shrinking total-count variance clusters picks near 50% known, hurting information under guessing, slope/error estimation, and kindness.**
Under guessing, misses beat passes as evidence, shifting peak information to ~55–65% known (Birnbaum 1968 in Lord & Novick; ~95% sure). Staying near 50% also blurs `textbook` cutoffs with `sloppy` learners and hurts the 60% pass target.
*Change:* Score information with the guess/slip likelihood, and put ~20% of early picks around 75–85% (plus occasional 25%) known to pin down slope and errors while lifting pass rates.
*Could fail:* 20-question error on `--set control`, where spread probes slow initial convergence.

6. **The 90-day feed bench omits outside learning and dropout, risking a winner built for static, patient bots.**
Without outside growth or kanji transfer, drift-blind estimators look accurate at 1,000 cards; without streak-driven dropout, harsh thresholds (0.75) win on bots while losing humans. *(Unsure of the true dropout curve; sweep several hazards.)*
*Change:* Add drifting learners (outside gain plus kanji transfer) and dropout-weighted coverage (miss streaks raise quit risk) to the 90-day sim.
*Could fail:* Kinder, drift-aware feeds trailing in raw words per hour on static bots.

