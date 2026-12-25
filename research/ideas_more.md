# More checked ideas

Second round, and what must wait for real users. See `ideas.md` for the ones to use now.

## memory-2: Move from FSRS-6 to FSRS-7. It is finished and officially released, and its gain is largest where our feed is most active: the minutes and hours after a miss.

**When.** FSRS-7 predicts same-day reviews much better (0.4873 to 0.3399) and later ones about 1% better. It is a careful port, and the private-log check should come first. It does not affect the contest between estimators.

**Change.** In engine/fsrs.js: (a) DEFAULT_PARAMS becomes the 34 numbers of fsrs-rs v7.0.0: 0.1104, 2.2395, 3.9221, 11.7841, 6.1686, 0.6457, 3.6807, 1.9795, 0, 1.3826, 0.7024, 0.5999, 0.8146, 0.6398, 1, 1.3207, 0.6707, 3.8668, 0.4416, 0.0934, 1.8631, 0.6162, 1.0869, 0.1567, 0.0801, 0.2421, 0.9464, 0.1433, 0.7145, 0, 0.5667, 0.3734, 0.5333, 0.3048. Do not use the 35 in the benchmark README. PARAM_BOUNDS and PARAM_SPREAD become _CLIP_LO/_CLIP_HI and _l2_sigma from models/fsrs_v7.py, plus w1>=w0, w2>=w1, w3>=w2, w26>=w25. (b) Card state gains ss (short stability): first answer s = w[G-1], ss = 0.8*s. (c) Elapsed time is real fractional days, (now - last)/86400000, not whole study days; whole days stay only for due dates. The stored ts makes old logs replayable. (d) recallProbability(t, memory) = (W1*R1 + W2*R2)/(W1 + W2). d1 = w23*ss^(w33-0.3), clamped to 0.01..0.95; R1 = (1 + (w25^(-1/d1) - 1)*t/ss)^(-d1). R2 = (1 + (w26^(-1/w24) - 1)*(t/s)*e^((w32-0.3)(D-5)))^(-w24). W1 = w27*ss^(-w29); W2 = w28*s^w30*e^((w31-0.5)(D-5)). Rescale by 1e-5 + (1 - 2e-5)*R. (e) nextMemory runs the same update twice, with a = 7 on s using mixed R and a = 15 on ss using R1. Pass: S*(1 + e^(w[a]-1.5)*(11-D)*S^(-w[a+1])*(e^((1-R)*w[a+2]) - 1)*hard*easy). Lapse: min(S, w[a+3]*((S+1)^w[a+4] - 1)*e^((1-R)*w[a+5])), then ss = min(ss, 0.8*s). The separate same-day formula (w17-w19) goes. (f) Difficulty: multiply the change by R+0.1 on a lapse, and use a fixed 1% pull to D0(4). (g) idealInterval has no closed form: solve by bisection; the curve is monotone. (h) Stability is no longer 'days to 90%'; compute that separately for display. (i) optimise() and walk() need new derivatives for 34 parameters and 3 states; until then disable fitting, which new users do not need. (j) Keep our own learning steps in minutes and cards: with the defaults, the 90% interval straight after a miss is about 6 seconds. (k) Store the model version in every log entry.

**Correction by the checker.** The recall interval at 90% straight after a miss is about 3.3 seconds with the listed defaults (10 seconds at 85%), not about 6. The quoted intervals 1.1, 3.8, 11.8, 33 (FSRS-7) and 2.0, 6.5, 17.6, 45 (FSRS-6) appear only if the first gap after the learning step is forced to 1 day; say so. With no floor, FSRS-7 asks for the next review after about 0.05 day. Implementation notes: use the pre-review difficulty in both stability updates, use unclamped D0(4) in the pull, take max(new, lapse value) on a pass as the reference code does. Keep FSRS-6 available and switch only after the private-log check.

## extra-2: Change the sentence at every review, as planned, but expect more misses during practice. Do not let the scheduler or the known-words number mistake success with a familiar sentence for knowing the word.

**When.** Changing sentences is already planned and supported. The correction to shown recall needs review logs, so first only record whether a sentence was seen before.

**Change.** (1) After a miss, show the answer with a clear sentence. The first return the same day may reuse that sentence; from the next review on, use a sentence not yet seen, preferring ones that reveal little. (2) Log seen_before (0/1) and the sentence class for every review. (3) Shown recall = sigmoid(logit(R_fsrs) + d_person - k * new_sentence), with k from 0 to 0.5 logit to be fitted and d_person shrunk to 0; intervals stay on plain FSRS until logs show a steady gap. (4) In the live total, a pass on an already seen sentence counts as weaker evidence than a pass on a new one. (5) If a word has only one sentence, alternate it with the bare word. (6) Tell the person once that changing sentences feels harder but helps, because people do not notice the benefit.

## teach-2: Control the pile of half-learned words, not a daily quota. Beyond a certain rate, adding new words makes learning fall, not just level off.

**When.** Merge with memory-8. Start with the rule that has no tuned numbers and add limits only if they beat it by more than 2% for people with irregular days.

