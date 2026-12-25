# Which word to ask next, and how wide the range should be

Notes from reading about twenty papers and running a small simulation, 2026-12-23. The simulation used the benchmark's 13 public learner types (65 to 260 simulated learners), a stand-in word list and a simple six-number model, not the final engine. Treat its numbers as a guide to direction, not size.

## 1. Ask what teaches you about all the words

Many adaptive tests ask the word you have a 50/50 chance of knowing. That finds one ability number, but says little about 20,000 words.

[Garnett and others (2012)](https://arxiv.org/abs/1206.6406) worked on almost exactly our question: estimate what share of a collection belongs to a class. Their rule asks whatever most reduces the uncertainty of the total. The 50/50 rule did no better than random. That was one dataset of research papers, though. [Bickford Smith and others (2023)](https://arxiv.org/abs/2304.08151) found the same pattern: aim at the predictions you need, not at the model's inner settings.

In our simulation, after 60 cards, the 50/50 rule missed the true count by 5.6 points of the word list on average. Random words missed by 4.2. The "reduce uncertainty about everything" rule missed by 3.2.

Real learners point the other way. In [Robertson (2021)](https://aclanthology.org/2021.ranlp-1.134/), asking near 50/50 was the best way to find someone's ability, with 5 to 17% less error than a spread of random words. Finding an ability and counting words are different goals, so we will compare both rules.

Random is a strong opponent. A [2026 paper on testing language models](https://arxiv.org/abs/2607.17409), a problem built like ours, also found that random questions sometimes beat clever ones.

## 2. The feed can fool its own estimate

Once the feed starts choosing useful words to teach, it prefers common words. If the model does not know that "common" was the reason for choosing, it sees more 読めた than it expected and concludes that the person knows more of everything.

After 240 cards, the average error was 5.1 points in teaching mode, against 2.1 when cards were chosen only to measure. The estimate was too high by about 3 points.

Survey statisticians know this problem. [Sugden and Smith (1984)](https://www.stat.cmu.edu/~brian/905-2008/papers/SugdenSmith-Biometrika-1984.pdf) show that a selection rule can be ignored only if the things it used are known to the analysis. So everything that steers the choice, such as word frequency, should also be an input of the model. Doing that cut the error at 240 cards by about 1.2 points. When cards were chosen only to measure, it made things worse by 0.9. It has to be tested in the real engine.

## 3. What one random card in twelve buys

A random card is a fair spot check. Compare what the model predicted with what happened, average the differences, and add that to the model's total. The result is unbiased even if the model is wrong.

The catch is noise. Its typical error is about the square root of (0.10 divided by the number of random cards):

| Cards seen | Random cards | Typical error of the spot check |
|---|---|---|
| 60 | 5 | 14 points |
| 240 | 20 | 7 points |
| 1,000 | 83 | 3.5 points |

So it is useless as a correction in the first session. After several hundred cards it can show that the model is off. With a poor model, blending the two cut the error at 1,000 cards from 3.5 to 2.6 points. With a better model it gained nothing.

## 4. Would writing down the odds of each choice help?

Yes, in principle. If the app draws each word by lottery and records its odds, dividing by those odds removes the bias. [Wu, Nair and Candès (2026)](https://arxiv.org/abs/2601.20251) did this for benchmark questions and needed up to five times fewer questions than random sampling. They had thousands of earlier models to learn from; we have no earlier users.

It only helps if the lottery is real. If the app nearly always takes the top-scoring word, the recorded odds add nothing beyond the few random cards. A practical middle way is to make about every fourth card a true draw over the whole list, favouring words the model is unsure about.

Without a lottery, the better choice is to trust the model and improve it. [Kossen and others (2022)](https://arxiv.org/abs/2202.06881) found that filling in unknown answers with a good model beat the odds-weighted method.

## 5. Honest ranges

In the simulation, ranges meant to be right 90% of the time were right about 90% of the time after 20 cards, 70% after 240 cards, and 55% in teaching mode. More answers made the model surer, not more correct. [Sloman and others (2022)](https://arxiv.org/abs/2205.13698) found something related in other kinds of task: when the model is wrong, clever question choice can make its predictions worse. Assuming more noise helped, though not always completely.

The plain cure is to add a fixed amount of doubt that does not shrink with more answers. Its size is measured on simulated learners. That brought the ranges back to between 86% and 95%.

## 6. Looking after every card

Special ranges exist that stay valid however often you look ([Waudby-Smith and Ramdas, 2020](https://arxiv.org/abs/2006.04347)). They need random sampling, and by my calculation they are 1.4 to 2 times as wide. I would not pay that for a number nobody makes a risky decision from.

## 7. Things to skip

- Neural networks trained to choose questions. On a task close to ours, [ALINE (2025)](https://arxiv.org/abs/2506.07259) only matched older methods when finding a threshold.
- An extra "how sharply does this word separate people" number. With [real learners' data](https://aclanthology.org/2021.ranlp-1.134/), it did not help choose questions.

## 8. A real test we could run

[TallVocabL2Fi](https://aclanthology.org/2022.lrec-1.685/) has 15 real learners of Finnish who each rated 12,000 words. The paper says the data is public domain (CC0). Because every answer is known, we could check the choosing rule and the ranges on real people. It is Finnish, so it cannot test the kanji parts. I have not downloaded it.
