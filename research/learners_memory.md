# How real people forget Japanese words

Measured on 23 December 2026 from public, anonymous Anki histories: 133 people with normal spaced reviews, 4.5 million reviews a day or more after the last one. The main tables use the 119 people who saw the written word on the front.

How to read the numbers: each person counts once, however much they studied. The brackets hold the range in which the average would fall nine times out of ten if other people of this kind had been drawn. "Points" are percentage points.

## In short

1. **Keep the standard FSRS numbers.** They fit Japanese words well, also with two buttons.
2. **One thing is wrong in them: the first days after a missed word.** FSRS expects 70% to be remembered at the first review. Really it is 56%.
3. **読めた on a first card means "knew it" about 8 times in 10** (6 in 10 by a stricter count). Do not schedule it like a new word. Check it once, about three to four weeks later.
4. **Review when the chance of recall falls to 80%.** It is never far from the best. 75% teaches slightly more words but leaves more of them shaky; 85% and 90% teach clearly fewer.
5. **A personal memory factor makes the predictions better after about 50 reviews, but did not make people learn more in simulation.** Use it for the count of known words, not for the review dates.
6. **Hard words are forgotten faster, and `b` sees it.** Use this in the count too. Changing the intervals with it gained nothing.
7. **Stubborn words are a problem for one learner in six, not for the typical one.** Park a word after 8 misses, and let it come back later.

## 1. Are the standard numbers right?

Yes, on average. With two buttons FSRS predicts 1.7 points too much [1.0, 2.5].

| FSRS says | really remembered | | days since the last review | FSRS says | really |
|---|---|---|---|---|---|
| 66% | 65% [64, 67] | | 1 | 80% | 77% [75, 79] |
| 76% | 75% [74, 77] | | 4 to 7 | 83% | 83% [82, 85] |
| 83% | 83% [82, 84] | | 15 to 30 | 85% | 83% [81, 85] |
| 88% | 87% [86, 88] | | 31 to 90 | 84% | 82% [79, 84] |
| 93% | 91% [90, 92] | | over a year | 78% | 85% [81, 89], 54 people |
| 96% | 93% [92, 93] | | | | |

- Two buttons instead of four cost almost nothing: the error (log loss) rises from 0.420 to 0.425.
- FSRS beats a guess that knows only the person's pass rate at each gap, but not by much: 0.0175 [0.012, 0.023], and for 82 of 119 people.
- New numbers fitted on other learners of Japanese gain 0.003 [0.001, 0.004]. That is too little to matter, and in simulation they taught 2 to 3% fewer words at the same threshold.
- For a single person the standard numbers are off by about 4 points over their whole history, in either direction.

**The exception is a word missed at first sight.**

| review | really remembered | FSRS says |
|---|---|---|
| first | 56% [53, 59] | 70% |
| second | 67% [65, 70] | 73% |
| third | 73% [70, 75] | 75% |
| later | 79% [77, 81] | 79% |

After three reviews FSRS has caught up.

## 2. How different are people?

Very. One number per person, a factor on how long words last, runs from 0.37 to 2.2 between the 10th and the 90th person. The same word lasts six times longer for one than for the other.

Learning this factor from a person's last 1,000 reviews at most, and judging the next 400:

| after | study days | FSRS is off by | with the factor |
|---|---|---|---|
| 50 reviews | 4 | 6.7 points | 5.2 [4.5, 6.0] |
| 100 | 6 | 6.4 | 4.5 [4.0, 5.1] |
| 400 | 14 | 6.0 | 3.4 [2.9, 3.9] |
| 3,200 | 59 | 5.2 | 3.1 [2.6, 3.6] |

**But it does not last.** A factor learned from the first 100 to 400 reviews and then frozen made predictions *worse* after review 1,600 (error up by 0.01 to 0.02). Early reviews are all of young words, and people change. So it must be refreshed all the time, from recent reviews, and pulled towards the average. Refitting all 21 FSRS numbers did not escape this: harmful after 200 reviews, unclear at 400 and 800, a small gain from 1,600 (0.008 [0.001, 0.013]).