**Change.** Admit a missed new word to FSRS only if all hold: no learning-step card is overdue; the number of words with stability under about 3 days is below K; and forecast review seconds for the next 7 days are below 80% of expected available seconds (running average of the person's recent daily use, default 10 minutes). Adapt K to results: start at 10, +1 when recall on first next-day reviews is above 85%, -2 when below 75%. If the word is not admitted, park it and show easier first-time cards or reviews. The numbers 10, 80%, 85% and 75% are starting guesses to tune in simulation. Compare with the parameter-free rule from Eglington: introduce a new word only when no studied word is below the recall threshold.

**Correction by the checker.** Combine with memory-8 into one rule and start from the version without tuned numbers: no new word while a learning step is overdue or any taught word is below the recall threshold. Add the cap K and the forecast only if simulation shows a gain beyond that. If 'below threshold blocks new words' leaves people with a large backlog seeing no new words for weeks, allow a small guaranteed share. K = 10, 80%, 85% and 75% are guesses, as stated.

## teach-3: Make the first cards easy, then settle at about 65-80% right. Do not chase a single magic percentage, and do not ask people to choose the difficulty.

**When.** The easy opening rests on a very large trial, but the effect on staying was gone after 100 answers. Measure what it costs in accuracy at 20 cards.

**Change.** Constraint applied after scoring: aim for expected success of at least 0.80 over cards 1-10, falling to a band of 0.65-0.80 over any 20 cards; treat more than 0.90 as too easy unless little is left to learn. When the recent rate leaves the band, limit candidates to P above or below a cut-off; never alter the score itself. Add a quitting model to the simulated learner from the published table: chance of leaving per card in the first 10 cards = 0.010 + 0.021 * error rate. My fit to four points, with 'target' error, not achieved error.

**Correction by the checker.** Add the missing result: after 100 answers the share still present was the same in all groups (26.0 to 26.5%), so the early advantage of easy questions disappears. The quitting model may therefore be used only for the first 10 cards. The later band of 0.65 to 0.80 is the reviewer's choice; the study compared targets of 50, 65, 80 and 95% and found small differences below 95%. Keep the easy opening as a limit on expected misses, and measure what it costs in estimate accuracy, because near-certain cards teach the estimator little.

## teach-5: Bring a missed word back once fairly soon, then after a much longer gap, then the next day. Do not repeat it many times close together.

**When.** Learning steps are needed, and this is a sensible start: back after about 10 cards, then a longer gap, then the next day. Simulation cannot prove a memory gain.

**Change.** Learning steps counted in cards and minutes: after a miss, return after 8-12 other cards (at least 1 minute); after the first success, return after 25-40 other cards or 10 minutes; then hand over to FSRS for the next day or later. If missed again, repeat the short step once, then use the long gap. Cap at 4 showings a day; after that wait until tomorrow. If the session ends early, the next opening continues the step. All numbers are starting values.

**Correction by the checker.** Call it a starting value, not a finding: neither study tested a short gap followed by a long one. Exact figures one week later: 27.5% for the spaced group against 16.1% for the massed group (between groups, 122 Japanese students learning English words). Test the simpler rule 'one return after about 10 to 25 cards, then next day' as a rival. Drop the cap of 4 showings unless simulation or logs support it. When fewer than 8 other cards are available, use time instead.

## select-7: Test the choice rule and the ranges on real people whose answers to all words are known: 15 learners who each rated 12,000 Finnish words.

**When.** The only complete real vocabularies found that fit (15 people, 12,000 words). The best way to settle select-3 and the size of tau. Needs the user's approval for the download, so ask early; it moves to 'do now' if granted.

**Change.** Add a judge-only replay using TallVocabL2Fi: known = rating 5 (also try 4-5), b from Finnish word frequency only, kanji terms off. Let each choice rule ask 60 and 240 words from the 12,000 with the rest hidden, repeat with 50 seeds per person, and report count error, log loss on unasked words, range hit rate and interval score. Also simulate feed mode by choosing common words with P in 0.2-0.6, to see whether the drift in select-1 appears in real people. Needs the person's go-ahead for the download.

**Correction by the checker.** Confirmed: 15 paid learners, 12,000 words, 5-point self-rating, 100-word translation check, levels B1 to C2, CC0 stated in the paper. The two people who noticed 'repeats' were seeing very similar words, as claimed. Few words are nearly unknown to C-level learners, so there are no beginners. The self-ratings are honest-ish claims without seeing the answer, unlike our reveal. Replay is only a partial test, because the word difficulties must come from a Finnish frequency list, which is another download with its own licence.

## difficulty-3: Score how predictable each kanji reading is inside the word, and attach the school stage to the reading, not to the kanji. Let this count mainly for rarer words. Drop stroke count and separate on/kun penalties.

**When.** How predictable a kanji's reading is in a word is the one new signal aimed at reading aloud, and the data are already built. Use the corrected formula with shrinkage and a cap, as one more rating column.

**Change.** From segs, for kanji k in position s (first, last, other) with base reading r (undo rendaku and gemination first): cons(k,s,r) = (words containing k in position s read r + 0.5) / (words containing k in position s + 1), counted over JMdict common words by type, leaving the word itself out. Word score C_i = max over its kanji of -log2 cons. Add to b: w1 * C_i * (1 - rarity cutoff), for example C_i * clamp((4.5 - Zipf_i)/3, 0, 1). Whole-word irregular readings (熟字訓) get their own constant, not a cons value. Replace the kanji's grade by the stage of the reading (primary, junior high, high school, not listed) from the education ministry's per-reading table. Start with w1 near 0.4 logit per bit; this size is my guess and must be fitted.

**Correction by the checker.** Reading-consistency statistics confirmed (46.8 vs 53.4 for advanced; 51.0 vs 46.7 for intermediate; interaction 13.4 for intermediate only; reading type p = 0.62 and 0.85). For advanced learners there was no interaction in accuracy, so limiting the effect to rarer words rests on the intermediate group and on speed. All were Chinese speakers reading 120 chosen two-kanji words. The NINJAL claims are stretched: the 58.2-87.0% averages mix the kanji's grade with the age of the pupils tested, and the 76.8 to 35.3% figures are the share of pupils who SAID they could read a single kanji, not tested reading. For primary-school kanji the same report found stroke count significant for readings at the 1 or 5% level. Formula: a kanji with no other word gets 1 bit of penalty for no reason, and one odd reading among 100 words gives 7.7 bits, or about 3 logits at 0.4 per bit; shrink towards the kanji's typical value and cap at about 3 bits.

## difficulty-1: Use YouTube subtitle counts (TUBELEX) as the main frequency signal for difficulty, counting how many channels use a word and not how often it is used. Keep wordfreq for text coverage.

**When.** A good Japanese source, but the teacher list probably overlaps with it. Needs a download and approval. Add it as a column and keep it only if the replay improves.

**Change.** In build_words.py, load tubelex-ja-base-pos.tsv.xz (about 4 MB) and run it through the same token-to-JMdict allocation as wordfreq. Define F_i = mean of z(log10((channels_i + 1) / total channels)) and z(wordfreq Zipf), and use F_i in b in place of Zipf alone. Keep the exact written form (base), not the normalised lemma. Leave p (share of running text) on wordfreq, because coverage is about reading and TUBELEX is mostly speech. For words missing from TUBELEX use the +1 floor and raise bs. The equal weight is my starting guess; compare weights 0, 0.5 and 1.

**Correction by the checker.** Confirmed: -0.661 / -0.658 / -0.605 with learner ratings and 0.641 vs 0.522 with native familiarity; 14% synthetic speech in the Japanese sample; range robustly better over 11 datasets but equal for Japanese learners (R2 0.406 vs 0.409). In the combined model log frequency was also slightly better than range for Japanese (0.580 vs 0.576), so 'channels, not counts' is a small choice, not a finding for Japanese. The base form was best for familiarity and for R2 (0.424); lemma was much worse. The learner ratings came from 10 people at N1 or N2 level living in Japan about 17 years on average, for understanding in a sentence, so the result says little about beginners.

## difficulty-6: Separate 'will you know this word' from 'how long will it take to learn'. Predict learning cost from the person's own recent record, not from word difficulty.

**When.** Constant personal cost against cost rising with difficulty: a cheap comparison once the feed exists. Use the person's long-run median, not the last 20 words.

**Change.** In recommend.js, replace 'cost rises with difficulty and unknown kanji' by a default of cost_i = this person's running median of seconds (or clean reviews) to a 14-day stability, over the last 20-50 finished words, updated with time; for a new user use one constant. Allow a word multiplier exp(k * x_i) for unknown kanji or difficulty only if k is fitted from this app's own logs and beats k = 0. P(know) stays in the value side of the score. Log what is needed: date learning began, clean reviews (over 24 hours apart), and time to 14-day stability.

**Correction by the checker.** Correlations and shares confirmed (14.84%, 0.012 within learners, rho 0.557 / 0.412 / 0.269, up to 16.2%). But the same table contradicts the proposed default: the median of the last 20 finished words was WORSE than the person's overall median for two of three learners (error change -10.5% and about -30% against 0% and -9.6%) and better only than the poor pooled median for the third (-12.5%, still below the personal median). Use the person's long-run median, or a slow trend in days since start. A median over finished words is also biased towards easy words, because slow ones are still unfinished. The measure excludes the learning steps, where hard kanji may cost most.

## teach-1: Charge every new word its full future cost, not only the seconds it takes today. Then reviews, new words and level-finding compete fairly, and the feed slows down new words by itself when time is short.

**When.** Only the part that survives: rank new words by value divided by total expected seconds, including future reviews. Never use it to weigh reviews against new words.

**Change.** Score each candidate as expected gain divided by expected seconds, using the ratio of expectations. Review of word i at recall R: gain = p_i * [average recall over horizon H if reviewed now, minus the same if delayed by one day], seconds = R*t_pass + (1-R)*t_fail. New word: gain = p_i * (1-P_i) * average FSRS recall over H, plus information value; seconds = t_now + (1-P_i) * F_i, where F_i is the expected review seconds that word will cause over H under FSRS at retention 0.90 (precompute a small table by difficulty). Estimate t_pass and t_fail from the person's own medians, shrunk to defaults. Start with H = 90 days and report sensitivity for 30 and 365. Keep the choice greedy; no reinforcement learning. Note: the paper's own formula averages gain/cost for success and failure separately; the ratio of expectations is my correction, because it is the long-run rate.

**Correction by the checker.** Do not use this score to choose between reviews and new words. The two gains are in different units: a review is credited with now against one day later, a new word with its whole average recall over H. As written it produced 8,760 new words and 0 reviews in every one of my eight runs (H = 90 and 365, true decay 0.154, 0.35 and 0.6). Making both gains one-day differences still kept far fewer words than a threshold when forgetting was faster than FSRS assumes (1,477 to 1,659 against about 2,240 to 2,290). Use memory-1's rule for reviews. Keep only: F_i as the cost when ranking new words against each other, the ratio of expectations, and personal time medians. Evidence wording: 'about 40% more' is for OET 0.94 against the fixed schedule and OET 0.40; 'beat 0.98' rests on 16 people; Lindsey's 10.0% is against one-size-fits-all spacing with time matched, in one school course.

## extra-4: Keep plain text coverage as the main value of a word for beginners. The proposed bonuses for words that children know and for rare, telling words are not supported at small vocabulary sizes.

**When.** Test the user's ideas about what a word is worth, with plain frequency as the default for beginners. The recommender comes after the estimator.

**Change.** Default value_i = p_i * (1 - P_i). As rivals only: p^a with a = 0.8 and 0.6, -p*log(p), and a bonus for school words (x.g). Do not switch any on before about 2,000 known words. If one is used later, blend it in smoothly: a = 1 up to 2,000 known words, falling linearly to the tested value at 6,000. Score every rule on two outcomes: running text covered, and the share of held-out real sentences in which at most one content word is unknown.

## extra-5: Give the word count a real top end. Our 22,000 words are too few for strong readers, so add a sample of rarer words, each standing for several, and say 'more than' when the ceiling is reached.

**When.** The wording 'more than 20,000' is easy and should be in the first version. The weighted tail needs new word data.

**Change.** Extend the pool for level finding only: divide words beyond the present pool into rarity bands and take a random sample from each band. Word i in a band carries weight m_i = words in the band / words sampled (1 for all present words). Known = sum of m_i * P_i, and its variance uses m_i^2 * P_i * (1 - P_i) plus the shared part. Extra words need a definition and are taught only on request. Until this exists: if more than 95% of the pool is estimated known, show '2万語以上' (the lower end of the range, rounded down) instead of a point estimate. Limit how often tail words appear for people below the top bands.

## population-4: Instead of one hand-set model of the learner, run six to twelve versions with different settings and let each person's answers decide how much each counts. This gives the main benefit of a trained network without training one.

**When.** Three or four different settings weighted by the answers, not twelve. Worth trying only if one tuned setting leaves some learner types badly served. The 'open' competitor can try it at once.

**Change.** Choose M = 6 to 12 settings z_m = (s_slope, s_kanji, s_read, s_origin, lapse, spread of theta) covering the plausible range, including one with no kanji terms and one with lapse about 0.08. Each gets its own Laplace fit. Weight w_m proportional to prior_m * exp(L_m), where L_m = log p(y|f_hat) - 1/2 f_hat' K^-1 f_hat - 1/2 log|B| (Rasmussen and Williams eq. 3.32). Predictions are p_i = sum_m w_m p_i,m, and intervals come from sampling m first. To stop premature certainty, temper the evidence with exp(0.5 to 0.8 * L_m) and keep w_m >= 0.02. Choice of the next card uses the two or three heaviest versions only. Past about 150 answers, refresh the weights every 5 to 10 cards.

**Correction by the checker.** Check one mathematical condition first: with a wrong-tap rate the likelihood is no longer log-concave, so the weights W can be negative and B = I + W^(1/2) K W^(1/2) may not exist. Use the expected information for W, or a safe fallback, before trusting log|B|. Start with 3 or 4 settings, not 12, and include the plain single-curve model. Present the averaging paper only as an analogy: it is regression on synthetic data. Tempering 0.5 to 0.8 and the 0.02 floor are guesses to tune.

## memory-3: Keep one running number per person: are they doing better or worse than predicted lately? Add it to displayed recall and to the live count of known words. Never use it to set a long interval.

**When.** A small per-person correction to the live number. Compare it with a directly estimated offset. Useful only after some hundred reviews.

**Change.** After each review of a taught word with outcome y (1 or 0) and prediction p: e = (1-a)*e + a*(y-p), starting at 0. Shown recall = sigmoid(logit(p) + g*e). Slow version for the live known-words number: a = 0.02, g = 2, with e updated only when a new study day starts. Fast version for choosing the next few cards and easing off after a bad stretch: a = 0.08, g = 4. Cap the shift at about +-1 logit until there are 100 reviews (my choice, not from the source). Always update e from the raw FSRS prediction. nextMemory and idealInterval stay untouched.

**Correction by the checker.** Expect only partial correction. With a constant true shift of -1 logit, my small simulation shows the slow version (a = 0.02, g = 2) applies about -0.28 and the fast one (a = 0.08, g = 4) about -0.53. For an honest known-words number, estimate a per-person logit offset directly (with shrinkage to 0) and compare it with this formula. Add: with default FSRS-7 parameters, a correction limited to scheduling-time information kept about 32 to 35% of the boosted-tree gain; the 13% figure is for per-user trained parameters, which new users will not have. The offset is learned on due cards, so applying it to all taught words is an extrapolation.

## select-5: Logging the probability of each choice allows an unbiased correction, but only if the choice is a real lottery. Make about every fourth card such a draw over all untested words and log its odds.

**When.** Only the comparison of 1 in 12, 1 in 6 and 1 in 4 evidence cards during teaching. Leave out the correction machinery.

**Change.** On an evidence card draw word i from q_t(i) = eps/|U_t| + (1-eps) * sqrt(p_i(1-p_i)) / sum_U sqrt(p_j(1-p_j)), eps about 0.1-0.5, and store q_t(i), p_i, sum_U p_j and the draw rule version. phi_t = known so far + sum_U p_j + (z_i - p_i)/q_t(i). This is unbiased when q_t(j) > 0 for every untested word and q_t is the probability actually used after removing asked words. Var(phi_t) = sum_U r_j^2/q_t(j) - (sum_U r_j)^2, r_j = z_j - p_j. Combine as K = sum c_t phi_t / sum c_t with c_t fixed before the answer (for example 1/predicted variance); Var = sum c_t^2 Var(phi_t) / (sum c_t)^2. Rules that forbid a word (look-alikes) make its q zero, so count those words: the bias is at most their number. Non-evidence cards still feed the likelihood but no phi_t.

**Correction by the checker.** phi_t and its variance are correct (checked numerically). But the weighted average with c_t = 1/predicted variance is only approximately unbiased, since the weights depend on earlier answers. The FAQ result (up to 5 times fewer questions) needs 2,200 earlier fully observed models and 240 to 3,000 questions, uses sampling with replacement, and shrinks to a small edge with little history. In the author's own runs the lottery was no better than uniform random or variance-reducing cards (3.9 to 4.1 points at 240). My check on an artificial person gave nearly the same variance for lottery and uniform draws (sd 711 vs 737 on 2,000 words).

## population-6: Replace the fully random card (1 in 12) by a random card drawn from words the person has a real chance of either knowing or missing, with the exact probability recorded. Keep only a very few truly random ones as a model check.

**When.** Decide the random-card rule by comparing uniform, centred and none, with misses for beginners as a cost.

**Change.** Probe rule: about 1 in 25 cards, not before card 5, never two in a row. Draw word i with probability q_i proportional to p_i(1 - p_i) * bs_i^2 + eps, where p_i is the current P(know) and eps is small so that every word stays possible. Log q_i. Add a uniformly random card about 1 in 100, with a cap so that a beginner sees very few. Use the uniform cards to plot predicted against observed, not to set difficulties.

**Correction by the checker.** Treat this as a proposed change to requirement 6 and compare three versions in the benchmark: uniform 1 in 12, this rule, and none. Keep a small uniform share as the only model-free check, but expect it to be weak: 1 in 100 gives about 10 cards per 1,000. The toy-run differences (0.236, 0.209, 0.214, single runs) do not show that probes are useless; if anything random cards helped. In the exam study the 5 to 10% gain is for the most realistic of four cases; the theoretical gain was larger (13 to 43%).

## select-6: Do not pay for ranges that are valid at every glance. Smooth the display, and measure how often the range is ever wrong during a run.

**When.** A calm display belongs to the interface. The every-checkpoint hit rate is easy to add to the reports.

**Change.** Keep the ordinary 90% range from select-2. Add to the benchmark: the share of learners for whom the range holds the truth at every checkpoint from 20 cards on. Show the number once the range is narrow enough, rounded coarsely, and move it only when the new estimate differs by more than about a quarter of the range width or at the end of a day. Wording: about 9 in 10 people with your answers are inside this range, not a promise about every moment.

**Correction by the checker.** I recomputed the any-time interval independently: 1.44, 1.73 and 2.02 times the ordinary width at 5, 60 and 1,000 random answers, as stated. The raw every-checkpoint rate of 42-63% is confirmed. 'About 9 in 10 people with your answers are inside this range' is too strong, because coverage was checked only on simulated learners; say it is an estimate and show the range.

## select-4: Treat the one-in-twelve random card as a slow spot check of the model. It is an alarm and a small correction after several hundred cards, never a fix in the first session.

**When.** Log the sums needed for the model check. The alarm is weak even after 1,000 cards, and mixing it into the estimate gave no gain with the better model.

**Change.** Before each random card at step t, with untested words U_t, store p_j for all j in U_t (only the sum is needed) and p of the drawn word. phi_t = (known answers so far) + sum_{j in U_t} p_j + |U_t| * (z_t - p_t). Each phi_t is an unbiased estimate of K, the number of words the person would call known on first sight, whatever the model says, if words not yet asked stay unchanged. Audit estimate K_A = mean of phi_t over m random cards. Var(phi_t) = |U_t|^2 * population variance of (z - p) over U_t, so sd(K_A)/N is about sqrt(mean p(1-p) / m), about sqrt(0.10/m): 14 points at 60 cards (m=5), 7 at 240 (m=20), 3.5 at 1,000 (m=83). Blend: K_B = K_M + k*(K_A - K_M), k = (s^2 + tau^2)/(s^2 + tau^2 + V_A), with tau from select-2 and V_A computed from the model's p(1-p), not from the spread of the few random answers. Raise an internal flag when |K_A - K_M| > 2*sqrt(V_A + s^2 + tau^2). Do not show K_A.

**Correction by the checker.** The formula is unbiased and the standard errors are right (14 / 7 / 3.5 points for 5 / 20 / 83 random cards); I checked both by hand and by a small run. Conditions: the card must be drawn evenly from ALL untested words, so look-alike rules, hidden words ('もう出さない') and any redraw break it. The blend helps only the weaker model (4.84 to 3.28 at 480 cards); with the better model there is no gain (3.50 to 3.32 at 480, 2.28 to 2.31 at 1,000), and the blended ranges covered only 80-91% in most cells. The alarm threshold is about 8 to 9 points even at 1,000 cards, so it will catch an 8-point error only about half the time.

## estimate-7: Let old answers lose weight by a simple drift rule, and only as fast as the data justify.

**When.** Old answers must lose some weight, but it cannot show in a first session. Test at 200 and 1,000 cards with learners who improve outside the app.

**Change.** Treat general ability as a slow random walk: variance grows by g^2 per day. Practical form for an answer dt days old: multiply its logit by a = 1 / sqrt(1 + pi * g^2 * dt / 8). Use days, not cards, and no decay within a day. Start with g^2 equal to 0.25 logit^2 per year. Apply it to ability and broad traits only; per-kanji and per-word evidence keeps a permanent floor. Reviews of taught words never enter.

**Correction by the checker.** Wilson's drift values (gamma squared 0.01, 0, 100) and AUC 0.8166 to 0.8189 confirmed. The paper uses the normal-curve link with weight (1 + gamma^2 * dt)^(-1/2); adding pi/8 is the right translation to the logistic. It is an approximation that treats past answers as independent given the present state. Simple discounting multiplies the logit; it does not model growth, so for a person who is improving the estimate still lags. Add an optional small upward trend only if simulation supports it.

## teach-7: Keep look-alikes and same-topic words a few cards apart, but drop the rule against teaching them on the same day.

**When.** A short gap between look-alikes costs almost nothing. The evidence is about meaning groups, not kanji shapes.

**Change.** In the similarity step, apply a soft penalty that fades with distance: score * (1 - s * exp(-d/6)), where d is cards since the similar card and s is about 0.5 for the same topic, 0.7 for the same kanji and 0.9 for near-identical shapes or readings. Hard rule only for the strongest look-alikes: at least 5 cards apart. Remove 'avoid same-kanji words introduced on the same day' from the recommender. Log, for each miss, the similar words seen in the previous 20 cards. Weights are guesses.

**Correction by the checker.** Use one simple rule first: a short minimum gap for look-alikes and same-kanji words, and a mild penalty for the same topic. The formula 1 - s*exp(-d/6) and its three weights are guesses, so do not present them as evidence-based. It must also work with negative scores (a multiplied penalty would raise them). Mention that the second study was incidental learning from a video with 12 target words. Removing the same-day kanji rule is reasonable but has no direct evidence either way.

## teach-4: Keep asking before teaching, but because it finds words already known, not because a wrong guess helps memory. Give people time with the answer after a miss.

**When.** Agrees with the design (ask first, never schedule known words, no memory bonus for guessing). Little to build; leave out the re-asking.

**Change.** (1) First-time 読めた: do not schedule, as planned, but re-ask about 1 in 50 of these after 14 or more days to measure false claims. (2) Never require a guess: 読めなかった is allowed at once. (3) After a miss that enters learning, do not advance automatically, and log time spent on the answer side. (4) In simulation and FSRS, give no memory bonus for having guessed first; treat the first miss as a first study. (5) Never tell users that guessing wrong improves memory. The 1 in 50 rate and 14 days are my guesses.

**Correction by the checker.** Say that the cued-recall loss was found in one of five experiments (Basque nouns, mixed order, tested minutes later); the other experiments with a cued-recall test found no significant difference. The meta-analysis is about prequestions for texts and lectures and excluded paired associates by design. For meaning-bearing kanji words the effect is unknown, since other studies find a benefit for related pairs. Set the re-ask rate by how many answers are needed, since 1 in 50 gives very few checks for one person.

## memory-7: Keep two buttons. The loss is small, so spend no effort recovering hidden grades; make sure the two-grade path is what gets fitted and tested.

**When.** Confirms two buttons. The one task is a test with grades merged to pass and miss, since no published figure covers new users with two buttons.

**Change.** No new buttons. In the fit, collapse every pass to Good and freeze the Hard and Easy parameters (FSRS-6: w1, w3, w15, w16; FSRS-7: w1, w3, w13, w14, w21, w22). Default simulated learners should press only Again and Good. Evaluate with collapsed grades, since published defaults treat Good as one of three kinds of pass.

**Correction by the checker.** The benchmark's 0.3509 is FSRS-6 trained per user on merged grades. No published figure shows FSRS-6 or FSRS-7 with default parameters on merged grades, which is our real new-user case, so the test with collapsed grades is needed, not optional.

## memory-5: Let shared kanji and readings inform the guess about words not yet taught, but never postpone or strengthen the review of a different word because a relative was reviewed.

**When.** Independent FSRS states are the default anyway. Its random-neighbour and days-elapsed controls belong in the replay.

**Change.** Keep each taught word's FSRS state independent. Shared kanji and reading terms stay only in the estimator's covariance for untaught words. When testing those terms, add two controls: neighbours replaced by random words answered in the same period, and a single 'days since starting' or 'answers so far' feature. Keep a similarity term only if it beats both. For the first interval of a newly missed word, allow a small shift by P(know) just before the card, off by default.

**Correction by the checker.** State the KAR3L result as: adding retrieved cards left AUC on already studied cards at 0.864 and raised it on unseen cards from 0.776 to 0.786; calibration on seen cards improved slightly (0.098 to 0.091). Duolingo's 12.0% is for any activity against the model with word features (a relative change). The cold-start paper found item difficulty more useful than learner ability, in simulation on about 140,000 learners. Mark the first-interval shift by P(know) as untested and leave it off.

## difficulty-7: Check difficulty scores and simulated learners against real people's answers, not only against our own simulator.

**When.** Checks against other real data help, but the Anki replay and select-7 are closer to our task.

**Change.** Add a private script (results as aggregates, data never bundled) that reports for each candidate b: (1) correlation with MultiLS-Japanese mean ratings, plus log loss on each of the 10 raters after setting one threshold per rater; (2) correlation with JALEX accuracy and with WLSP 'know' ratings; (3) the origin gaps by first language against Matsushita's logits; (4) the Anki replay. Also use JALEX raw answers (about 1,650 people, about 151 words each) to estimate how much answers vary by word, by person and beyond both, and set the noise in learners.js from that. Any download needs the user's approval, and the gated files need a login.

**Correction by the checker.** Dataset figures confirmed: JALEX 5,736 words, 1,652 natives, about 43 per word, mean age 51; MultiLS 10 raters; r = 0.868 applies to secondary pupils, and only 0.72 to primary pupils. Two limits are understated: every JALEX participant scored above 75% on a speeded word or non-word task, so it cannot set the noise of learners who know few words; and the ratings in MultiLS are from advanced learners with a sentence. Do not derive the noise in learners.js from JALEX.

## estimate-8: Allow the knowledge curve to fall at a different rate on the easy side and the hard side.

**When.** Separate slopes for easy and hard words have no direct evidence. Try last, with a fixed knot, only if ranges are poor for textbook or near-native learners.

**Change.** Replace the single slope term by two weakly informed ones: s_lo^2 * lo(i) * lo(j) + s_hi^2 * hi(i) * hi(j), with lo = min(bc - c, 0), hi = max(bc - c, 0) and c a fixed knot at the current median ability estimate, moved rarely. Keep s_lo and s_hi small (0.2 to 0.3 per unit of bc) and constrain the curve to stay decreasing. Refit the knot at most a few times so that the estimate stays calm.

**Correction by the checker.** The AUC figures are real (0.82 vs 0.66, 2,000 respondents, 40 items), but they concern the shape of each ITEM's response curve in a narcissism questionnaire where agreement can go in either direction. They say nothing about the shape of one learner's curve over word difficulty, so they should not count as support. The covariance form is valid if the knot is fixed; moving the knot with the data changes the prior between answers and can make the estimate jump.

## Must wait for real users

- estimate-4 and population-1: learning word difficulties from many people. For now write calibrate() as a tested pure function that changes almost nothing with one user. Hold the mean of b, not its spread. Hundreds of people are needed before it can help.
- population-7: hidden learner groups in shared difficulties. Needs several hundred users. Until then the personal traits of estimate-2 cover it.
- extra-3: how generous self-grading is. The user alone can do a 60 to 100 word check, if they want to; defaults for others need more people.
- extra-1 and extra-2, sizes only: how often people guess from our sentences, and how much a new sentence lowers success. A few hundred logged answers from one person give a first idea.
- population-2, the comparison part: estimating from logs which card would have been better needs hundreds of consenting users.
- memory-6, the memory part: whether a slow 読めた predicts a later miss. Check first in the private Anki copy; decide for the app only with its own reveal times.
- Kanji-reading transfer (from teach-8 and memory-5): whether learning one word makes another with the same kanji reading easier. Needs long logs.
- Stubborn words (DESIGN.md 'What a word is worth', item 4): I found no direct experiment comparing parking, extra help and carrying on. A simulation would only return its own assumption.

## Benchmark changes asked for

- Sentence guessing. Add public learners who say 読めた for a share of unknown words, 0, 5, 10 and 20%, varying by word and sentence. Decide in writing that such answers do NOT count as known. Today near-miss claims (overclaim, partial claims) are part of the truth, so this cost is invisible. The judge should add a hidden version to the held-out set.
- Let candidates be told what was shown: an optional third argument, answer(index, known, info), with info = { sentenceClass, purpose, day }. Old candidates must still run. Report results with and without it.
- Feed mode. After 20 cards of the candidate's own choice, the harness picks words by usefulness with predicted P from 0.2 to 0.6, plus a set share of evidence cards. Score signed bias, count error, frontier log loss and interval hit rate at 60, 240 and 1,000 cards. Keep it out of the current composite, whose weights were fixed beforehand, and report it beside the composite as a requirement: mean bias under 2 points.
- Learners not built from kanji: personal quirks random per word, or by topic only. Report every kanji and reading ablation separately for learners built from kanji and learners that are not.
- Fixed ablations for every candidate: kanji and reading terms none / always / late (after 150 answers); personal traits on / off; each trait removed; bs at 0.45, 0.7, 1.0 and 1.3 times sd(b); one extra-doubt term on / off.
- Extra baselines: a one-ability model with bs integrated and a small error rate (the present Rasch baseline treats b as exact, so it is too easy to beat); and random and nearest-50/50 question choice inside each candidate's own model. The single-ranking logistic curve that DESIGN.md requires must be there too; none of the names in tools/bench/baselines says that it is this one.
- The x columns are not in words.json yet and neither the word check nor the learners know them. Add them, run every candidate with and without, and state the source of each simulated learner's difficulty so that x is not rewarded because the simulator was built from it.
- Tuning bs and tau on simulated learners is circular, because their noise levels were invented. Tune on some learner types, check on types left out, and let the judge alone confirm bs on the Anki replay. If the user approves the download, add the replay of 15 real people with 12,000 words each (select-7).
- Replay controls: neighbours replaced by random words first seen within 30 days, and a model that knows only the date. A similarity gain counts only if it beats both.
- Intervals: report hit rates per learner type at 40, 60, 240 and 1,000 cards, the share of learners whose range holds the truth at every checkpoint, and signed bias, not only the average hit rate.
- Long runs with change: learners who gain 0 to 3,000 words a year outside the app, to test drift, and old random cards.
- Feed simulation (90 and 365 days, minutes fixed instead of cards): one table of feeds against at least five true memories: FSRS-6, FSRS-6 with faster tails (0.35 and 0.6), FSRS-7, SBD, and a half-life model from another family. Choose by worst loss relative to the best feed in that row, and never cite the row the feed itself uses.
- In the feed simulation, let success drop when the sentence is new (0, 5 and 10 points), and judge what is kept on the bare word, not on the practised sentence.
- Strong simple rivals for feeds: test first, then frequency order with due reviews first; threshold rules at 0.75, 0.80, 0.85 and 0.90; highest recall first in a backlog; fixed 5, 10 and 20 new words a day. Report words and coverage per hour, with and without learners who quit in the first 10 cards.
- Value of a word: score coverage and also the share of held-out real sentences with at most one unknown content word, for learners starting at 500, 3,000 and 10,000 words.
- Top end: near-native learners drawn from a list larger than the pool, to see whether a candidate reports a false precise number at the ceiling.
- Beginner cost of random cards: report misses in the first 40 cards under each random-card rule.
- Accept a change only if the paired 90% range excludes zero with at least 24 learners per type, since 8 per type fix a hit rate only to about 10 points.

## Papers

### estimate

- [Word Discriminations for Vocabulary Inventory Prediction](https://aclanthology.org/2021.ranlp-1.134.pdf), Robertson 2021 (RANLP)
- [Mining Words in the Minds of Second Language Learners for Learner-specific Word Difficulty](https://www.jstage.jst.go.jp/article/ipsjjip/26/0/26_267/_article), Ehara, Sato, Oiwa, Nakagawa 2018 (J. Information Processing 26)
- [Formalizing Word Sampling for Vocabulary Prediction as Graph-based Active Learning](https://mirror.aclweb.org/emnlp2014/papers/pdf/EMNLP2014143.pdf), Ehara, Miyao, Oiwa, Sato, Nakagawa 2014 (EMNLP)
- [Predicting learner knowledge of individual words using machine learning](https://aclanthology.org/W19-6301.pdf), Avdiu, Bui, Klimcikova 2019 (NLP4CALL)
- [Predicting Personalized Vocabulary Learning Burden from Intralexical and Interlexical Factors](https://aclanthology.org/2026.nlp4call-1.12.pdf), Diachenko and McCrae 2026 (NLP4CALL)
- [Back to the Basics: Bayesian extensions of IRT outperform neural networks for proficiency estimation](https://arxiv.org/abs/1604.02336), Wilson, Karklin, Han, Ekanadham 2016 (EDM)
- [How Deep is Knowledge Tracing?](https://arxiv.org/abs/1604.02416), Khajah, Lindsey, Mozer 2016 (EDM)
- [GPIRT: A Gaussian Process Model for Item Response Theory](http://proceedings.mlr.press/v124/duck-mayr20a/duck-mayr20a.pdf), Duck-Mayr, Garnett, Montgomery 2020 (UAI)
- [Optimizing scoring formulas for yes/no vocabulary tests with linear models](https://teval.jalt.org/sites/default/files/SRB-16-2-Stubbe-Stewart.pdf), Stubbe and Stewart 2012 (Shiken Research Bulletin 16.2)
- [Do Very Advanced Users of English Accurately Assess Their Own Lexical Knowledge?](https://rikkyo.repo.nii.ac.jp/record/15451/files/AA11599551_38_03.pdf), Garside (Rikkyo University bulletin; year not stated in the text read)
- [Examining the Validity of the LexTALE Test for Japanese College Students](https://kansai-u.repo.nii.ac.jp/record/17312/files/KU-0020-20200630-01.pdf), Nakata, Tamura, Aubrey 2020 (Journal of Asia TEFL)
- [小・中・高校生の語彙数調査および単語親密度との関係分析](https://anlp.jp/proceedings/annual_meeting/2020/pdf_dir/E1-3.pdf), Fujita, Kobayashi, Yamada, Sugawara, Arai, Arai 2020 (ANLP)
- [コーパス統計量と読解能力値に基づいた単語の既知率の予測](https://anlp.jp/proceedings/annual_meeting/2021/pdf_dir/E4-4.pdf), Aihara, Ishikawa, Fujita, Arai, Matsuzaki 2021 (ANLP)
- [BERT-IRT: Accelerating Item Piloting with BERT Embeddings and Explainable IRT Models](https://aclanthology.org/2024.bea-1.35.pdf), Yancey, Runge, LaFlair, Mulcaire 2024 (BEA)
- [Survey of Computerized Adaptive Testing: A Machine Learning Perspective](https://arxiv.org/abs/2404.00712), arXiv 2404.00712 (2024)
- [A Semantics-based Model for Predicting Children's Vocabulary](https://par.nsf.gov/servlets/purl/10108262), Grover, Park, Breazeal (MIT; year not stated in the text read)
- [Quantifying the Role of Vocabulary Knowledge in Predicting Future Word Learning](https://home.cs.colorado.edu/~mozer/Research/Selected%20Publications/reprints/BeckageMozerColunga2020.pdf), Beckage, Mozer, Colunga 2020 (IEEE TCDS)
- [No Meaning Left Unlearned: Predicting Learners' Knowledge of Atypical Meanings of Words](https://educationaldatamining.org/edm2022/proceedings/2022.EDM-short-papers.50/2022.EDM-short-papers.50.pdf), Ehara 2022 (EDM)
- [SPALEX: A Spanish Lexical Decision Database From a Massive Online Data Collection](https://www.frontiersin.org/articles/10.3389/fpsyg.2018.02156/full), Aguasvivas et al. 2018 (Frontiers in Psychology)
- [Pedagogical Word Recommendation](https://arxiv.org/abs/2112.13808), Shin and Park 2021 (arXiv 2112.13808)
- [Predicting and Compensating for Lexicon Access Errors](https://eltimster.github.io/www/pubs/iui2011.pdf), Yencken and Baldwin 2011 (IUI)
- [Cold Start Problem: An Experimental Study of Knowledge Tracing Models with New Students](https://arxiv.org/abs/2505.21517), Bhattacharjee and Wayllace 2025 (arXiv 2505.21517)
- [Differential item function and adaptive tests of early language (slides on Kachergis et al. 2022)](https://psychometrics-workshop.github.io/slides/Kachergis-DIF-CAT-CDI.pdf), Kachergis 2024 slides
- [Using Confidence Intervals to Determine Adequate Item Sample Sizes for Vocabulary Tests](https://lup.lub.lu.se/record/ee7facac-c682-4041-b4ec-0e5083f99fa1), Gyllstad, McLean, Stewart 2021 (Language Testing)

### select

- [Efficient Evaluation of LLM Performance with Statistical Guarantees (Factorized Active Querying)](https://arxiv.org/html/2601.20251v2), Wu, Nair, Candes 2026
- [Efficient Sequential Evaluation of Large Language Models](https://arxiv.org/html/2607.17409), 2026 (arXiv 2607.17409, marked as a preliminary version)
- [Bayesian Optimal Active Search and Surveying](https://arxiv.org/abs/1206.6406), Garnett, Krishnamurthy, Xiong, Schneider, Mann 2012
- [Prediction-Oriented Bayesian Active Learning (EPIG)](https://arxiv.org/html/2304.08151), Bickford Smith et al. 2023
- [Word Discriminations for Vocabulary Inventory Prediction](https://aclanthology.org/2021.ranlp-1.134/), Robertson 2021
- [Active Statistical Inference](https://arxiv.org/html/2403.03208), Zrnic, Candes 2024
- [Risk-limiting Financial Audits via Weighted Sampling without Replacement](https://arxiv.org/html/2305.06884), Shekhar, Xu, Lipton, Liang, Ramdas 2023
- [On Statistical Bias in Active Learning: How and When to Fix It](https://arxiv.org/html/2101.11665), Farquhar, Gal, Rainforth 2021
- [Active Testing: Sample-Efficient Model Evaluation](https://arxiv.org/html/2103.05331), Kossen, Farquhar, Gal, Rainforth 2021
- [Active Surrogate Estimators](https://arxiv.org/html/2202.06881), Kossen, Farquhar, Gal, Rainforth 2022
- [Characterizing the robustness of Bayesian adaptive experimental designs to active learning bias](https://arxiv.org/html/2205.13698), Sloman, Oppenheimer, Broomell, Shalizi 2022
- [Representative, Informative, and De-Amplifying: Requirements for Robust Bayesian Active Learning under Model Misspecification](https://arxiv.org/html/2506.07805v2), Tang, Sloman, Kaski 2025/2026
- [Confidence sequences for sampling without replacement](https://arxiv.org/html/2006.04347), Waudby-Smith, Ramdas 2020
- [Estimating means of bounded random variables by betting](https://arxiv.org/html/2010.09686), Waudby-Smith, Ramdas 2020/2024
- [No Free Lunch: Non-Asymptotic Analysis of Prediction-Powered Inference](https://arxiv.org/html/2505.20178), Mani, Xu, Lipton, Oberst 2025
- [ALINE: Joint Amortization for Bayesian Inference and Active Data Acquisition](https://arxiv.org/html/2506.07259v2), Huang, Wen, Bharti, Kaski, Acerbi 2025
- [Deep Adaptive Design](https://arxiv.org/html/2103.02438), Foster, Ivanova, Malik, Rainforth 2021
- [TallVocabL2Fi: A Tall Dataset of 15 Finnish L2 Learners' Vocabulary](https://aclanthology.org/2022.lrec-1.685/), Robertson, Chang, Soyrinki 2022
- [Ignorable and informative designs in survey sampling inference](https://www.stat.cmu.edu/~brian/905-2008/papers/SugdenSmith-Biometrika-1984.pdf), Sugden, Smith 1984
- [Anytime-valid, Bayes-assisted, Prediction-Powered Inference](https://arxiv.org/html/2505.18000v2), Kilian, Cortinovis, Caron 2025
- [Bayesian Active Learning for Classification and Preference Learning (BALD)](https://arxiv.org/html/1112.5745), Houlsby, Huszar, Ghahramani, Lengyel 2011
- [Modern Bayesian Experimental Design](https://arxiv.org/html/2302.14545), Rainforth, Foster, Ivanova, Bickford Smith 2023
- [A Gentle Introduction to Conformal Prediction](https://arxiv.org/html/2107.07511), Angelopoulos, Bates 2021

### difficulty

- [A Japanese Dataset and Efficient Multilingual LLM-Based Methods for Lexical Simplification and Lexical Complexity Prediction](https://doi.org/10.5715/jnlp.32.1129), Nohejl, Hayakawa, Ide, Watanabe 2025 (J. Natural Language Processing 32(4))
- [Beyond Film Subtitles: Is YouTube the Best Approximation of Spoken Vocabulary? (TUBELEX)](https://arxiv.org/html/2410.03240), Nohejl et al. 2025 (COLING; arXiv 2410.03240)
- [Dispersion Measures as Predictors of Lexical Decision Time, Word Familiarity, and Lexical Complexity](https://arxiv.org/html/2501.06536v1), Nohejl, Watanabe 2025 (arXiv 2501.06536)
- [Difficult for Whom? A Study of Japanese Lexical Complexity](https://arxiv.org/html/2410.18567), Nohejl, Hayakawa, Ide, Watanabe 2024 (TSAR; arXiv 2410.18567)
- [Japanese Lexical Complexity for Non-Native Readers: A New Dataset (JaLeCoN)](https://ar5iv.labs.arxiv.org/html/2306.17399), Ide, Mita, Nohejl, Ouchi, Watanabe 2023 (arXiv 2306.17399)
- [第二言語としての日本語語彙量と漢字力 (Vocabulary Size and Kanji Knowledge of Japanese as a Second Language)](https://www.jstage.jst.go.jp/article/nihongokyoiku/178/0/178_139/_article/-char/en), Matsushita, Sato, Sasao, Tajima, Hashimoto 2021 (日本語教育 178)
- [Phonological processing of Japanese Kanji word by L1-Chinese learners of Japanese: verification of consistency and frequency effects](https://doi.org/10.1017/S0142716425000128), Kang, Saito 2025 (Applied Psycholinguistics 46, e16)
- [児童・生徒の常用漢字の習得 (Acquisition of Joyo Kanji by School Children), NINJAL Report 95](https://repository.ninjal.ac.jp/record/1292/files/kkrep_095.pdf), National Language Research Institute 1988
- [Predicting Personalized Vocabulary Learning Burden from Intralexical and Interlexical Factors](https://aclanthology.org/2026.nlp4call-1.12.pdf), Diachenko, McCrae 2026 (NLP4CALL)
- [What Makes Vocabulary Difficult? Findings of the BEA 2026 shared task on vocabulary difficulty prediction for English learners](https://aclanthology.org/2026.bea-1.65.pdf), Felice, Skidmore 2026 (BEA)
- [Sakura at BEA 2026 Shared Task 1: What Makes Vocabulary Difficult?](https://arxiv.org/html/2605.14257), Nohejl et al. 2026 (arXiv 2605.14257)
- [Updating the German Psycholinguistic Word Toolbox with AI-Generated Estimates of Concreteness, Valence, Arousal, Age of Acquisition, and Familiarity](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12785658/), Brysbaert and colleagues 2026 (J. of Cognition; doi 10.5334/joc.482)
- [Crowdsourced and AI-generated age-of-acquisition (AoA) norms for vocabulary in print: Extending the Kuperman et al. (2012) norms](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12500800/), 2025 (Behavior Research Methods, doi 10.3758/s13428-025-02843-8; authors not noted)
- [JALEX: Japanese version of lexical decision database](https://www.frontiersin.org/journals/language-sciences/articles/10.3389/flang.2024.1506509/xml), Ota, Mochizuki 2025 (Frontiers in Language Sciences)
- [Collection of age of acquisition ratings for over 5,000 Japanese words](https://doi.org/10.3389/flang.2025.1605224), Mochizuki, Ota 2025 (Frontiers in Language Sciences)
- [Clarifying the Role of Psychological Factors in Language Acquisition: A Psycholinguistic Lexical Ratings Dataset](https://aclanthology.org/2026.cas-1.5.pdf), Zheng 2026 (CAS workshop at LREC)
- [Word Complexity Estimation for Japanese Lexical Simplification](https://aclanthology.org/2020.lrec-1.381.pdf), Nishihara, Kajiwara 2020 (LREC)
- [Word Familiarity Rate Estimation Using a Bayesian Linear Mixed Model](https://aclanthology.org/D19-5902.pdf), Asahara 2019
- [Word Familiarity and Frequency](https://ar5iv.labs.arxiv.org/html/1806.03431), Tanaka-Ishii, Terada 2011 (arXiv 1806.03431)
- [小学生から高校生に対する語彙数調査と単語親密度との関係分析](https://anlp.jp/proceedings/annual_meeting/2020/pdf_dir/E1-3.pdf), Fujita et al. 2020 (言語処理学会 E1-3)
- [Moving beyond word frequency based on tally counting: AI-generated familiarity estimates of words and phrases](https://doi.org/10.3758/s13428-024-02561-7), Brysbaert, Martínez, Reviriego 2025 (Behavior Research Methods)

### memory

- [SRS Benchmark: README, result tables, FSRS-7 source, pull requests 334, 335, 355, 360 and issues 311, 313, 350, 353, 357, 365, 366](https://github.com/open-spaced-repetition/srs-benchmark), Open Spaced Repetition contributors, 2024-2026
- [The Algorithm (FSRS-7 and FSRS-6 formulas)](https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm), Open Spaced Repetition wiki, 2026
- [fsrs-rs v7.0.0 release and pull request 463 (Align FSRS-7 training with srs-benchmark)](https://github.com/open-spaced-repetition/fsrs-rs/releases/tag/v7.0.0), Open Spaced Repetition, 2026
- [Interpretable Memory Models for Spaced Repetition (SBD)](https://arxiv.org/abs/2610.10548), Schill, 2026
- [MaiMemo Memory Algorithm Experiment 2025, Preliminary Report](https://memodocs.maimemo.com/docs/2025_experiment), MaiMemo team, 2025
- [Predicting Personalized Vocabulary Learning Burden from Intralexical and Interlexical Factors](https://aclanthology.org/2026.nlp4call-1.12.pdf), Diachenko and McCrae, 2026 (NLP4CALL)
- [KAR3L: Knowledge-Aware Retrieval and Representations aid Retention and Learning in Students](https://arxiv.org/abs/2402.12291), Shu et al., 2024
- [A Trainable Spaced Repetition Model for Language Learning (half-life regression)](https://aclanthology.org/P16-1174/), Settles and Meeder, 2016
- [Optimizing practice scheduling requires quantitative tracking of individual item performance](https://www.nature.com/articles/s41539-020-00074-4), Eglington and Pavlik, 2020
- [Unbounded Human Learning: Optimal Scheduling for Spaced Repetition](https://arxiv.org/abs/1602.07032), Reddy, Labutov, Banerjee and Joachims, 2016
- [The Predictiveness of PFA is Improved by Incorporating the Learner's Correct Response Time Fluctuation](https://educationaldatamining.org/EDM2023/proceedings/2023.EDM-short-papers.22/index.html), EDM 2023 short paper 22 (authors not noted)
- [An adaptive fact-learning study of rate of forgetting, working memory and general ability (exact title not transcribed)](https://www.frontiersin.org/articles/10.3389/feduc.2018.00112/full), Sense et al., 2018 (Frontiers in Education)
- [Large-scale evaluation of cold-start mitigation in adaptive fact learning: Knowing what matters more than knowing who](https://link.springer.com/article/10.1007/s11257-024-09401-5), van der Velde, Sense, Borst and van Rijn, 2024
- [DAS3H: Modeling Student Learning and Forgetting for Optimally Scheduling Distributed Practice of Skills](https://arxiv.org/abs/1905.06873), Choffin, Popineau, Bourda and Vie, 2019
- [Large-scale randomized experiments reveals that machine learning-based instruction helps people memorize more effectively](https://www.nature.com/articles/s41539-021-00105-8), Upadhyay, Lancashire, Moser and Gomez-Rodriguez, 2021
- [Enhancing human learning via spaced repetition optimization (MEMORIZE; read as arXiv 1712.01856, Optimizing Human Learning)](https://arxiv.org/abs/1712.01856), Tabibian et al., 2019
- [A Stochastic Shortest Path Algorithm for Optimizing Spaced Repetition Scheduling (SSP-MMC)](https://memodocs.maimemo.com/docs/2022_KDD), Ye, Su and Cao, 2022
- [SSP-MMC-FSRS repository and results](https://github.com/open-spaced-repetition/SSP-MMC-FSRS), Open Spaced Repetition, 2026
- [LECTOR: LLM-Enhanced Concept-based Test-Oriented Repetition for Adaptive Spaced Learning](https://arxiv.org/html/2508.03275), Zhao, 2025

### teach

- [Where's the Reward? A Review of Reinforcement Learning for Instructional Sequencing (read as chapter 9 of Doroudi's CMU thesis CMU-CS-19-110; the Springer article page was blocked)](https://www.csd.cmu.edu/sites/default/files/phd-thesis/CMU-CS-19-110.pdf), Doroudi (thesis 2019); article by Doroudi, Aleven & Brunskill 2019
- [Optimizing practice scheduling requires quantitative tracking of individual item performance](https://www.nature.com/articles/s41539-020-00074-4), Eglington & Pavlik 2020
- [Evaluation of the Impact of Question Difficulty on Engagement and Learning](https://www.fi.muni.cz/reports/files/2016/FIMU-RS-2016-02.pdf), Papousek, Stanislav & Pelanek 2016
- [Impact of Adaptive Educational System Behaviour on Student Motivation](https://www.fi.muni.cz/~xpelanek/publications/aied15.pdf), Papousek & Pelanek 2015
- [Should We Give Learners Control Over Item Difficulty?](https://www.fi.muni.cz/~xpelanek/publications/difficulty-adjustment.pdf), Papousek & Pelanek 2017
- [The Eighty Five Percent Rule for optimal learning](https://www.nature.com/articles/s41467-019-12552-4), Wilson, Shenhav, Straccia & Cohen 2019
- [Unbounded Human Learning: Optimal Scheduling for Spaced Repetition](https://arxiv.org/html/1602.07032), Reddy, Labutov, Banerjee & Joachims 2016
- [Teaching Multiple Concepts to a Forgetful Learner](https://ar5iv.labs.arxiv.org/html/1805.08322), Hunziker et al. 2019
- [Large-scale randomized experiments reveals that machine learning-based instruction helps people memorize more effectively](https://www.nature.com/articles/s41539-021-00105-8), Upadhyay, Lancashire, Moser & Gomez-Rodriguez 2021
- [Improving Students' Long-Term Knowledge Retention Through Personalized Review](https://home.cs.colorado.edu/~mozer/Research/Selected%20Publications/reprints/LindseyShroyerPashlerMozer2014Published.pdf), Lindsey, Shroyer, Pashler & Mozer 2014
- [Learning from failure: Errorful generation improves memory for items, not associations](https://research-information.bris.ac.uk/ws/files/170233459/Seabrooke_et_al_2018.pdf), Seabrooke, Hollins, Kent, Wills & Mitchell 2019
- [Guessing as a learning intervention: A meta-analytic review of the prequestion effect](https://par.nsf.gov/servlets/purl/10511812), St. Hilaire, Chan & Ahn 2024
- [Prior Knowledge Adaptation Through Item-Removal in Adaptive Learning Increases Short- and Long-Term Learning Benefits](https://journalpub.escholarship.org/cognitivesciencesociety/article/24510/galley/21469/download), Krambeer, van der Velde & van Rijn 2024
- [Optimizing Learning Efficiency: Balancing Spacing and Repetition Under Time Constraints](https://journalpub.escholarship.org/cognitivesciencesociety/article/49545/galley/37507/download), Cao, Yan, Sana & Carvalho 2025
- [Effects of Massing and Spacing on the Learning of Semantically Related and Unrelated Words](https://resolve.cambridge.org/core/services/aop-cambridge-core/content/view/F58BA8D70385603B9C42E408BFCB8A10/S0272263118000219a.pdf/effects-of-massing-and-spacing-on-the-learning-of-semantically-related-and-unrelated-words.pdf), Nakata & Suzuki 2019
- [Effects of semantic clustering and repetition on incidental vocabulary learning](https://www.frontiersin.org/articles/10.3389/fpsyg.2022.997951/full), Perez-Serrano, Nogueroles-Lopez & Dunabeitia 2022
- [Optimizing the Learning Order of Chinese Characters Using a Novel Topological Sort Algorithm](https://ar5iv.labs.arxiv.org/html/1602.08742), Loach & Wang 2016
- [Efficient learning strategy of Chinese characters based on network approach](https://ar5iv.labs.arxiv.org/html/1303.1599), Yan et al. 2013
- [Learning novel complex words in a second language: Effects of morpheme training and family size](https://www.cambridge.org/core/product/9A66BF30D397F62D82C87903A1C1A0EB/core-reader), Li, Behzadnia & Beyersmann 2025
- [Effectiveness of Different Approaches to Kanji Education with Second Language Learners](https://jalt-publications.org/sites/default/files/pdf-article/jj-20.2-art4.pdf), Flaherty & Noguchi 1998
- [Pedagogical Word Recommendation: A novel task and dataset on personalized vocabulary acquisition for L2 learners](https://ar5iv.labs.arxiv.org/html/2112.13808), Shin & Park 2021 (authors from memory)
- [Multi-Armed Bandits for Intelligent Tutoring Systems](https://ar5iv.labs.arxiv.org/html/1310.3174), Clement, Roy, Oudeyer & Lopes 2015
- [Improved Performances and Motivation in Intelligent Tutoring Systems: Combining Machine Learning and Learner Choice (ZPDES)](https://arxiv.org/html/2402.01669v2), Clement, Sauzeon, Roy & Oudeyer 2024 (v2 2025)
- [A Trainable Spaced Repetition Model for Language Learning](https://aclanthology.org/P16-1174.pdf), Settles & Meeder 2016
- [Comparing Adaptive and Fixed Schedules of Practice](https://kellmanlab.psych.ucla.edu/wp-content/uploads/sites/357/2025/09/mettler_massey_kellman_2016.pdf), Mettler, Massey & Kellman 2016
- [The influence of experiencing success in math on math anxiety, perceived math competence, and math performance](https://dare.uva.nl/id/789fc422-4935-49ca-bcba-803239522951), Jansen et al. 2013
- [Interpretable Memory Models for Spaced Repetition](https://arxiv.org/html/2610.10548), 2026 arXiv preprint (authors not noted)
- [Does Studying Vocabulary in Smaller Sets Increase Learning?](https://resolve-he.cambridge.org/core/journals/studies-in-second-language-acquisition/article/does-studying-vocabulary-in-smaller-sets-increase-learning/E17B75ABAE1300734AF014C363D59FBC), Nakata & Webb 2016

### population

- [Transformers Can Do Bayesian Inference (prior-data fitted networks)](https://arxiv.org/html/2112.10510), Müller et al., 2022 (arXiv 2112.10510)
- [ALINE: Joint Amortization for Bayesian Inference and Active Data Acquisition](https://arxiv.org/html/2506.07259), Huang, Wen, Bharti, Kaski, Acerbi, 2025 (NeurIPS)
- [Detecting Model Misspecification in Amortized Bayesian Inference with Neural Networks: An Extended Investigation](https://arxiv.org/html/2406.03154), Schmitt, Bürkner, Köthe, Radev, 2024 (arXiv 2406.03154)
- [Does Unsupervised Domain Adaptation Improve the Robustness of Amortized Bayesian Inference? A Systematic Evaluation](https://arxiv.org/html/2502.04949), Elsemüller et al., 2025 (arXiv 2502.04949)
- [Robust Neural Posterior Estimation and Statistical Model Criticism](https://ar5iv.labs.arxiv.org/html/2210.06564), Ward, Cannon, Beaumont, Fasiolo, Schmon, 2022 (NeurIPS)
- [Amortised Design Optimization for Item Response Theory](https://arxiv.org/pdf/2307.09891), Keurulainen et al. (author list not checked), 2023 (arXiv 2307.09891)
- [Deep Computerized Adaptive Testing](https://arxiv.org/html/2502.19275), Li, Gibbons, Rockova, 2025 (v4 2026, arXiv 2502.19275)
- [BOBCAT: Bilevel Optimization-Based Computerized Adaptive Testing](https://arxiv.org/html/2108.07386), Ghosh, Lan, 2021 (arXiv 2108.07386)
- [Variational Item Response Theory: Fast, Accurate, and Expressive](https://arxiv.org/html/2002.00276), Wu et al., 2020 (arXiv 2002.00276)
- [Jump-Starting Item Parameters for Adaptive Language Tests](https://research.duolingo.com/papers/mccarthy.emnlp21.pdf), McCarthy, Yancey, LaFlair, Egbert, Liao, Settles, 2021 (EMNLP)
- [AutoIRT: Calibrating Item Response Theory Models with Automated Machine Learning](https://arxiv.org/html/2409.08823), Sharpnack, Mulcaire, Bicknell, LaFlair, Yancey, 2024 (arXiv 2409.08823)
- [BanditCAT and AutoIRT: Machine Learning Approaches to Computerized Adaptive Testing and Item Calibration](https://arxiv.org/html/2410.21033), Sharpnack et al., 2024 (PMLR 264, 2025)
- [Keeping Elo alive: Evaluating and improving measurement properties of learning systems based on Elo ratings](https://pmc.ncbi.nlm.nih.gov/articles/PMC12784335/), Bolsinova, Gergely, Brinkhuis, 2025
- [Item calibration in incomplete testing designs](https://www.uv.es/revispsi/articulos1.11/7EGGEN.pdf), Eggen, Verhelst (1992 report; 2011 journal version)
- [Optimal item calibration in the context of the Swedish Scholastic Aptitude Test](https://arxiv.org/pdf/2410.09808), 2024 (arXiv 2410.09808; authors not checked)
- [Robust Evaluation Matrix, and a review of RL for instructional sequencing (thesis chapters 8 and 9)](https://www.csd.cmu.edu/sites/default/files/phd-thesis/CMU-CS-19-110.pdf), Doroudi, 2019 (CMU-CS-19-110; ch. 8 from Doroudi, Holstein, Aleven, Brunskill 2017)
- [Counterfactual Learning of New Adaptive Instructional Policies using Logged Data](https://arxiv.org/html/2606.23015), Girard, Minn, Bouzeghoub, Vie, 2026 (arXiv 2606.23015)
- [Logging Policy Design for Off-Policy Evaluation](https://arxiv.org/html/2605.15108), Douglas, Persson, Provost, 2026 (arXiv 2605.15108)
- [AgentCAT: Simulating Computerized Adaptive Testing via Multi-Agent Large Language Models](https://arxiv.org/html/2606.21832), Zhou, Ma et al., 2026 (arXiv 2606.21832)
- [Take Out Your Calculators: Estimating the Real Difficulty of Question Items with LLM Student Simulations](https://arxiv.org/html/2601.09953), Acquaye et al., 2026 (arXiv 2601.09953)
- [Towards Valid Student Simulation with Large Language Models](https://arxiv.org/pdf/2601.05473), 2026 (arXiv 2601.05473; authors not checked)
- [Pedagogical Word Recommendation: A novel task and dataset on personalized vocabulary acquisition for L2 learners](https://arxiv.org/html/2112.13808), Shin, Park, 2021 (arXiv 2112.13808)
- [Difficult for Whom? A Study of Japanese Lexical Complexity](https://arxiv.org/html/2410.18567), Nohejl, Hayakawa, Ide, Watanabe, 2024 (arXiv 2410.18567)
- [Building an English Vocabulary Knowledge Dataset of Japanese ESL Learners Using Crowdsourcing](https://aclanthology.org/L18-1076.pdf), Ehara, 2018 (LREC)
- [JALEX: Japanese version of lexical decision database](https://www.frontiersin.org/journals/language-sciences/articles/10.3389/flang.2024.1506509/full), Ota, Mochizuki, 2025 (Frontiers in Language Sciences)
- [TabPFN-2.5 report](https://arxiv.org/html/2511.08667), Prior Labs, 2025 (arXiv 2511.08667)
- [Assessing the Performance of Online Students: New Data, New Approaches, Improved Accuracy](https://ar5iv.labs.arxiv.org/html/2109.01753), Schmucker, Wang, Hu, Mitchell, 2022 (arXiv 2109.01753)

### Added by the ranking

- Butowska-Buczyńska, Kliś, Zawadzka, Hanczakowski: The role of variable retrieval in effective learning, PNAS, 2024, https://share.swps.edu.pl/handle/swps/1120 (vocabulary Experiments 1a to 4 read in full; CC BY)
- van den Broek, Takashima, Segers, Verhoeven: Contextual Richness and Word Learning: Context Enhances Comprehension but Retrieval Enhances Retention, Language Learning, 2018, https://pure.mpg.de/rest/items/item_2506637_4/component/file_2603172/content (methods and results of Experiments 1 and 2 and the main results of 3)
- van den Broek and colleagues: Vocabulary Learning During Reading: Benefits of Contextual Inferences Versus Retrieval Opportunities, Cognitive Science, 2022, https://pmc.ncbi.nlm.nih.gov/articles/PMC9285746/ (read in part: abstract, design and discussion)
- Grimaldi, Karpicke: guided retrieval practice with automated scoring (QuickScore), Journal of Educational Psychology, 2014, https://pcllab.github.io/downloads/2014/2014_Grimaldi_Karpicke_JEDP.pdf (Experiment 2 on self-scoring)
- Fokin, Płużyczka, Golovin: The Polish Vocabulary Size Test: A Novel Adaptive Test for Receptive Vocabulary Assessment, 2025, https://arxiv.org/abs/2507.19869
- Wang, De Deyne, McKague, Perfors: Communicative efficiency of distributional and semantically-based core vocabularies in narrative text comprehension, CogSci, 2025, https://journalpub.escholarship.org/cognitivesciencesociety/article/49649/galley/37611/download
