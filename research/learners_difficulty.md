# What makes a word hard for real learners (2026-12-23)

**Data.** The first answer to each new card of 105 anonymous Anki users: 185,570 answers on 7,024 words, all on cards that show the written word. "Missed" means they pressed Again. Only people whose first answers say something are used. Every person counts once. Numbers in [ ] are 90% ranges: how far the result would move with other people of this kind.

**How to read the scores.** *Order score*: take one missed and one known word of the same person, met within 200 new cards of each other. How often is the missed one rated harder? 0.50 is a coin toss. *Error*: how wrong the predicted chances are (log loss); lower is better. Knowing only the person and the date gives 0.502. Weights and spreads are in logits: near 50%, one logit is about 25 points of chance.

## 1. Which ready-made rating is best? The new `b`

| rating | order score | error |
|---|---|---|
| **new `b`** | **0.673 [0.663, 0.683]** | **0.469** |
| teachers' level | 0.658 [0.649, 0.666] | 0.474 |
| JLPT level | 0.637 [0.628, 0.646] | 0.482 |
| old `b` | 0.630 [0.619, 0.641] | 0.484 |
| grade of the hardest kanji | 0.610 [0.599, 0.621] | 0.481 |
| number of kanji | 0.578 [0.566, 0.590] | 0.490 |
| school year of the word | 0.577 [0.571, 0.584] | 0.491 |
| Sino-Japanese or not | 0.558 [0.550, 0.566] | 0.478 (all origins) |
| frequency or rank | 0.533 [0.521, 0.546] | 0.501 |
| share of on readings | 0.532 [0.526, 0.537] | 0.488 |
| rarest kanji | 0.511 [0.502, 0.519] | 0.490 |

The order score of teachers, JLPT, school year and the kanji columns uses only words that have the value; `b` beats each of them on the same words too. Rarity looks weak partly because these decks are sorted by it. `b` also stays first within 50 cards, on the 57 people whose card front we know from a file, and on people who miss 20 to 80%.

## 2. A better mix for everybody: worth having

Tested on people left out of the fitting (105):

| score | order score | error against `b` |
|---|---|---|
| `b` + loanword | 0.696 | -0.016 [-0.021, -0.012] |
| `b` + loanword + JLPT | 0.705 | -0.020 [-0.025, -0.016] |
| full mix (10 ratings) | 0.722 [0.711, 0.733] | -0.029 [-0.034, -0.024] |
| `b` + corrections learned from other people's answers | **0.791 [0.778, 0.803]** | **-0.072 [-0.080, -0.065]** |

- **Loanwords are far too hard in `b`.** These people missed 16 to 17% of them, against 43 to 49% of other kana words. The decks are in English, so this will not hold for everyone.
- On the 57 people with a known card front the full mix gains half as much, -0.014 [-0.018, -0.011], and the loanword mark alone nothing certain, -0.001 [-0.004, 0.001], because those decks hold few loanwords.
- **What other learners missed beats every rating.** Part of it belongs to the deck and not the word: carried to a different deck, the gain in order score falls from 0.118 to 0.044 [0.027, 0.062] (23 people) and 0.064 [0.057, 0.071] (85 people).
- Weights of the full mix: `b` 0.23, loanword -2.42, JLPT 0.23 per level counted from N3 (no level -0.15), `x.t` 0.26 (none -0.41), `x.kg` 0.27, Sino-Japanese 0.39, verb 0.26, kana word that is not a loanword -0.33, `x.g` -0.08 (none -0.48), length -0.09 per kana.

## 3. Own weights for each person: a small, real gain

Own weights start at the mix and move only as far as the answers allow. Error against the mix:

| answers so far | next 200 answers | answers spread over the whole history | people |
|---|---|---|---|
| 20 | -0.004 [-0.005, -0.002] | -0.002 [-0.003, -0.001] | 103 / 105 |
| 60 | -0.007 [-0.009, -0.005] | -0.005 [-0.006, -0.003] | 101 / 105 |
| 200 | -0.006 [-0.009, -0.003] | -0.010 [-0.012, -0.008] | 93 / 98 |
| 1,000 | -0.020 [-0.026, -0.014] | -0.014 [-0.017, -0.012] | 53 / 56 |

