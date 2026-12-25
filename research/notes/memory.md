# When should a word come back?

Notes on memory models and review timing, read 23 December 2026.

## The short version

- FSRS-7 is finished and official. It is worth moving to, mainly for what happens in the first hours after learning a word.
- Large neural networks predict better, but we can't ship them, and most of their advantage comes from watching how today's session is going. A very small formula captures a good part of that.
- Two buttons cost little accuracy.
- Answer time and "related words" are weaker signals than they sound.
- The biggest danger is letting the memory formula decide alone how much to review. It can talk itself into never reviewing anything.

## FSRS-7

FSRS estimates how likely you are to remember a card today. Version 7 shipped in the [official Rust library](https://github.com/open-spaced-repetition/fsrs-rs/releases/tag/v7.0.0) on 10 November 2026. The [formulas and 34 default numbers](https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm) are public. Anki's own code still pointed to version 6.6.2 when I looked.

Version 6 keeps one memory strength per card. Version 7 keeps two, a fast one and a slow one, so it can describe forgetting within a day.

The [public benchmark](https://github.com/open-spaced-repetition/srs-benchmark) uses about 10,000 Anki users. Lower error is better. With standard settings and no personal tuning, which is how every new user starts:

| | Version 6 | Version 7 |
|---|---|---|
| Reviews on later days | 0.366 | 0.362 |
| Including same-day reviews | 0.487 | 0.340 |

So it is a small gain between days and a large one within a day. Watch out: the benchmark's front page still prints an older list of 35 numbers. The right list has 34.

## Do better predictions mean better learning?

Not automatically. MaiMemo, a Chinese flashcard company, gave [about 9,000 new users](https://memodocs.maimemo.com/docs/2025_experiment) either an old or a new FSRS-style scheduler. The new one predicted better on paper. In use it showed no gain in efficiency and a slight, statistically uncertain drop in people who kept studying. The report is preliminary.

## Neural networks

The best one, RWKV, scores 0.277 against 0.337 for a personally tuned FSRS-7. It has 2.8 million numbers inside. Its [licence is unresolved](https://github.com/open-spaced-repetition/srs-benchmark/issues/353), so we can't include it.

A surprise: an [independent submission](https://github.com/open-spaced-repetition/srs-benchmark/issues/365) keeps one running number, "is this person doing better or worse than predicted lately?", and cuts the error from 0.337 to 0.310. If that number may only change overnight, the gain shrinks to 0.331. So most of it is about today's session, not lasting memory. It helps to say how sure we are now. It should not set next month's review date.

## Two buttons

Treating every pass as "good" raised the error of FSRS-6 from 0.346 to 0.351 in an [earlier edition of the benchmark](https://github.com/open-spaced-repetition/srs-benchmark/blob/1d99d69747/README.md). A newer seven-number model, [SBD](https://arxiv.org/abs/2610.10548), lost even less. Two buttons are fine.

## Answer time

Slow answers do tend to mean weaker memories, and Dutch researchers have built a [learning system](https://www.frontiersin.org/articles/10.3389/feduc.2018.00112/full) on accuracy and speed together. But once you know whether someone was right, speed adds little: on typed Japanese-English word pairs, it raised [one measure of fit](https://educationaldatamining.org/EDM2023/proceedings/2023.EDM-short-papers.22/index.html) from 0.202 to 0.211. People also get distracted. We should record it, use it to estimate how long cards take, and only use it for memory if our own data supports that.

## Does learning one word help its relatives?

It seems obvious that knowing 発 helps with 発生. A [2026 study](https://aclanthology.org/2026.nlp4call-1.12.pdf) tested this on Anki records from learners of Japanese. Similar words did help predict how much work a new word needs, but random words studied in the same period helped just as much. What mattered was how far along the learner was. Only three learners were evaluated, so this is a warning, not proof.

Duolingo [removed its word-specific features](https://aclanthology.org/P16-1174/) and more people came back.

So shared kanji may help us guess whether someone already knows a new word. They should not postpone reviews of a different one.

## New words or reviews?

I ran a small simulation: ten minutes a day for a year. I asked the program to earn the most "remembered words per second" according to FSRS-6. With every word worth the same, it chose to teach new words forever and almost never review.

That is a flaw in the question, not wisdom. FSRS assumes a word seen once fades very slowly, and few people have tested that. When I made the simulated learner forget faster than FSRS believes, this "clever" plan kept roughly half as much as a plain rule: review when the chance of remembering falls to about 80 to 85%.

The plain rule lost by about a sixth in the world where FSRS is exactly right and every word is equal, and was best or level in the other four worlds I tried. The best point depends on how people really forget, so we will test 75, 80, 85 and 90%. An [experiment with real people](https://www.nature.com/articles/s41539-020-00074-4) learning Japanese words found something similar: practising at about 86 or 94% beat both 40% and 98%; 70% was not clearly different. That was one short session with a test three days later.

Adding new words too fast also backfires. In a [timed experiment with 331 people](https://arxiv.org/abs/1602.07032), the number mastered rose with the pace of new words, then fell.

## What I could not settle

- How much answer time helps on large self-graded data.
- How people remember a word months after one lesson and no review.
- Whether FSRS-7 leads to more learning than FSRS-6. Nobody seems to have tested it on people.
