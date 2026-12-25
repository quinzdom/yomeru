# The test bench for the feed

It lets simulated people live with a feed for weeks or months and measures what they keep. It is the judge, not a feed. A winner here is only "best for these invented people"; `params.json` says which numbers about them are guesses.

## Use

    node tools/feedbench/check.js placeholder            keeps its promises? fast enough with 50,000 words?
    tools/heavy.sh node tools/feedbench/feedbench.js --feeds "two_phase placeholder mine mine@retention=0.8"
    tools/heavy.sh node tools/feedbench/feedbench.js --stage final --days 90 --feeds "two_phase mine"
    tools/heavy.sh node --test tools/feedbench/selftest.test.js tools/feedbench/recompute.test.js

| option | |
|---|---|
| `--feeds` | Names in `engine/feeds/`, paths ending in `.js`, or `control:inside`, `control:noise`, `control:cheat@kind=...`. `name@key=value,key=value` hands options to `createFeed`. The first one is what the others are compared with (`--ref` changes that). |
| `--stage` | `screen` (default): 30 days, two weeks away, one week back, 8,000 words, 45 learners. `final`: `--days` 90 to 365 with a week and a month away, all words, 90 learners. |
| `--learners`, `--pool`, `--types`, `--laws`, `--jobs` | Use multiples of 45, so that all 15 kinds of learner meet all 3 memory laws equally often. |
| `--seed` | `tuning-1` is for tuning. Decide with a seed nobody has tuned on. |
| `--set` | Changes one number of `params.json` for this run: `--set outside.transfer=0`. |
| `--estimator` | A module with `createTest` and `restore`. Default: `ability_fast.js`, the same numbers as the ability baseline but quicker. |
| `--unchecked` | Every feed is checked before it is judged: its source may use `engine/` only (no clock, no luck of its own, no Node modules) and it must keep the promises of the interface. This skips the check, for experiments. |
| `--out` | Everything as JSON, one row per person. |

Four feeds with 45 learners take about 40 seconds for a year of days on the full list with 5 threads, and nine feeds with 90 learners about as long for 90 days.

**The quick screen may drop a feed. It never chooses one.** Choose on the final stage, on the full list, with a fresh seed.

## Who the people are

- **What they know at the start** comes from the 15 kinds of learners of `tools/bench/learners.js` (built with `learner_kit.js`), with their habits: overclaiming, strictness, wrong taps, lucky guesses.
- **Three memories** (`memory.js`): FSRS-6 with personal parameters, a half-life law and a power law with a personal forgetting speed. How long words last differs between people as measured (0.4 to 2.5 times the middle person for eight in ten). In all three, a word not yet recalled after a night fades faster, fitted to what 107 real learners remembered after a miss: 65% the next day, 44% after a week, 29% after a month. Repeating a word on one day adds at most half to its strength.
- **Time.** Everyone has their own minutes per day, varying from day to day, days off, one or two sessions, and breaks. Seconds per card depend on the outcome.
- **Outside the app** they learn about a word a day. Learning a word in the app makes words with the same kanji reading slightly easier and, rarely, brings one for free, which counts for the app.
- **Quitting** follows the published table: more misses in the first ten cards, more people gone. Nobody is really stopped; "kept, quitters" weighs each life by the chance of staying.

All feeds meet the same people with the same luck: the same look at the same word goes the same way for each feed. A feed sees only its interface. Results do not depend on threads or on which other feeds run.

## What the table means

- **words kept, coverage kept**: the two main numbers. What the app has added and is still known 90 days after stopping, in words and in % of running text. Words known anyway do not count. A half-remembered word counts half.
- **solid words**: words with a chance of at least 80% 90 days after stopping. A winner on half-remembered words only shows here.
- **words at end**: easily raised by showing many new words on the last days. Never decide by it.
- **coverage/h**: coverage kept per hour of use.
- **読めた %**, and **low runs %**: how many stretches of 20 cards (after the first 15) had fewer than 60% 読めた.
- **known cards %**: cards spent on words the person already knew, the first 20 left out. Some of this is the price of measuring.
- **lost cards %**: cards on words that are forgotten at the end and had not been shown again for a week.
- **too early %**: cards on taught words whose true recall was still above 97%.
- **recall %**: true recall at reviews after at least one night.
- **weak after break**: words the app has shown whose true recall is below 80% on the day of return. **days to clear**: until there are no more than 10 above the number before the break (or until the next break). **feed says due** is only the feed's own count.
- **after/before**: of what the app had added when the break began, how much is there two weeks after coming back. New words do not count.
- **same <5, alike <5**: per 100 cards, the same word again within five cards, or a word sharing a kanji or the whole reading with one of the last five.
- **The live count** is compared with the words the person would claim on a careful day plus today's recall of taught words. 90% ranges should hold the truth about 90% of the time, and be narrow: the last table combines both.
- **Worst quarter**: average of the worst quarter of learners for that column. In comparisons: the quarter for whom the feed did worst against the reference.
- **Each memory law**: share of the best rival under that law. Choose by the lowest value, not by the average.

## Rivals and controls

`placeholder` (the rule in DESIGN.md), `two_phase` (60 questions, then the list in order, 10 new words a day), `lowest_recall`, `random_sensible`, `only_measure`, `only_teach`. `simple.js` holds their shared book-keeping.

`control:inside` knows the learner's true knowledge and memory. It must win clearly, once aimed at words and once at text (`@goal=text`). `control:noise` picks any word and must lose. `control:cheat` tries to win without teaching: never reviewing, repeating a word many times on one day, filling the last days with new words, showing only known words, cramming. All must lose. The self-test checks this, and that a feed compared with its twin shows no difference. `recompute.test.js` works out the main measures a second time with separate formulas.

A feed that fails for even one learner is not judged at all.

## Weak points

- `params.json` says for each number whether it is measured, published or a guess. Measured: seconds per card, the spread between people, forgetting after a miss (up to six weeks). Guesses: time per day, slips and guesses, learning outside the app, the half-life and power laws.
- The measured learners are Anki users who kept going. Beginners who give up probably remember less.
- **How fast a word fades when its answer was seen but it was never recalled** (`memory.freshHalfLife`) is a guess, and decides how badly never reviewing does.
- The half-life law forgets faster than real people after two weeks. It is the pessimistic case.
- `random_sensible` keeps about as many *words* as the ordered feeds; only the text it opens up is much smaller. Never judge by the word count alone.
- Words known at the start are never forgotten, and reading outside the app does not refresh taught words.
- Sentences are only a class (gives little away, ordinary, revealing). A new sentence is assumed at each look; reading itself teaches nothing.
- Only the first ten cards influence quitting. Nobody leaves because of a backlog or boredom.
- The same people who design the feeds designed these learners.