It helps from the first 20 answers on. After 60 answers it is about a fifth of what the better mix gives everybody at once. The order score rises by 0.002 to 0.018. Changing only the steepness gives almost nothing before 200 answers. People differ most on loanwords (spread 1.7), then other kana words (0.8), hardest kanji (0.3), Sino-Japanese and verbs (0.24).

## 4. Shared kanji: real, but short-lived and too small to matter

How much a surprise on one word (missed against known) moves a later word with the same kanji in the same reading, compared with a control word of equal difficulty and date:

- within 20 cards: 0.54 [0.43, 0.66], about 13 points of chance at most
- 21 to 200 cards: 0.17 [0.10, 0.24]
- over 200 cards and over 30 days: 0.07 [0.03, 0.10]

With another reading of the kanji: 0.44 [0.31, 0.57] within 20 cards, and nothing certain when far apart (0.03 [-0.01, 0.06]). Used for prediction, all links together improve the error by 0.001 to 0.002 and the order score by 0.001 to 0.004. Far links alone give 0.0002 at best. The control gives nothing, as it should. A miss is followed by a lesson, which may be why the link fades; this data cannot tell.

## 5. Numbers for the invented learners

| what | value |
|---|---|
| Steepness: logits per unit of `b` | 0.73 [0.65, 0.80]; it looks like 0.46 when each word's own error is ignored |
| Steepness between people (average 1) | spread 0.40 [0.37, 0.44]; most people 0.5 to 1.45; close to a bell curve |
| Error of `b` per word | 1.25 logits [1.14, 1.35] = 1.7 units of `b` = 0.87 of the spread of `b` (the design has 0.45) |
| Same, only the part that carries over to another deck | about 0.85 logits = 1.2 units = 0.6 of the spread |
| Error of the full mix per word | 0.93 logits [0.87, 0.99] |
| Shape of the word errors | long tail towards "easier than rated": skew -0.9 for `b`, -0.6 for the mix |
| Shape of the knowledge curve | a plain S-curve; a bend, or floors at the ends, do not improve it (0.0000) |
| Slips: words far below the level still missed | 0.4% [0.1, 0.7] (20 people, 5,127 answers); 0.2% of all such answers |
| Words far above the level marked known | 0.6% [0.3, 0.9] (27 people, 3,131 answers) |

- `bs` does point the right way: the real error is 1.1 to 1.2 logits for words with a small `bs` and 1.5 for those with the largest.
- **The spread per word and person cannot be measured here.** Each person answers each word for the first time only once, so a lasting quirk and pure chance look the same. Together they are the chance built into the S-curve (1.8 logits, 2.5 units of `b`). The kanji links suggest that at least about 0.6 of it is not pure chance.
- **"Known" is what people said.** The memory study finds that a first Good means "already known" only 60 to 80% of the time. Since almost nobody claims words far above their level, false claims must sit near the level: words half known or easy to pick up. They are not a fixed guess rate.

## What remains unknown

- Learners whose first language is not English. Chinese speakers above all may differ on kanji and Sino-Japanese words.
- Words outside these beginner and intermediate decks: only 7,024 of our 22,000 words were met.
- 53 of the 111 person-and-deck histories come from a deck whose front we only infer. Where the front is known, results 1 to 4 point the same way, and the error of `b` per word is 1.05 [0.95, 1.15].
- Slips in our app: an accidental tap on a phone is not an Anki key press.

## Where this departs from the plan written beforehand

- Section 3: the spread between people was estimated with an approximation. A short version with only four personal weights was added later; it keeps half to three quarters of the gain.
- Section 4: the plan averaged people equally. That average is noisy, so the numbers above pool all pairs and resample people. The equal average for the same reading is 0.71, 0.23 and 0.24. The split at 20 cards and the prediction test were not in the plan.
- Section 5: ranges come from leaving out a tenth of the people at a time, because drawing a person twice would distort the word errors. The spreads were not repeated on people who miss 20 to 80%. One person with a steepness of 4.5 was kept; without that deck the spread is 0.38.
- The date curve uses a smoothness of 0.7; 1.0 was better by 0.0005.

Scripts: `tools/learners/difficulty/` (how to run them is at the top of `load.mjs`).
