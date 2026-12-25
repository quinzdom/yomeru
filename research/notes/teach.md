# What to teach next, and how to run the feed

Notes for a curious reader. "Real" means tested on people. "Simulated" means tested only on a computer model of people.

## Clever choosing helps, but only in some places

[Doroudi's review](https://www.csd.cmu.edu/sites/default/files/phd-thesis/CMU-CS-19-110.pdf) (chapter 9, the thesis version of "Where's the Reward?") collected 41 experiments in which a computer learned how to order lessons. For flashcard-like tasks, the computer's order won 11 times out of 14. For subjects where topics build on each other, it clearly won 0 times out of 8. Most of the wins were also against weak opponents, such as random order.

What worked was a good model of forgetting plus a simple rule. In [a school study](https://home.cs.colorado.edu/~mozer/Research/Selected%20Publications/reprints/LindseyShroyerPashlerMozer2014Published.pdf) of 179 Spanish learners, personal review beat a sensible fixed schedule by 10% a month after the course ended (real).

I found no experiment on real learners comparing today's best scheduling algorithms with each other. A [2026 paper](https://arxiv.org/html/2610.10548) says the same.

## How often should you be right?

The "85% rule" is often quoted. [The paper](https://www.nature.com/articles/s41467-019-12552-4) is mathematics and simulated networks sorting things into two groups. It tested no people and no vocabulary, so we should not use it.

Better evidence for reviews: [291 people learned Japanese words](https://www.nature.com/articles/s41539-020-00074-4) for 22 minutes and were tested three days later. Practising a word when the chance of remembering it had dropped to about 86–94% worked best, around 40% better than a fixed schedule. Waiting until 40% was worse, because mistakes take time. Practising at 98% was worse too, and 70% was not clearly different from the best. Our own simulations favour a point a little below 90%, so we will test 75 to 90%.

For the whole mix of cards, [a geography site](https://www.fi.muni.cz/reports/files/2016/FIMU-RS-2016-02.pdf) assigned about 37,000 people at random to easy or hard questions (real):

| Aim | Still there after 10 answers | Came back later |
|---|---|---|
| 5% wrong | 89.2% | 15.2% |
| 20% wrong | 87.0% | 16.0% |
| 35% wrong | 84.0% | 16.6% |
| 50% wrong | 81.2% | 16.8% |

After 100 answers, the difference in who was still there had gone. Easy questions keep people at first. Harder ones bring slightly more people back, and the easiest version taught least. A smaller [maths study with children](https://dare.uva.nl/id/789fc422-4935-49ca-bcba-803239522951) found the opposite: more success led to more practice and more learning. So there is no magic number. Start easy, then settle around 65–80% right.

Asking people to set the difficulty themselves [did not help overall](https://www.fi.muni.cz/~xpelanek/publications/difficulty-adjustment.pdf) (85,000 people), and the question itself drove some away.

## How many new words?

Too many new words at once makes learning collapse, not just slow down. A queueing model predicted this, and [an experiment with 331 people](https://arxiv.org/html/1602.07032) showed the same shape. It lasted only 15 minutes, so it does not tell us the right number per day. It does say to watch the pile of half-learned words, rather than fix "10 a day".

## Being tested before you have studied

This is popular advice, and partly wrong for vocabulary. Across [97 comparisons](https://par.nsf.gov/servlets/purl/10511812), questions before a text or video helped people remember the answers. But that review left out word pairs.

For unfamiliar words, [five experiments](https://research-information.bris.ac.uk/ws/files/170233459/Seabrooke_et_al_2018.pdf) found that guessing first made the word and the meaning feel more familiar but did not help people connect the two. In the last experiment, guessing was slightly worse than using the same time to study.

There is still a good reason to ask first: it finds the words you already know. A [short report on Dutch pupils](https://journalpub.escholarship.org/cognitivesciencesociety/article/24510/galley/21469/download) found that removing words answered correctly the first time improved learning, with no loss for the removed words. (Only the abstract is available.)

So we keep asking first, never force a guess, and give people time with the answer.

## When should a missed word return?

It depends on when you test. In [one study](https://journalpub.escholarship.org/cognitivesciencesociety/article/49545/galley/37507/download) of about 1,570 people, many quick repeats beat a few spaced ones, but the test came minutes later. In [another](https://resolve.cambridge.org/core/services/aop-cambridge-core/content/view/F58BA8D70385603B9C42E408BFCB8A10/S0272263118000219a.pdf/effects-of-massing-and-spacing-on-the-learning-of-semantically-related-and-unrelated-words.pdf), words repeated in groups of 24 were remembered better a week later than words repeated in groups of six (27.5% against 16.1%), even though practice felt harder. A reasonable compromise to test: return once fairly soon, then after a much longer gap, then the next day.

## Similar words: together or apart?

The old advice is to keep "cat" and "dog" apart. Newer results are mixed. The study above found no difference in the final score, but more mix-ups when related words were crammed together. A [2022 study](https://www.frontiersin.org/articles/10.3389/fpsyg.2022.997951/full) found unrelated words easier. A small gap between related words is sensible; a strict ban is not justified.

## Kanji order

Two papers calculate better orders for Chinese characters: [Yan and colleagues](https://ar5iv.labs.arxiv.org/html/1303.1599), then [Loach and Wang](https://ar5iv.labs.arxiv.org/html/1602.08742), who teach the parts just before the characters that use them. Neither tested learners; the gains rest on assumed learning costs.

There are hints that shared parts help. [People who learned invented words](https://www.cambridge.org/core/product/9A66BF30D397F62D82C87903A1C1A0EB/core-reader) picked up the shared pieces without being told, but having more words per piece helped little. We can prefer words whose kanji you know, as a mild preference to be tested.

## A lesson from Duolingo

[Duolingo](https://aclanthology.org/P16-1174.pdf) replaced a simple review system with a smarter one that predicted much better. Next-day return to practice fell by 7.3%. The detailed word features had learned nonsense for some words. Removing them raised daily return by 12% in a test with 3.3 million students. Those numbers measure coming back, not learning.

Better predictions do not automatically make a better app, and the simpler version won.