In simulation (section 5) the factor changed the number of words held by -6 to +1% at the same threshold. Better predictions did not mean more learning.

## 3. Does a hard word fade faster?

Yes. Words were compared only with words the same person started at the same time (blocks of 50), after allowing for what FSRS already knew.

| | easiest quarter by `b` | hardest quarter | difference |
|---|---|---|---|
| first review after a miss | 61% | 49% | 12 points [11, 14] |
| first review after 読めた | 93% | 86% | 7 [6, 8] |
| all later reviews | 86% | 78% | 7 [7, 8], of which FSRS expected 4 |

- The teacher level works as well as `b`, and a little is gained by using both.
- Word rarity and rarest kanji alone say almost nothing within a block.
- Control: giving each word the `b` of another word from its block made predictions worse, as it should.
- Difficulty must be measured against the words the person is learning now, not on a fixed scale. The fixed scale made predictions worse, or no better.
- **What other people did with the same word tells three times more than `b`** (gain 0.018 against 0.005 at the first review after a miss). Hard to keep: 置く, 検討, 都合, 往復, 設ける. Easy: 歯ブラシ, 真っ赤, 消しゴム, 食べ物.

In numbers: one step of `b` (1.0) shortens the life of a word by about a third at the first review and by a sixth later.

**Should the first interval depend on it? No.** After a miss even the easiest words are down to about 61% at the first review, so every word should come back the next day. For later intervals, a schedule that knew as much about the words as `b` does held 0 to 1% fewer words in simulation.

## 4. What a first answer is worth

107 people whose first answers mean something. The figures are adjusted as if everyone had waited every length of time.

| remembered after | 1 day | 3-4 days | 1 week | 2 weeks | 3-6 weeks | 2-4 months |
|---|---|---|---|---|---|---|
| first Again, then learned that day | 65% [62, 68] | 53% [49, 58] | 44% [40, 49] | 36% [31, 43] | 29% [23, 38] | too few |
| first Good | 91% [89, 93] | 90% [88, 92] | 87% [84, 89] | 79% [75, 83] | 86% [81, 90] | too few |
| first Good or Easy | 91% [89, 92] | 94% [92, 95] | 93% [92, 94] | 89% [87, 92] | 92% [89, 94] | 87% [83, 91] |

From two weeks on only 12 to 32 people have such gaps.

A missed word fades fast. A word passed at first sight hardly fades at all, and that is what already knowing it looks like. FSRS expects such words to fall to 67% within 3 to 6 weeks.

- **Share of first Good that was "knew it already": about 80%** (70 to 84% depending on the gap). A second method, counting words never missed in their first five reviews, gives 61% [49, 71]. So 60 to 80%.
- **About 1 in 10 is missed the very next day.** One 読めた is good evidence, not proof.
- Words passed once and then left alone because the person stopped studying: 81% [75, 87] still known after more than four months (10 people).
- Passed at first sight and again after 10 or more days: 91% [87, 94] at the next review a month or more later (28 people). One check is enough.

## 5. When to review: 75, 80, 85 or 90%?

A year at 20 minutes a day, simulated for 74 real people with their own memory and their own speed. The schedule used standard FSRS. The memory did not: three different kinds were fitted to each person (FSRS with personal numbers, a plain statistical formula, and a model from psychology called ACT-R). All three predicted unseen words about equally well (0.462, 0.467, 0.469) and better than the standard numbers (0.489).

Measured cost: a missed new word takes 51 seconds on its first day, a pass 10, a later miss 28.

| review at | words held after a year | 90 days later without study | really passed | worst result, as a share of the best threshold |
|---|---|---|---|---|
| 75% | 2,470 to 3,130 | 2,250 to 2,650 | 68-73% | 85% |
| **80%** | 2,290 to 3,060 | 2,100 to 2,620 | 73-78% | **93%** |
| 85% | 2,060 to 2,860 | 1,900 to 2,480 | 77-83% | 83% |
| 90% | 1,720 to 2,520 | 1,600 to 2,210 | 82-87% | 70% |

