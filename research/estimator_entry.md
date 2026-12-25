# Entry "main" for the estimator contest (engine/candidates/main.js 574075ff5999, 2026-12-23)

**Model.** P(known) = sigmoid(s · r · (c − b/2 + kinds + traits)): level c, personal steepness s (6 grid points), flatter for words with large `bs`, own shift for loanwords and for other kana words, own weight on rarity and hardest kanji beyond `b`. Slip 1.5%; guess rate by sentence class times a personal factor (3 grid points). Laplace fit per grid point, weighted by evidence. Count and coverage come from 120 fixed draws over cells of similar words. No kanji links, no bends.
**Next word.** The largest expected drop in the variance of count and coverage (half each), pulled towards P(known) = 0.6; after a miss at least 0.5, rising with each further miss.
**Over time.** First answers are never dropped; the level may drift with the days (0.03 per square root of a day, a guess). A second answer to the same word changes that word only.

**Priors from the 105 real learners** (numbers passed on by the coordinator, not rechecked here): steepness 0.67 logits per unit of `b`, sd 40%; `bs` x 1.6; loanwords easier (mean 1.2, sd 1.2, in units of 2 logits before steepness); kana sd 0.7. The rarity weight (sd 0.3) is wider than real learners showed (about 0.14), because the invented learners lose much with a narrow one (0.12: +0.09).

**Full list, 24 per type, 408 invented learners:** composite 0.661; ability 0.983, random 0.853, staircase 0.947, rasch 1.000, curve 1.053. Every 90% range of the difference excludes zero. All gates pass, beginners' runs of misses only just (5.9, limit 6).
**Feed, 240 cards, 6 per type:** largest mean bias after card 20 is 0.8 points; range hits 83% (count), 91% (coverage).

**Taken away one at a time** (8,000 words, 24 per type; positive = worse without it; 99% range). Clear: rarity +0.102, personal steepness +0.079, coverage in the question choice +0.064. Borderline: loanword and kana shifts +0.052 (−0.003 to 0.106). Not shown to help: hardest kanji +0.028, personal guess factor +0.025, permanent doubt +0.018, `bs` +0.016, pull towards 0.6 +0.015. These stay for reasons outside the invented learners.
**Tried and dropped:** bends, personal slip grid, Sino-Japanese trait, importance weighting of the draws, more draws: no gain.

**Weak spots.** Textbook learners (sharp cutoff): count 7 points too high, range holds the truth 50% of the time at 40 questions. Chinese readers: 8 points too low. The range holds at every checkpoint from 20 to 60 for only 71% of learners. When the level falls over 100 days the estimate lags.
