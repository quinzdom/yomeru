# How hard is a Japanese word?

Yomeru needs to guess how hard about 20,000 words are before anyone has answered a single card. These notes are from reading about twenty studies, December 2026.

## The short version

1. How often a word appears in YouTube subtitles predicts difficulty better than how often it appears in ordinary mixed text.
2. Asking a language model to rate each word helps, but only when its rating is combined with frequency.
3. Even a perfect difficulty list would explain little about one particular person. After a point, listening to that person's answers matters more than polishing the list.

## Where frequency goes wrong

Researchers in Nara counted words in about 100,000 Japanese YouTube videos ([TUBELEX](https://arxiv.org/html/2410.03240)). They compared the counts with difficulty ratings from people who had learned Japanese as a foreign language. YouTube counts matched the ratings at 0.66 (1 would be perfect). The word list we use now, wordfreq, reached 0.61. For how familiar words feel to native speakers, the gap was wider: 0.64 against 0.52.

A follow-up found something even simpler. [Counting how many different channels use a word](https://arxiv.org/html/2501.06536v1) usually beats counting how often it is used. One gaming channel can say a word a thousand times without making it common.

## Can a language model just tell us?

Partly. In a [2025 Japanese study](https://doi.org/10.5715/jnlp.32.1129), 570 words were rated by ten advanced learners. The share of the differences between words that each method explained:

| Method | Explained |
|---|---|
| wordfreq alone | 36% |
| YouTube frequency alone | 41% |
| GPT-4o alone | 50% |
| GPT-4o + YouTube frequency | 58% |

The way of asking mattered. Telling the model to be "an intermediate learner of Japanese" worked much better than giving it no role (50% against 34 to 37%). So did rating one word at a time, with a few examples.

There are traps. In [German](https://pmc.ncbi.nlm.nih.gov/articles/PMC12785658/), a model called taboo words unfamiliar, although everybody knows them, and some old-fashioned words familiar, although few do. A model may also have seen the test data during training. I found no published test of model-made familiarity ratings for Japanese words.

## What makes a kanji word hard to read aloud?

Mostly whether its kanji are read in their usual way. 神 is usually シン in the first position of a word, as in 神経. In 神主 it is かん, and people tend to say しん. [A 2025 experiment](https://doi.org/10.1017/S0142716425000128) with Chinese learners of Japanese found this about as important as frequency. For intermediate learners it mattered most in rare words. Whether the reading was on or kun made no clear difference.

A large [survey of schoolchildren](https://repository.ninjal.ac.jp/records/1292) from the 1980s adds a useful twist. Children could nearly always read a kanji they had been taught in at least one way. But the average for each separate reading was only 58 to 87%, depending on the school year. An easy kanji can have a hard reading, so difficulty belongs to the reading and not to the character. The education ministry publishes a free table showing [when each reading is taught](https://www.mext.go.jp/a_menu/shotou/new-cs/1385768.htm).

Number of strokes matters less than people expect. In the same survey it lowered reading scores for younger pupils, but the effect had faded by high school.

## Hard for whom?

A [test of 971 people](https://www.jstage.jst.go.jp/article/nihongokyoiku/178/0/178_139/_article/-char/en) shows how much background matters:

- Chinese speakers find Sino-Japanese words easiest and katakana loanwords hardest.
- For learners who speak neither Chinese nor Korean, loanwords are the easy ones.
- Korean speakers are in between, and also find loanwords easiest.
- Native speakers find native Japanese words easiest and loanwords hardest.

So no single order is right for everyone. The app should not ask where a person comes from. It can notice from the answers. One caution: knowing Chinese helps with meaning. In the reading experiment, a word that also exists in Chinese was not read aloud more accurately. Our card asks for both.

For people who grew up speaking Japanese abroad, I found no good word-by-word data. That they know spoken words but not the kanji is likely, but here it is an assumption.

## The humbling part

The YouTube counts that explained 41% of the *average* rating explained only [13% of one person's ratings](https://arxiv.org/html/2410.18567). Averages hide personal quirks. Part of that gap is thin data, since each person gave only 30 ratings to learn from.

Learning is even more personal. [A 2026 study](https://aclanthology.org/2026.nlp4call-1.12.pdf) of Anki histories asked how many reviews a word needs before it sticks. Word frequency said almost nothing. The best clue was how long the person had been studying. Similar words already learned were no better a clue than random ones. Only three learners could be tested, so this is a warning and not a law.

"Will you know this word?" and "How long will it take you to learn it?" are therefore different questions.

## What we can use

The YouTube counts have an open licence. The best Japanese data from native speakers does not allow commercial use: [reaction times](https://osf.io/qr2sg), [age at which words are learned](https://osf.io/fawmq/) and [word familiarity](https://github.com/masayu-a/WLSP-familiarity). We can check our scores against it privately, but should not build it into the app. The [learner ratings](https://github.com/naist-nlp/multils-japanese) are open, if we credit them and share under the same terms.

## What nobody seems to have measured

Whether people can both read *and* understand 20,000 Japanese words, one by one, across all levels. If Yomeru records its answers carefully, it could start to fill that gap.