The ranges run over the three kinds of memory. "Worst result" is the lowest over the three memories and five ways of counting: words held at each date, common words counted more at each date, and words with a real chance of 80% or more after a year.

- By the rule written down beforehand (words held, now and 90 days later) 75% wins, by 1 to 8% over 80%. The other three counts were not in that plan, and they are why 80% is recommended.
- The order is the same with 20% of days missed plus a month's break, and with at most 15 new words a day.
- At 75% one person in five would pass fewer than 60% of reviews in two of the three memories; at 80% about one in eleven; at 85% nobody.
- If only words that are still solid (80% or more) 90 days after stopping count, 85 to 90% wins. That is the one case for a high threshold.

## 6. Stubborn words

- The most expensive 10% of words take 29% of the time [29, 30], the top 20% take 47%.
- Words missed 8 or more times: 9% of words, 19% of the time on average. For half of the people it is under 10%, but for 20 of 117 it is more than 40%.
- **After the 8th miss a word is not worse than a new one.** The next 180 days cost 2.7 minutes, against 3.7 for a new word, and 69% are passed afterwards against 74%. For the same person, a minute spent on it keeps more: the cost per word held is 0.65 [0.58, 0.72] of a new word's (47 people). The chance of passing stays near 75% however often a word was missed before.
- So parking saves little time: at most 7% on average after 8 misses (1% for the median person), 18% after 4.
- A word left alone after a miss is not lost: about half are still remembered one to three months later (50% [44, 56], 39 people). After several misses it is less, 25 to 47%.
- In simulation parking after 8 misses held 2 to 14% more words, and more for people with weak memory. But the simulated stubborn words were more costly than the real ones, so this is too kind to parking.

The data cannot show directly what parking would have saved, because nobody was assigned to it. Anki's own rule (suspend at 8) left only a small trace: 9% of words are never seen again after the 8th miss, against about 5% around it.

## What to change

1. Threshold 0.80 instead of the placeholder 0.85. Standard FSRS numbers stay.
2. After 読めなかった: back the next day, for every word. For the count of known words, use the measured 65, 53, 44, 36 and 29% until its first review, not the FSRS value. At the second review FSRS is still 5 points too high.
3. After a first 読めた: no normal schedule. One check after three to four weeks, sooner for words that are hard for this person. Passed: known. Missed: it becomes a taught word.
4. The estimator should expect 1 in 10 first 読めた to fail the next day. Some of that is forgetting, but the planned guess rate of 0.02 looks too small.
5. Personal factor: from 50 reviews, from the latest 1,000, raised to the power 0.8, for the estimate only.
6. Park after 8 misses, return later. Low priority.
7. The test bench needs people whose memory differs by a factor of six, the seconds above, and more than one kind of memory.

## What remains unknown

- **These are Anki users who kept going**, at least 1,000 reviews over 30 days. People who quit are missing. They probably remember less.
- Cards showed a word, mostly without a changing sentence. Sentences may help or slow people down.
- For the largest deck the front of the card was inferred, not seen. Decks with a known front give the same picture (next day after a miss 63% against 60%, after a pass 89% against 90%).
- The FSRS numbers were trained on Anki users, probably including some of these. The good fit in section 1 is not fully independent.
- Long gaps are rare and happen for a reason (breaks, late reviews).
- "Knew it" and "easy to learn at first sight" cannot be told apart, so 80% is rather too high than too low.
- The simulation assumes an endless supply of unknown words, and that nobody gives up. It can compare thresholds; its totals are not a promise.
- No one was assigned to a schedule. Only a real trial could show that 80% teaches more than 85%.

Word list hash 41e8c437a6300a0d. The tests were written down before the results; the additions are named above. Scripts, the plan and a table with a memory number for 4,994 words (`word_ease.tsv`) are in the temporary folder `/private/tmp/claude-501/s/011021304471/scratchpad/learn/memory/`.
