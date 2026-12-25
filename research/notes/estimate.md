# Estimating what someone knows from a few answers

Notes from the "estimate" part of the research, December 2026. Written for a curious reader, not a specialist. "Our check" marks small simulations made for these notes; they are not published results.

## The short version

- After 40 answers, one number (how good are you?) plus good word difficulties does nearly all the work.
- Better difficulty scores are worth far more than cleverer mathematics on top of them.
- Links between words that share a kanji are real, but 40 answers are too few to use them. A few broad traits, such as "strong on everyday words, weak on kanji", might be learned that fast, but the gain measured on one real person was small.
- "I know it" is often wrong when nobody checks. Seeing the answer first should help, but not completely.

## One number goes a long way

[Robertson (2021)](https://aclanthology.org/2021.ranlp-1.134.pdf) used the task closest to ours: 40 self-graded words, then predict the rest. On a second group of learners, plain word frequency beat difficulty scores learned from 15 Tokyo students (0.895 against 0.878, where 0.5 is guessing and 1 is perfect). Giving each word an extra "how sharply does it separate people" number did not help.

[Ehara and colleagues (2018)](https://www.jstage.jst.go.jp/article/ipsjjip/26/0/26_267/_article) gave every learner a personal set of difficulty weights. Accuracy went from 77.67% to 77.81%, with about 10,000 known answers per person.

The same pattern appears in school exercises. [Wilson and colleagues (2016)](https://arxiv.org/abs/1604.02336) found simple models equal to or better than a neural network on three datasets. [Khajah and colleagues (2016)](https://arxiv.org/abs/1604.02416) found that an old model with a few sensible additions matched one on average.

## Do related words help?

Sometimes, a little. [Ehara and colleagues (2014)](https://aclanthology.org/D14-1143/) linked words by frequency band and topic. With 50 answers, accuracy rose from 74.8% to 76.4%. With 10 answers the gain looked huge, but the method it was compared with did not know that common words are easier.

The most relevant new study is about Japanese. [Diachenko and McCrae (2026)](https://aclanthology.org/2026.nlp4call-1.12.pdf) used real Anki histories to predict how many reviews a new word needs. Similar words the learner had already studied seemed to help, until they were replaced with random words from the same weeks. Those helped just as much. The date was doing the work, not the similarity. This is a different question from "do you know this word", and only three learners could be tested, but the trap applies to us too.

Our check: 40 random kanji words share a kanji with only about 19% of other kanji words. Even in an invented world where shared kanji matter a lot, using them improved predictions by 0.2% or less after 60 answers, and by about 0.3% to 1.4% after 500. One broad trait improved them by about 3% after 40, again in an invented world. On one real Anki history, letting a few traits differ by person gained about 0.01 after 60 answers and 0.02 after 200 (0.5 is guessing, 1 is perfect), once the order of the textbook was taken into account. So kanji links belong to the long-running feed, not to the first minutes.

A warning about our own benchmark: many of its invented learners are built from kanji knowledge. A model with kanji links will look good there partly because we put the links in.

## Which words are hard?

Frequency is the best single clue and still a rough one. NTT asked [2,469 Japanese pupils](https://anlp.jp/proceedings/annual_meeting/2020/pdf_dir/E1-3.pdf) which words they knew. Among primary pupils, two words with nearly the same familiarity score, 取り込む and 総称, were known by 85% and 28%.

So the app must treat its difficulty scores as uncertain. If it doesn't, its range will be too narrow.

Learning difficulty from users takes a lot of data. Duolingo's [2024 study](https://aclanthology.org/2024.bea-1.35.pdf) needed about 50 answers per item, even with help from a language model. For 20,000 words that is a million answers. It is more realistic to learn a dozen weights (how much frequency, school grade or rare readings matter) and leave single words mostly alone.

## Can we trust "I know it"?

Not blindly.

- [Stubbe and Stewart (2012)](https://teval.jalt.org/sites/default/files/SRB-16-2-Stubbe-Stewart.pdf): 69 Japanese students ticked about 60 of 120 English words as known and could translate about 30.
- [Garside](https://rikkyo.repo.nii.ac.jp/record/15451/files/AA11599551_38_03.pdf): ten very advanced users overrated themselves by 9 to 13%. He quotes an earlier study where Japanese students did so by about a third.
- In the NTT survey, a notable number of boys claimed every word.

Tests often add invented words to catch this. They carry some information: in the Stubbe and Stewart data they raised the explained variation from 36% to 45%. But the right correction depends on the test and the group, and an invented word has no answer to reveal, so it doesn't fit our cards.

Our card shows the answer before the person grades. That removes some mistakes, such as confusing two similar words. We found no study that measures how much for Japanese reading and meaning together. The honest wording is therefore "words you said you could read".

## What we did not find

- A study of Japanese learners that predicts single unseen words from 10 to 60 answers.
- Good evidence on the exact shape of one person's knowledge curve.
- A freely licensed set of Japanese yes/no answers from many learners.

The nearest large collection of real answers is Spanish: [SPALEX](https://www.frontiersin.org/articles/10.3389/fpsyg.2018.02156/full), from about 170,000 native speakers. It could test the shape of the curve and the first 40 answers on real people. Its data licence is not stated on the download page we checked.
