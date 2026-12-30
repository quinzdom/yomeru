# Yomeru (読める) — design

Working name. Finds out which Japanese words a person can read, teaches the most useful ones they can't, and keeps them with spaced repetition. For any learner, beginner to near-native. An iPhone app.

## Decisions (from the user)

- **IPHONE ONLY (2026-12-23, overrides anything below that mentions a web page or a server).** "let's skip web version, iphone only". No web page, no server. The JavaScript in `engine/` stays as the reference that the test benches use; the app runs a Swift port of it (see "The app").
- **ONE FEED (2026-12-23, overrides anything below or in a task prompt that implies otherwise).** The app has a single mode on a single page: a feed of word cards. There is no test mode, study mode, review mode or results screen. The engine decides what each next card is for; the person only ever does one thing: look, reveal, 読めた / 読めなかった. See "The feed".
- "Knowing" a word = reading AND meaning, together on one card, in Japanese. No English anywhere on cards.
- Beginners get definitions in easy Japanese (やさしい日本語), not English. Easy definitions are written only for words of bands 1 to 3 that have none in 例解学習国語 (241 words, `tools/easy_defs.tsv`, by Claude, not checked by a native speaker; the same file corrects 8 harder words); harder words show a standard definition.
- Test is tap only: see the word, reveal, grade yourself (読めた / 読めなかった).
- **WORDS ARE TESTED INSIDE A REAL SENTENCE (2026-12-23, overrides anything below that says the front shows only the word).** See "Sentences".
- **Personal build: the user's own sources may be used directly (2026-12-23).** The teacher-rated word list, the Anki decks and the dictionaries on this Mac can feed difficulty, definitions, sentences and audio. Everything taken from them lives in `data/local/` with its source named, so a public build could leave it out.
- **RPG-LIKE STATS COME LAST (2026-12-23).** The user asked for them, then said: "the stats is actually not important so let's do that after everything else is done". Nobody works on them, or lets them shape the algorithms, until the rest of the app is finished. The idea is kept under "Stats".
- General modern Japanese.
- Must work with no history. No tuning to one person's data. Personal data (Anki history, commercial dictionaries) may only be used through optional local paths, never bundled.
- UI language is Japanese, short and simple, with furigana on UI words containing kanji when the level is low.

## Settled after the research (2026-12-23)

From `research/ideas.md` (148 papers, each idea checked by a second reader). **Where this section and a later one disagree, this one wins.** The first items are the most important.

**Finding out what someone can read**
1. **Personal traits, not only a level: to be proved, not settled.** The model may be a weighted sum of a few traits (level, `b`, school year, hardest kanji, rarest kanji, word rarity, kana only, loanword, Sino-Japanese), with weights learned from the answers. Groups of learners clearly differ this way, but the gain for one person is small so far: see the correction under "Difficulty is personal". It stays only if it beats a single ranking on learners left out of the tuning.
2. **Links between words that share a kanji or a reading start switched off.** Sixty answers touch only about a quarter of the kanji words, and one real history showed no link beyond `b`. They may come on late (after about 150 answers) if they beat a control matched for time.
3. **`bs` is probably too small.** It is 0.45 of the spread of `b`. Scan 0.45, 0.7, 1.0 and 1.3 times.
4. **Two error rates:** a slip (0.02) and a guess. Sentences can be guessed from, so the guess rate depends on the sentence: about 0.02 for a bare word, 0.05 for an ordinary sentence, 0.15 for a revealing one. One accidental tap must hardly move the estimate.
5. **The range carries a doubt that never shrinks to zero**, fitted last, checked on kinds of learners left out of the fitting.
6. **Whatever steers the choice of cards is also an input of the model** (word rarity above all). Otherwise teaching useful words pushes the count up.
7. **A real top end.** Rarer words are sampled, each standing for several. At the ceiling, say 「◯語以上」 and never a precise number.
8. **The headline number means:** words this person can read in a sentence that does not give them away. It is based on their own judgement, and the app says so.

**Reviewing and teaching**
9. **A recall threshold decides when a taught word is due, not a score per second.** Simulated twice, the score per second taught thousands of words and never reviewed one. The score is used only to rank new words against each other and to order a backlog.
10. **The threshold is swept** over 0.75, 0.80, 0.85 and 0.90 and chosen by the worst case under several kinds of memory. 0.85 is a placeholder.
11. **Reviews first, new words with the time left.** No new word while a learning step is overdue, with a small guaranteed share during a backlog.
12. **Plain text coverage is the default value of a word**, certainly up to 2,000 known words. Credit for words children know, and for rare telling words, are rivals to be tested for stronger readers.
13. **Never judge a feed only with the memory model it uses itself.**

**Sentences**
14. **Level-finding cards use sentences that reveal little.** After a miss, show a clear sentence with the answer. Every sentence gets a class at build time: gives little away, ordinary, revealing.
15. **A new sentence at each review.** People learn more this way though they miss more while practising, so a pass on a familiar sentence counts for less than a pass on a new one.

**After a review by another model (Gemini 4 Neon, `research/gemini.md`), to be tested like everything else**
16. **Never fade or drop old answers.** Choosing words for teaching only leaves the estimate unbiased if every answer stays in the likelihood. Let the person's level drift with calendar time instead, so that the doubt grows between sessions.
17. **A bent knowledge curve.** Besides level and slope, give the curve over `b` a few free bends and give each person their own slip and guess rate with a small prior; integrate on a grid where a bell-curve approximation fails (guessing).
18. **With guessing, the best question is not the 50/50 one** but one with roughly 55 to 65% P(known). Score questions with the likelihood that includes slips and guesses, and put a few early questions near 80% and 25% to learn the steepness.
19. **The recall threshold may depend on the word's value:** higher for useful words, lower for rare hard ones that keep failing.
20. **Bench:** define a learner's frontier by their true chance of knowing a word where the simulator has one, not by a window along `b`, and let the sentence classes be wrong now and then.

**Record from the first card, because it cannot be added later:** sentence id, its class and whether it was seen before; time shown, to reveal, to grade; P(know) just before; the candidate cards with their scores; versions; random seed; whether a rule forced the choice.

### Settled by real learners (2026-12-23)

From 105 people's first answers (187,000) and 133 people's reviews (4.5 million); details in `research/learners_difficulty.md` and `research/learners_memory.md`. The main numbers were recomputed with separate code and agree. These points overrule older ones above and below.

1. **`b` is a weaker guide than assumed.** Its error per word is about 1.7 b-units (1.2 of them carry over to other decks), so `bs` should be about twice as large. The knowledge curve is flat: 0.6 to 0.73 logits per b-unit, steepness between people sd 0.40 around 1. A plain S-curve is enough: no bends, no floors.
2. **Personal traits, from the first answers on:** loanwords first (for people who know English about 2.4 logits easier than `b` says, sd between people 1.2 to 1.7), then other kana words, kanji load, kango, verbs. No kanji links.
3. **Corrections from other learners' answers** (`data/local/learners/word_corrections.json`, 3,349 words) improve the order of words more than any list (AUC 0.67 to 0.79). Add them to `b` in `tools/rate_words.py`, shrunk to about half, because part belongs to the deck.
4. **Error rates:** slips about 0.4%, claims far above the level about 0.6%; plus a small rate for wrong taps in the app. The old guesses (0.02) were too high.
5. **Reviews are FSRS-7 with no fixed gaps** (`engine/fsrs7.js`, the user's decision). It knows minutes as well as days, so every gap comes from the word's own memory. A word is due the same day when its recall falls to 75%, otherwise on the day it falls to 85%. The published numbers expect 70% on the first later day after a miss; people remember 56%. Refitted to 120 real learners' missed words (`tools/learners/fit7.mjs`), first night weighted: 57 to 60% on people left out of the fit. The old next-day rule and measured curve are gone.
6. **A first 読めた gets one check after 3 to 4 weeks,** sooner for words that are hard for the person. Passed: known. Missed: it becomes a taught word.
7. **Recall targets 0.75 (same day) and 0.85 (later).** Best of 16 pairs over four invented memories, 90 days, 180 lives; close to its neighbours and to the old FSRS-6 feed with fixed steps (score 1.038 against 1.033 with the three older memories, 0.912 against 0.900 with the memory fitted to real learners). A personal memory factor (from 50 reviews on) is used for the live count only.
8. **The estimator is judged by real people too:** `tools/learners/judge.js` (93 people, their own answers). An entry must win there as well as on the invented learners.
9. **Contest decided:** `engine/candidates/main.js` is the estimator (`engine/estimator.js`). Invented learners 0.642 (Gemini's entry 0.687, best simple method 0.853); clearly better at predicting real answers too. `doubt` 0.3 and kana mean 0.3 were set on half of the real people and hold on the other half and on held-out invented learners: 90% ranges hold the truth 86 to 93% of the time.
10. **Ratings include the learners' corrections** (point 3; `from_learners` in `tools/rate_words.py`). Order against JLPT unchanged (0.70), real answers predicted much better (AUC 0.71 to 0.78, partly the same people).
10b. **Words too hard in the first 20 do not come up for review (the user, 2026-12-24).** They are shown before the level is known, so after card 20 the missed ones are judged again by the level alone (`prior`): under 30% they are set aside for 30 days like other words that are too hard. Invented people who know 300 words: too-hard words (true chance under 20%) in review 6.3 -> 1.7, fair ones 5.3 -> 4.9; 5,000 words: 3.0 -> 1.9 and 6.1 -> 5.8. Words kept after 30 days: the same (45 people, quick screen). Cutoffs 0.4 and 0.5 threw away too many fair words. With 40 opening cards (10c) the same cutoff holds: 8.3 -> 1.5 and 13.3 -> 11.9.
10d. **The card says whether the word is new (the user, 2026-12-24):** 新しい言葉 in blue at the first meeting, small, above the sentence; a review has a small muted green dot in the same place and no text (the user). It says nothing about how hard the app thinks the word is: that would sway the person's own judgement.
10e. **The definition fits the sentence (the user, 2026-12-24).** The pack keeps every meaning of the chosen dictionary, one sentence each. For each sentence Claude (Opus, low effort) reads it and picks the meaning, with "none fits" allowed (`ios/tools/meanings.py`, answers in `data/local/meanings.tsv`). Where no dictionary meaning fits, it writes one in easy Japanese, labelled Claude; where the word is only a name or a wrongly cut piece there, the sentence is dropped. The Mac's own language model was tried first (`ios/tools/meanings.swift`, about 85% right) and replaced. 統計 also shows the words in review by interval: under 1 day, 1 to 20, 21 or more.
10f. **Sentences the person can read (the user, 2026-12-24).** If a word has a sentence with at most half an unknown word for this person, no harder one is shown (`easy`, `near`, `hard` in `engine/sentence.js`). Where words lack easy sentences, `tools/online_sentences.py --easy` looks for some in public text. `node tools/readable.mjs` measures the result.
10h. **All of 三省堂国語辞典, with its own meanings and examples (the user, 2026-12-24).** `tools/add_sankoku.py` adds the 38,999 entries that the 40,000 words lacked: 78,999 in all. Old words keep their frequency, difficulty and id (`data/build/words.base.json` is the list before). New ones get the same formula and ratings; a spelling shared with a common word gets at most 2% of its frequency. Ids of words that JMdict lacks start with the 9 or 10 digits of the 三省堂 entry. Order of the tools: `build_words.py`, `rate_words.py`, `add_sankoku.py`, `build_local_defs.py`, `build_sentences.mjs`, `ios/tools/pack.py`.
    - Meaning: 三省堂's, one sentence; another dictionary's only where 三省堂 lacks the meaning that the sentence uses.
    - Sentences: 三省堂's own examples of the word first (`own`, up to 8, in turn over its meanings, phrases too), each tied to the meaning it stands under. Once each was shown, all sentences of the word take turns. A sentence whose meaning is not known to be the one shown is left out if the word has another.
    - 三省堂 has hardly any names of people, cities or works: about 0.2% are countries and old provinces.
10i. **What was tapped (the user, 2026-12-24):** a thin line above the buttons for half a second, right and green for 読めた, left and red for 読めなかった. It never holds up the next card.

10j. **Every word people in Japan know (the user, 2026-12-24).** `tools/add_more.py` adds the words, idioms, people and places of 例解学習国語, 明鏡, 新明解 and 大辞林 and 3,300 modern names (`data/local/names.tsv`: companies, entertainers, works, stations; made by Gemini, readings checked): 258,802 words in all. Frequency comes from counts in Wikipedia, web and subtitle text. For 12,000 of them Claude judged what share of adults knows the word; that share weighs 80% of the difficulty and the formula 20%. Obscure words stay and come last; those marked `far` (165,000) get no search for sentences, only the reading and the meaning. They also stay out of the estimate and are never measuring questions (`far` in main.js, band 7 in the pack): a small chance on each of 165,000 words had added 47,000 to the total. One that was answered counts like any other. Order of the tools: `build_words.py`, `rate_words.py`, `add_sankoku.py`, `add_more.py`, `build_local_defs.py`, `drop_undefined.py`, `build_sentences.mjs`, `ios/tools/pack.py`.

10k. **The limit for new words stays at 0.9 (2026-12-24).** Compared on 8 x 90 simulated learners over 90 days, with the rule fixed before: for people who know 25,000-45,000 words, 0.85 gives 3% more words an hour but 13% less text covered, 0.7 gives 6% more and 39% less.

    Again for people who know 52,000-69,000 of the 93,000 words (384 learners, 90 days, 25 minutes a day at the user's speed): 0.95 gives 8% fewer words and 21% more text covered, 0.85 +5% and -15%, 0.8 +8% and -25%, 0.7 +8% and -42%, 0.5 +15% and -65%. No limit is better at both, so 0.9 stays. At 0.9, 28% of all cards are words already known.

10l. **When the word comes back (the user, 2026-12-24)** stands in small grey type under each button once the answer is open, only with 詳しい情報 on. A light vibration confirms each answer; 答えたときの振動 turns it off.

10m. **Swipe mode (the user, 2026-12-24):** スワイプで答える in the menu, off by default. Up is 読めた, left is 読めなかった; left on a closed card opens the answer first. No header and no buttons, only ••• at the right (the user had the speaker and 戻る buttons removed; 言葉を聞く is in the menu, and swiping down goes back); the answer directly under the sentence. Old and next card glide as one strip at the speed of the finger, also with Reduce Motion, and a new touch never waits for the glide.

10n. **More of swipe mode (the user, 2026-12-24):** on an open card a tap on the left or right half answers too, as in the normal mode. Only a swipe glides; after a tap, also on 戻る, the next card is there at once. A swipe down is 戻る, as in TikTok. Each action has a short soft sound made in code (`Chime` in `Speaker.swift`): two notes up for 読めた, one low note for 読めなかった, two notes down for 戻る. Silent with the ringer off, music goes on, スワイプの音 in the menu turns it off.

10o. **Text can be selected (the user, 2026-12-24):** a long press on the sentence, the word or the meaning; the system's menu copies, looks up and translates. Furigana is not part of the text. A tap that lets go of a selection answers nothing, and the card does not move while text is selected.

10p. **The estimate shows its range (the user, 2026-12-24):** small under the number at the top, and in 統計. It is the middle 90% of what the answers allow.

10q. **No recordings, a fifth of the space (the user, 2026-12-24: "Delete audio", "Use less space").** 言葉を聞く uses the voice of the phone. `squeeze` in `ios/tools/pack.py` stores the word list as compressed columns and everything else about a word in compressed chunks of 64 KB: 49 MB instead of 428, with every word, definition and sentence the same.
10r. **20 measuring cards on request (the user, 2026-12-24: "Give me 20 estimator cards").** 20枚で測り直す in the menu: the next 20 cards are measuring cards, before any review; each says how many are left, and the new estimate stands at the end. An event `measure` in the log, so undo and export keep it. Only in the Swift app, not in the JS engine. 統計 has three parts, each with a line that says what it counts (the user: "doesn't make sense to me"): 読める量 (the estimates), 答えたカード (cards, share 読めた, time; today and all), 復習している言葉 (by the time to the next review).
10s. **How many words of the list a typical adult knows (2026-12-24):** about 67,000 of the 93,000 that count, by judging a random 240 of them and the shares Claude had given 10,700 more: 91% of the first 40,000, 56% of the 三省堂 additions, about two thirds of the later ones. About a fifth of the 165,608 `far` words would be understood too, mostly compounds that explain themselves.
10t. **The menu (the user, 2026-12-24: "Organize the menu better"):** 統計, 言葉, 漢字 in a row; measuring; このカード (listen, hide the word, hide the sentence); 設定 (text size, swiping, sounds, vibration, sources) and データ (export, import, start over, credits) as submenus.
10u. **詳しい情報 (the user, 2026-12-24):** also decides whether the review times (10l) show. the setting that was 出典を表示, off by default. Under the meaning, once the answer is open: place in the order of frequency and how often it stands in text, origin and part of speech, the chance the app gave before the answer, earlier answers, why the card came, and the sources. Rank 1 is the most common of the 258,802 words; beyond 10,000 it is rounded.
10z. **Two modes: Based and Brain rot (the user, 2026-12-24).** Chosen in the menu; one feed and one set of answers behind both. This replaces the look of 10m and 10n; the gestures stay.
    **Based** copies the study screen of Anki 26.9 (photographed in an empty profile): the sentence in the middle with the word bold, a rule over the answer, and a bar with round buttons. Anki's row of links at the top was too much (the user, the same day): only back and the menu are left there, and 統計, 言葉 and 漢字 open from the menu. Black on white or white on black, as the phone is set. The only colours are Anki's own blue (new) and green (review), in the bar beside "cards today / goal". Two buttons, not four; the next review times stand over them only with 詳しい情報 on.
    **Brain rot** is mock-up C: the whole screen blue for a new word, green for a review, black type, centred as in Anki, the word in a black box, no rule. At the right a ring for the day's goal (opens 統計) and the menu; at the bottom what each swipe does. New words and measuring cards say so over the sentence; a review says nothing, in either mode. The parts of the card stand 32 to 48 pt apart. The day's goal is a page of its own, left with a swipe or a tap; time on it is not counted as thinking.
    **メインの色** (設定): 青 (default), 紫, ピンク, 赤, オレンジ, グレー. It colours new words in brain rot mode and the charts and maps in the sheets. Green stays for reviews, and Based keeps Anki's colours. On the open card the box behind the word turns from black to white (the word from white to black), the reading is black, bold and smaller than the sentence (24 pt to 32; white was tried and dropped), the definition 19.5 pt.
    **Measuring cards are yellow (the user, 2026-12-25)** in brain rot mode, with 測定 over the sentence instead of 新しい言葉; in Based that word is amber. An answer fills half of the bar at the bottom for 0.8 seconds: the right half green for 読めた, the left half red for 読めなかった.
    The vocabulary estimate moved from the header to the top of the menu, and is in 統計.
    Gestures of brain rot mode (the user, 2026-12-24): swipe up or right 読めた, left 読めなかった (a closed card opens first), down 戻る. A tap anywhere opens the answer; then the left half is 読めなかった and the right half 読めた. (For a day a left tap rejected a closed card at once; taken back by the user, 2026-12-25.)
    **No waiting for the next card (the user, 2026-12-24).** Both possible next cards are made while the current one is read (`Brain.nextCard`), and the answer shows one at once; it is stored right after, and everything around the card is filled in later. If that card is not ready yet, or is older than two minutes, it is chosen after the answer. Sounds start off the main thread. The delay is in the log: `ts - shownAt - gradeMs` of an answer (about 94 ms with the sounds before this, 1 ms without them).
10zh. **Two graphs after Anki (the user, 2026-12-26: "Add graphs like these two", with pictures of 学習 and 復習間隔 in Anki).** In 統計, `ios/Yomeru/App/StatsCharts.swift`. 学習: every answer in 1 month, 3 months, a year or in all, stacked as reviews (the first of the day), repeats on the same day, new words and measuring cards, in the colours of the cards; the running total as a pale area behind it and a thin line over it, with its own numbers at the right as in Anki; days with answers and the averages. The averages start at the first answer, not at the start of the period. 復習間隔: words by the days from their last review to the next, a month or all, with the median of all. A tap on a bar gives its numbers. Anki's 50% and 95% are left out.
10zg. **Chapter times, and the blue icon (the user, 2026-12-26: "Add chapter times", "do the icon").** On the novel page each book, the whole book and each chapter say how long the words still to be shown will take: words left times the seconds a new word takes on the day it is first shown, repeats that day included (`Brain.Diary.newPace`: last 14 days, starting at 10 seconds with the weight of 20 words; 722 taught words on the phone took 8.5). Reviews on later days are not in it, and the page says so. The icon is the one of the App Store, `appstore/icon-1024.png`, made by `appstore/source/icon.swift`; `ios/tools/make_icon.swift`, which drew the old one, is gone.
10zf. **One look (the user, 2026-12-26: "remove anki mode").** Based is gone, with its bar, buttons, colours and the picker in the menu; Brain rot is the app. What 10z and later entries say of Based no longer holds. VoiceOver, which used to fall back to Based because it keeps swipes for itself, gets plain buttons in place of the hints at the bottom. The time left is not on the card screen by itself ("keep remaining time off of the home screen. it should switch between the number and time if i tap it"): a tap on the ring changes between how many and how long, starting with how many at each launch. The ring no longer opens 統計; the menu does.
10ze. **Time left (the user, 2026-12-26: "Add estimated time remaining and add estimated time for future days").** One due word takes the time of all its answers that day, repeats after a miss included: the person's last 14 days (`Brain.Diary.pace`), starting at 10 seconds with the weight of 20 reviews (73 reviews on the phone took 10.0). Reviews left today times that: in the ring after a tap (10zf), and beside the big number in 統計. Rounded to a minute up to 10, then 5, over an hour 10. Nothing is shown when no review is left.
    これからの復習 is now a forecast (これからの復習の予想), with minutes under each day. Due dates alone said 0 for every later day while 161 words were due today. `Feed.forecast` plays the next 7 days through up to 10 times with the chances and schedule of FSRS, every review done; against days really played by the feed: 70 55 40 37 40 38 34 and 70 56 42 36 40 39 34 (`forecastMatchesPlayedDays`). New words still to come are not in it, so days with many new words bring more. Only in Swift: it changes no card.
10zd. **Difficulty of a book, 0 to 100 (the user, 2026-12-25; after jpdb.io).** `tools/book_measures.py` counts rare words, sentence length, kanji not taught at school and old grammar; `tools/book_difficulty.py` weighs them 40/35/15/10 and adds 9, which puts the result on the scale of jpdb.io (trained there on readers saying "X is harder than Y"). On ten books in both lists it misses jpdb by 9 on average (7 where the fit has seen the book). Average and 90th percentile of the passages, as jpdb shows. 万延元年のフットボール: 73, hardest passages 87. Not in the app; the ratings of all of the user's books are in `data/local/jpdb/my_books.json`.
10zc. **万延元年のフットボール (the user, 2026-12-25: "I need to read 100%", "I need to see the words in app first", "Use them in the books sentence").** The novel's words come before all other new words (after the reviews; no level cards meanwhile), in the order in which they first stand in the book (the user: "Yes, show the words in the order they're in the book"; first it was repeated words before single ones, and look-alikes apart), each in a sentence of the novel. Left out: words the estimate puts at 90% or more. Always shown: the novel's own spellings that are not in the list and have a kanji the listed spelling lacks (躰, 縊る, 撲り殺す); they join the list at run time with ids "90…". **Second novel, 四畳半神話大系 (the user, the same day), and any number more:** they are listed in `tools/books/books.json`; one at a time is followed. `tools/build_book.py ID` makes `book-ID.json` (in the app only; not on GitHub); analyser mistakes are put right in `tools/books/fixes.tsv` and `tools/books/ID/fixes.tsv`, meanings no dictionary has are in `tools/books/ID/extra.tsv`, the meaning of each word in its sentence was picked by Claude (`data/local/novel/ID/meanings.tsv`). About 50 fragments of the old letters and documents quoted in the book have no card. The page opens with the share of the running text the person can read now and about how many words it takes to 90, 95, 98, 99 and 100%, counted in the order the app teaches them (after jpdb.io; the user: "Yeah, add that feature to the novel page"); each chapter shows its own share. Page in the menu: the whole book and each chapter with a bar that is full when no word is left to show, and a switch. A new word says over its sentence which chapter it is from and how many words are left there (the user: "and my progress to getting to every word"). When the last word of a chapter has been shown, a message says so once and names the chapter (the user: "The app should tell me when I look at every word in a chapter").
    **Fuller definitions (the user, the same day: "You could probably just put the full dictionary definition on … pick a dictionary with relatively short and readable definitions").** This replaces "one sentence only": the meaning that fits the sentence stays large; the other meanings of the entry (三省堂) stand under it, smaller, on every card.
    **Answer time** was tested on the user's Anki history (45,539 reviews, judged on the latest 40%): slow passes are forgotten a little sooner, AUC 0.601 to 0.612, no clear gain in the largest deck. Not used; test again on Yomeru's own times after a few thousand reviews.
    **GitHub:** public repository quinzdom/yomeru (its first, private version is quinzdom/yomeru-original); `.gitignore` keeps data, books, dictionaries, fonts and the packs on the Mac.
10zb. **統計 is plain (the user, 2026-12-25: "Radically simplify the stats page", then of a single screen with three lines: "Not that simple").** This replaces the page described in 10x, 10y and 10za. In order: the reviews left today with a bar, and the goal; レベル (school year for 漢字 and how far to the next, words readable, words learned, share of reviews read in the last 7 days); cards answered on each of the last 7 days; first reviews due on each of the next 7; the calendar. No explanations, no 30 days or year, no memory breakdown, no time or averages; the goal is set in 設定. `Brain.maturity` stays in the engine, tested.
10za. **School year on 統計 (the user, 2026-12-24: "Stats page should show me my grade level").** Under today's cards: one school year, from the number of 常用漢字 the person can read in words, against the number of kanji of each 漢検 level (80, 240, 440, 642, 835, 1,026 for 小1 to 小6, 1,339 中学在学, 1,623 中学卒業, 1,951 高校在学, 2,136 高校卒業; kanken.or.jp), and how many are left to the next. These are real standards, not Claude's ratings, which stay out (10y). No year for vocabulary: there is no survey on our word list. 漢検 also asks for writing, and compares with what is taught, not with what pupils know.
10y. **統計 after Anki's page, and a goal a day (the user, 2026-12-24).** Studied Anki 26.9's own page on a copy of the user's collection. Taken: Today, Calendar, Reviews (cards a day, 7 days / 30 days / a year, tap a bar), Future Due (two weeks), Card Counts (one bar in three greens) and Retention (reviews of a word last answered on an earlier day). Left out: difficulty, stability, retrievability, hours, buttons, added cards; nothing to act on. `ios/Yomeru/App/StatsSheet.swift`, `Brain.diary`, `EventLog.days`.
    **Reviews left today (the user, 2026-12-25: "it should only include the first review of the day. I only need to do the first review").** The ring in Brain rot, the head of 統計 and 今日の残り count the words whose review is today or earlier and that were not answered today yet (`Feed.coming`). A word that comes back the same day does not count and still comes; 統計 shows those on a line of their own. The ring fills with the first reviews done. The one later check of words passed at first sight counts too, and is due from the start of its day (`check` in `simple.js` and `Feed.swift`), so the number never goes up during the day by itself. The goal in cards a day stays, in 統計 and as the page that celebrates it. Based still shows cards / goal.
    Goal: cards a day, 50 at first, 0 for none, in 統計 and 設定. A thin line above the card fills up; reaching it draws a green check over the next card for about 2 seconds, with a buzz (and a chord in swipe mode), once a day, and never blocks an answer. Days that reached it stay green in the calendar whatever the goal is later (`goalDays` in UserDefaults, not in the export).
    The school years of 10x are out again: the user, rightly, does not trust Claude's ratings as data on real pupils. 常用漢字 is a count out of 2,136.
10x. **Progress (the user, 2026-12-24: "some kind of progression system so it feels like I'm making some progress every day and every week and over time").** At the top of 統計: words learned (missed, then read for the first time on a later day; once per word, never taken away) for today, 7 days with a bar a day, and in all, with the next round goal (10, 25, 50, 100, 250 …); and a school year for kanji and one for vocabulary. Kanji: the 常用漢字 they can read in words, against the kanji taught by the end of each year (after primary school the numbers of 漢検 4級, 3級, 準2級, 2級). Vocabulary: the share of the counted words they can read, against the share an ordinary pupil can read at the end of each year (小4 12.8%, 小6 27.4%, 中2 43.5%, 高1 53.8%, 高3 62.0%, 大卒 72.7%). Those shares come from two blind Claude ratings of 900 words (`research/school_years.tsv`; raters agree 0.87 to 0.96), no real pupils. The first try, NTT's survey of pupils, said 大4; the user doubted it. Their own 575 first answers fit the end of 高3 best (81% right; 高1 would get 73%, 高3 82%, 大卒 91%; 90% range 高2 to 高3). Both are estimates and can go down. On a card that makes a word learned, 覚えた 今日N語 shows for a moment. No streaks, no points. The kanji number in 統計 now counts 常用漢字 only (it said 2,700, mostly summed small chances of rare kanji).
10w. **No words written only in kana (the user, 2026-12-24).** Words with kana and no kanji (katakana, hiragana or both) are not in the app: no cards, not in the estimate, the word map or 頻度. `only_kana` in `ios/tools/pack.py`; `words.json` keeps them. They still stand in sentences and definitions, with their difficulty. Numbers of words elsewhere in this file are from before.
10v. **Measuring cards have a sentence (the user, 2026-12-24).** 追手 (おうて) came as a bare word, with nothing to say which reading was meant. The pack marks the words with a sentence (`asks`; 75,216 of the 93,194 that count) and only those are questions about the level. Meanings also no longer repeat the word (城の正面。追手。 -> 城の正面。): `names` of `one_sentence` in `ios/tools/pack.py`.
    Tried, not used: words missed on measuring cards never go to review. 360 invented learners, 60 days: 3.4% fewer words kept, 4.2% more text covered.
10g. **Word map (the user, 2026-12-24: "like for kanji, but make it helpful").** 言葉 in the ••• menu: all words from the most common to the rarest, a square per 100 with the share the person can read, and per band about how many they cannot. A square opens its words, least likely first; the reading and meaning show only after a tap, so that looking does not spoil later cards. Looking changes nothing in the estimate.
10c. **A mixed opening, and the estimate is one number (the user, 2026-12-24).** 10 level cards (the user's number; 15 and 20 measured the same), then every second card is a level card until there were 25 (about card 40; the user, 2026-12-24); reviews and new words between them. 94 real learners: the count misses by 7.1% of the list after 20 questions, 5.3% after 40, 4.7% after 60; bias +0.1, +1.1, +0.8, so nothing is corrected (invented learners read +4% high, real ones do not). In the feed (90 invented learners), miss at card 60 and 200: 20 level cards 6.3 and 5.1%, 40 in a row 4.4 and 4.0%, mixed 4.6 and 4.3%; with 15 first: 4.7 and 4.2%. The price against 20 level cards: words kept -1%, coverage kept -3% [-1, -5] after 30 days. 20, 25, 30 and 40 level cards (10 first, 180 invented learners): miss at card 60 5.4, 5.3, 5.2, 4.9%, at card 200 5.1, 4.4, 4.6, 4.4%; coverage kept against 20: 1.00, 0.99, 0.98. A word missed on these cards waits while its chance looks under 30% and is judged when the opening ends. The app shows 測定中 for 40 cards, then 約N語, rounded to 1,000 (500 under 10,000, 100 under 1,000) so it doesn't look more exact than it is (the user); the range is kept inside the engine.
11. **Feed decided:** `engine/feeds/main.js` (20 lines on `simple.js`): 20 level cards; due reviews, most frequent words first; the one later check; new words by text share x chance of being new per second; every 20th first-time card a level card. With FSRS-7 (point 5) and the 40,000-word list, 90 new people: over 90 days words kept +33 to +43% and text coverage +1 to +11% against "test, then the list with FSRS"; over a year +28 to +31% and +10 to +11% (the same feed on FSRS-6 with fixed steps: +11 to +21% and +4 to +9%). Dropped for lack of gain: daily limit, easy cards after misses, valuing rare words more, personal memory pace, giving up on hard words, level drift over days (it made the live count worse).
12. **Simulations run on Modal** (`tools/modal/run.py`: one line per job); builds that need private files or macOS run on the Mac.

## Ground rules

- No npm or pip dependencies. Node 24 (`node:sqlite`, `node:http`, `node:test`), Python 3.13 stdlib. No git init, commit or push. No further downloads.
- Files in `data/raw/` are untrusted data: read them, never execute; run Python with `-I`.
- Read-only: `~/Documents/yomu` (JMdict/KANJIDIC2 in `data/raw`, built SQLite in `Yomu/Resources/dict.sqlite`, the user's commercial dictionaries in `data/dictionaries`). Never touch Anki's own folder.
- iOS 26 or later, iPhone, portrait. Swift, SwiftUI, no packages from outside.

## Layout

    engine/   the reference in JavaScript: rng.js estimator.js feed.js fsrs.js sentence.js
    ios/      Engine/ (Swift package, the same logic, tested on the Mac), Yomeru/ (the app), tools/ (golden cases, data packer, build scripts)
    tools/    build_words.py, build_sentences, book_sentences.py, bench/, feedbench/
    data/     raw/ (downloads), build/ (open data), local/ (from the user's own books, decks and dictionaries)
    tests/    *.test.js

## Data contract: data/build/words.json

`{"meta": {...sources, licences, counts, coverageCurve}, "words": [Word]}`, sorted by `rank`:

    id     string   JMdict sequence + "|" + surface
    w      string   surface form as normally written (kana if usually kana)
    r      string   main reading, hiragana (katakana for loanwords)
    rs     string[] other accepted readings
    z      number   Zipf frequency (wordfreq)
    p      number   share of running text, for coverage
    rank   int      1 = most useful
    origin "wago"|"kango"|"gairaigo"|"mixed"
    segs   [[text, reading]]   per-kanji alignment where possible: 発生 -> [["発","はっ"],["生","せい"]]
    comps  string[] kanji+base reading keys, e.g. ["発:ハツ","生:セイ"]; [] for kana words
    b      number   prior difficulty in logits, 0 = middle of the pool, higher = harder
    bs     number   prior uncertainty (sd) of b
    lv     1..6     estimated band: 初級前半 初級後半 中級前半 中級後半 上級前半 上級後半
    pos    string

defs.sqlite: `defs(word_id, src, kind, text, ord)`; kind = "easy" | "standard"; src = "yomeru" | "jawiktionary" | "wnja". Every word in words.json has at least one Japanese definition: from an open source here, or, in this personal build, from the user's dictionaries in `data/local/defs.sqlite` (same table plus `furi`, JSON [[text, reading or ""], ...], and kind "easy" for 例解学習国語). Text is plain text, one sense per row, no English.

Word choice: vocabulary a dictionary user would look up. Exclude particles, auxiliaries, inflected forms, single-kana, names, numbers, symbols, archaic and vulgar-slur-only entries. wordfreq tokens are MeCab short units, so surfaces must be matched carefully to JMdict entries, homographs handled (人気 にんき/ひとけ), and spelling variants merged. Target about 40,000 words (raised from 20,000 on 2026-12-23).

**Why more, and what was missing.** The first build (22,000 words) lacked very common words: some because no open definition existed (もう一度, 生き方, 直後), some because rules dropped them (以下, 以外, 数, 王, 蚊, カレー). And it was too small at the top: an NTT study puts the median Japanese twelve-year-old at about 19,000 words and a sixteen-year-old at about 38,000 (counted differently, but the scale is clear), so a strong reader would hit the ceiling. Country, continent and language names and the basic numbers now belong in the pool too; people's names and small places still do not. **Everything downstream must work for any pool size up to 50,000 and stay under 50 ms per question.**

Difficulty is NOT just frequency. Sato (2014): only 33% of the top 1,000 words of easy books are also in the top 1,000 for difficult books. `b` combines log frequency, kanji school grade / 常用 status, kanji frequency, number of kanji, irregular readings (熟字訓, rare readings), and origin (Lee & Hasebe 2016: kango marks harder text, wago easier). Document each weight and where it comes from. They are expert priors, not fitted values, and the report must say so.

### Difficulty check (2026-12-23)

`b` was compared, privately on this Mac, with a list of 17,908 words that teachers sorted into six levels. The user has since said to use it directly for difficulty in this personal build, so it is now also a source: see "Difficulty is personal". The numbers below were measured before it was used.

First draft, 13,599 shared words: rank correlation 0.575 for `b`, 0.456 for frequency alone (an earlier draft gave the same picture). Two words from different levels came out in the right order 77% of the time, against 71%.

Where the draft was wrong, and the general rules that answer it. Each has a reason of its own; the sizes are round judgements.

1. Words of three or more kanji came out far too hard (郵便局, 誕生日, 電話番号). The tokeniser splits them, so their counts are too low, and most are built from known words. Drop `extra_kanji`; lower them by 0.8.
2. Everyday and classroom words are rarer in text than in life (切符, 傘, 宿題). `basic` -0.6 becomes -0.9, `everyday` -0.9 becomes -1.35.
3. Adverbs and connectives are everywhere in text, but their meaning is hard to pin down (そもそも, もしくは). Add 0.5. `kana_only` 0.35 becomes 0.75.

On the half of the words not used to compare options, agreement rose from 0.568 to 0.589. The three problems were first seen on the whole list, so that half is not fully independent. Tried and rejected: scoring a long word by its hardest part (0.578); knowing 花 and 言葉 is not knowing 花言葉.

Limits: the teachers rated words, not spellings, so 椅子 is rightly harder here than いす is there. No real learner's answers are involved yet.

### Difficulty is personal (2026-12-23)

Tested on one person's 3,227 first-ever Anki answers (private copy, aggregates only). Chance that a missed word is rated harder than a known one, 0.5 being useless: `b` 0.68, teacher level 0.65, school grade of the word 0.58, grade of the hardest kanji 0.71, rarity of the rarest kanji 0.76. Adding the teacher level to `b` did almost nothing for this person. **Letting the person have their own mix of the ratings did a lot:** learning from 30 / 60 / 200 / 1,000 answers and predicting the other words, a single ranking stayed at 0.68 while a personal mix reached 0.72 / 0.74 / 0.77 / 0.78, with better probabilities too (log loss 0.614 against 0.653 at 60).

**Correction, same day.** Most of that gain came from the textbook's order. It teaches common kanji first, so rare kanji and late dates go together. Comparing only words first seen in the same month: one ranking 0.713; personal mix 0.724 after 60 answers, 0.734 after 200, 0.735 after 1,000. The hardest and rarest kanji alone drop from 0.71 and 0.76 to 0.64 and 0.69, below `b` at 0.71. So the honest gain for this person is about 0.01 after 60 answers and 0.02 after 200. Two published studies point the same way: personal weights over word frequency gained 0.14 percentage points (Ehara et al. 2018), and a model of the group average served individuals as well as a personal one (Nohejl et al. 2024). **Report every result on this history within months, never over all pairs.**

Limits: one person, one textbook that is itself ordered by kanji. The size of the gain will differ for others; that ratings should be weighted per person agrees with the research (Chinese speakers, heritage speakers and school-taught learners find different words hard).

**So:** every word carries its separate ratings, and the estimator learns how much each one matters for this person, starting from the average mix `b`. In the Gaussian process that is one linear term per rating, `sum_k s_k^2 x_k(i) x_k(j)`; in a response model, one extra random slope per rating. It must be shown to help, or be left out. Columns, in words.json as `x` (standardised over the pool, 0 = average or unknown):

    x.t   teacher level (list the user supplied; 1-6, missing for about a third)
    x.g   school year in which the word is taught (例解学習国語, 1-6, or not listed)
    x.kg  school grade of its hardest kanji
    x.kf  rarity of its rarest kanji (log newspaper rank)
    x.z   rarity of the word

`x` is added after the word data is final. Candidates must work with or without it, and must report how they do in both cases.

## Sentences (2026-12-23)

The user: "words should be presented within a real sentence when testing."

- The front of every card, first-time or review, shows a real sentence with the word marked. No furigana on the marked word. Other words get furigana when this person probably can't read them, so the marked word is the only thing being tested.
- Real means written by people: the decks, dictionary examples, Tatoeba. Never generated.
- **One unknown at a time.** Prefer a sentence whose other words this person can read (high P(know)), 8 to 35 characters, natural, using the word's most common sense and the right reading.
- The sentence must not give the answer away (no reading in brackets, no definition next to the word).
- Change the sentence between reviews, so the person learns the word and not the sentence.
- Context helps people guess. A 読めた is therefore slightly weaker evidence than for a bare word: the estimator needs a small guessing probability besides the slip probability.
- Words with no good sentence yet are shown last in the queue for new words, and as a bare word only if nothing exists. Report how many there are.

### Books (2026-12-23)

The user: "you could look at my japanese epubs for sentences also". `python3 -I tools/book_sentences.py` has already taken about 100,000 sentences from 39 of their e-books into `data/local/books/sentences.jsonl` (list of books in `books.json`, counts in `report.md`). One JSON row per sentence, in the row shape the other sources of `tools/build_sentences` use, with `src` "book", `ref` "<book id>#<n>", `rubies` (the furigana printed in the book, so checked by an editor), and three extra fields: `era` modern or older, `talk` true for a line of dialogue (often without a full stop), `dep` 0 to 3, the number of signs that the sentence leans on the one before it. **The bank must include them.** An auditor who finds none reports that first, and the repairer adds them.

- They matter most for rarer words: about 63% of words ranked 10,000 to 16,000 and 51% of those ranked 16,000 to 22,000 occur in them (rough count by spelling). More books keep arriving: `--scan` lists new ones, and after adding them to `books.json` the bank is rebuilt.
- Modern books first. The older ones (Soseki, Kawabata, Mishima, Oe) only for words that have fewer than three good modern sentences.
- `dep` 0 first; 2 or 3 only when there is nothing better.
- Prefer sentences without names. A name that stays gets furigana, taken from the first place the same book gives it.
- At most two uses per word from one book. The back of the card names the book and its author.
- **Adult content is kept and flagged (2026-12-23, overrides any task prompt that says to drop it).** Such sentences and words carry `adult: true`, in the bank too (column `adult` in `sent`), so that a version for other people can hide them. Nothing sexual about children or teenagers is ever taken: the extraction leaves those passages out (books marked `minors` or `young` in `books.json`); do not take them from the books another way.
- Only a real occurrence of the word counts, with the right reading: use the printed furigana as evidence, and drop the row when it contradicts the analysis.

## The feed (engine/feed.js, built by whoever builds recommend.js)

`next(state, now, rng) -> { word, purpose }` picks one card at a time. `purpose` is internal and logged, never shown as a mode.

- **Every first-time card is a question and a lesson at once.** 読めた: evidence for the estimate, word marked known, not scheduled. 読めなかった: evidence too, and the person has just seen the answer, so if the word is worth learning now (near the edge, useful, room in the learning load) it enters FSRS on the spot. If it is far too hard or rare, it is parked and may return when the person's level reaches it. A miss is never punished with a pile of hard words.
- **One objective for all cards (overruled for reviews against new words, see "Settled after the research", 9).** Compare, per second of effort: (a) a due review: recall value lost by waiting; (b) a first-time word: learning value (see recommender) plus information value (how much the answer sharpens the estimate). Information value dominates at the start, when the level is unknown, and fades by itself as uncertainty falls. No hard switch from "testing" to "teaching"; if a schedule or weight is needed, derive it or tune it in simulation and show it beats a simple two-phase rule.
- **Learning load, not a wall.** Pace by the number of words in early learning and by recent recall, not by ending the session. When the load is full, the feed continues with reviews and with first-time words the person probably knows (useful evidence, feels good), so it never runs dry and never says stop. It may show a quiet line that today's words are done.
- **Mix.** Words just missed come back after a gap of several cards (set by FSRS-7, at least a minute). No long run of misses (aim for at least 60% 読めた over any 20 cards after the first 15, and measure it), no two look-alikes close together, no long run of one purpose.
- **Two answers everywhere.** FSRS receives Again / Good only. The scheduler must work well with two grades; check in simulation what is lost against four. The four-grade code stays available.
- **The estimate is always live.** Known words = sum of P(know) over words never taught + sum of current FSRS recall probability over taught words. Show the 90% range after the 20 opening cards and one number once the range is reasonably narrow, then update calmly (no jumping about after each tap).
- **Knowledge changes.** People learn outside the app and learning one word helps with others, so the level may drift with time (never by giving old answers less weight, see 16). A taught word's later reviews are evidence about that word's memory, not about untaught words.
- **Selection by purpose must not bias the estimate.** Words picked for teaching are ones expected to be missed. Conditioning on all answers (likelihood) handles this if the model is right; test it with learners where the model is wrong. The estimator therefore must accept answers for any word, not only ones it chose.
- **Returning after a break:** a large backlog is spread out by value, and never shown as a daunting number.

Compare in simulation over at least 90 days: this feed; "60-question test, then frequency order with FSRS" (the obvious two-phase app); a JiKen-style feed. Report words and coverage gained per hour, accuracy of the live estimate at 20, 60, 200 and 1,000 cards, wasted cards, and share of 読めた.

## Stats (engine/stats.js, 2026-12-23): LAST, after everything else

**Built (the user, 2026-12-24): a plain table in the menu, 統計.** Words studied, 読めた, 読めなかった and time, today and in all. Answers taken back do not count; a card counts for at most a minute (`EventLog.stats`). Beside it 漢字: all 3,065 kanji of the list in school order (years 1 to 6 in the order of 学年別漢字配当表, the rest of 常用漢字表 in its order, then the others, the most common first; `ios/tools/school_order.txt`, from Japanese Wikipedia, checked against the grades of KANJIDIC2; the user, 2026-12-24), in ten steps from navy through the app's blue to white (the user's choice among six palettes, 2026-12-24). The shade is the chance to read a word with that kanji, the mean over its words weighted by how common they are (`Brain.kanji`); a tap shows the number and three words. It shows from the first card on (the user, 2026-12-24), marked as rough before 20 answers. It is an estimate from words, not a test of kanji: no data on kanji alone was used to check it.

**The larger plan: not now.** Nothing below is a requirement for the estimator, the feed, the word data or the test bench. It is a plan to pick up at the end.

The user: "this app should have an rpg-like stats display for the learner's level or percentile ranking in different categories". It opens as a sheet when the line at the top of the feed is tapped, like the status window of a role-playing game. There is nothing to start or finish in it. Every number comes from the same model as the feed: no separate points for tapping.

**Level.** `Lv = floor(99 * sqrt(words / 40000))`, at most 99, where words is the current estimate of the words this person can read. Each level needs a few more words than the last: about 90 at level 10, 330 at level 40. The old test guidelines put N5 near level 14, N4 near 19, N2 near 38 and N1 near 49. The bar shows the way to the next level in words.

**Categories.** Each word carries `cat`, a list of category ids. Candidates: everyday life, society and news, learning and science, literature, loanwords, words whose kanji are read in an unusual way, set phrases (idioms, four-character words, sound words). Keep the six to eight that (a) have at least 300 words spread over easy and hard, (b) can be assigned from data and not by taste, and (c) real people really differ in, beyond their overall level. Report (c) from the real learners, and drop a category that fails it, however attractive its name.

**The level of a category is on the same scale.** It is the level at which a typical person knows this share of the category, so someone with even knowledge has the same level everywhere, and the shape shows real strengths. Never compare raw shares: a category full of rare words would always look weak.

**Honest by construction.**
- A category starts at the overall level and moves only as far as the answers in it allow (partial pooling, the spread between categories learned from real people). Without this the window would show mostly luck: with 60 answers and seven categories there are about nine answers in each.
- It shows "?" until its 90% range is at most 12 levels wide, then the number with its range drawn faintly on the bar.
- A level goes up when the model is at least 80% sure it has been reached, and down only when it is 90% sure it has been lost, so it does not flicker. Taps alone never raise it.
- When the time comes, the feed may count the doubt about categories as a small part of what a card can teach it, so "?" disappears by itself, if that costs the main count almost nothing.

**Percentiles only against a named group of real people.** Never against simulated learners.
- Memory, speed and regularity: against the people in the public Anki data who study Japanese (294 found; see `research/real_learners.md`).
- Overall level: the JLPT level and the Japanese school year it corresponds to, with "about".
- Categories: levels only, until Yomeru has at least 200 users of its own or the Anki learners prove good enough for it.

`stats(state, now) -> { level, words, lo, hi, toNext, cats: [{ id, level, lo, hi, shown, answers }], habits: [{ id, value, percentile, group, shown }] }`, pure, under 50 ms. It will need `estimateGroups(groups)` from the estimator: for lists of word indices, the number known with a 90% range.

## How the parts fit together (2026-12-23, fixed so that they can be built at the same time)

The parts are built side by side against these interfaces and swapped in when they win their contest. Nobody waits for the best version of another part: use the placeholder named here. Changing an interface means changing this section first.

- **engine/estimator.js** exports `createTest` and `restore` exactly as described in `tools/bench/README.md`. Until the contest is decided it re-exports `tools/bench/baselines/ability.js`.
- **engine/feed.js** exports `createFeed({ words, estimator, scheduler, rng, options })` and `restoreFeed(state, { words, rng, options })`. Until its own contest is decided it holds the simple rule "20 level cards, then due reviews first (recall at or below 0.85), then new words by text coverage among those with P 0.2 to 0.6, every fourth card a level card".
  - `next({ now }) -> { word, purpose, p }`: `word` is an index into `words`, `purpose` is `level`, `teach`, `review` or `random`, `p` is P(known) just before. Never null, never the same word twice in a row, under 50 ms with 50,000 words.
  - `answer({ word, known, now, ms, sentence, sentenceClass, seenBefore })`: also accepts words that `next()` did not propose.
  - `undo()` takes back the last answer. `summary({ now }) -> { known, lo, hi, coverage, shown, learning, due }`. `state()` is plain JSON; restoring it gives the same next card.
- **engine/sentence.js** (sentence bank): `chooseSentence({ uses, pKnow, shown, rng })`, `furiganaFor(use, pKnow)`.
- **engine/fsrs.js** is finished. `now` is always milliseconds, passed in.
- **The app's screens** know only these functions and the event log. No algorithm lives in a view.

**Testing without waste.** While tuning, use the small fixed pool of the test bench (`--pool 8000`) and few learners; decide only on the full word list with at least 24 learners per type. Drop a rival as soon as the paired comparison shows it is clearly worse. Split long runs over processor cores, but look at the machine first (`uptime`): keep the load under 8 in all.

## The estimator (engine/model.js, select.js)

(The benchmark's "test" interface measures this part alone: how fast and how honestly it finds a level from a cold start.)


Model: P(know word i) = sigmoid(f_i), f_i = theta - b_i + g_i. A Gaussian process prior over f:

    cov(i,j) = s_theta^2 + s_slope^2 * bc_i * bc_j       (general level, and how steeply knowledge falls with difficulty)
             + s_kanji^2 * sharedKanji(i,j)
             + s_read^2  * sharedKanjiReading(i,j)
             + s_origin^2 * sameOrigin(i,j)
             + bs_i^2 * delta(i,j)

with shared terms normalised by number of components so the prior variance does not grow with word length. Posterior by Laplace approximation (Newton, Cholesky, numerically stable form from Rasmussen & Williams ch. 3). Add a small lapse rate for mistaken taps. SRS first answers also feed the model later; cap the number of observations used, keeping it fast.

Next question: pick the candidate that most reduces uncertainty about the whole vocabulary (expected reduction in variance of the pool's predictions, not only of theta), over a random candidate subset, with light randomisation and content balance (no word sharing a kanji with the last few). Starts near the middle-low end so beginners aren't crushed; after a run of failures it must drop fast.

Inside the feed there is no stopping point. `done()` exists for the benchmark only: true when the 90% interval is narrow enough or at 60 items, minimum 20.

Output: estimated words known with 90% interval (posterior sampling or delta method, including item uncertainty), text coverage % with interval, level 0.0-9.9 (a documented monotone function of coverage/words known) and one of the six bands. Honest wording: an estimate from self-graded answers, not a certified level.

Speed: < 50 ms per question on a laptop with a 20k pool.

## What to learn next (engine/recommend.js)

For each unlearned word: value = text coverage gained * (1 - P(know)); cost = expected effort, rising with difficulty above the learner's level and number of unknown kanji/readings. Rank by value / cost. Pacing, following SSS extensive reading (raising the level too quickly makes learners quit): mostly words just beyond the frontier (P roughly 0.2-0.6), a few easy wins, few hard ones. Avoid look-alikes and same-kanji words introduced on the same day. Skip words judged known (P > 0.9). Each recommendation carries a short reason code the UI can explain ("よく使う", "知っている漢字").

If the learner marks a new card 知っている, it is not scheduled and counts as evidence.

### What a word is worth (2026-12-23, ideas to test)

From posts by @airkatakana, whom the user recommends (see research/notes/x_ideas.md). The recommender must compare these in simulation and keep only what helps.

1. **More than text frequency.** Every native speaker knows "aardvark", though it is rare in print. Give credit for words Japanese children know (school-year marks in 例解学習国語, `x.g`), not only for share of running text.
2. **Rare words carry the meaning.** The hard word in a sentence is often the one that matters. Try value = p^a with a below 1, or p x (-log p), against plain coverage. For beginners, frequency order should still win up to roughly 2,000 to 6,000 words.
3. **A lower recall target can teach more words.** Compare 0.80, 0.85 and 0.90 in words known per minute. The research notes found 0.80 to 0.85 best in simulation.
4. **Do not fight stubborn words.** After repeated lapses, compare: parking the word until later; one round of extra help, then parking; and carrying on as FSRS does.
5. **Instant recall.** He shows the answer if a word does not come at once. A slow 読めた may be weaker evidence; use it only if the answer-time check supports it.
6. **"I just met this word."** Let the person look a word up; its ready-made card moves to the front of the feed.

## SRS (engine/fsrs.js)

FSRS-7, 34 parameters fitted to real learners (see "Settled by real learners", 5 and 7), checked against the official formulas in `tests/fsrs7.test.js`. The feed uses two grades (読めなかった = Again, 読めた = Good) and no learning steps; fuzz through the seeded RNG. FSRS-6 stays in the code for the simulations' rivals. Review log kept so parameters can be optimised later. New words are paced by learning load (see "The feed"); about 10 a day is the starting assumption, lower when recent recall is under 80% or the backlog is large.

## The app (ios/, 2026-12-23)

- **The engine runs in Swift, not in JavaScriptCore.** Inside an app JavaScriptCore has no just-in-time compiler and would be many times slower than Node on the Mac. `ios/Engine` is a plain Swift package (no UIKit) that ports `engine/*.js` one to one and is tested with `swift test` on the Mac.
- **Golden cases prove the port.** A script runs the JavaScript under Node and writes inputs, seeds and outputs as JSON. Swift must make exactly the same choices (next card, sentence, due time) and match numbers to 1e-9. When a contest is decided, the winner is ported and its golden cases replace the old ones.
- **Data.** A packer turns `data/build` and `data/local` into one read-only SQLite file, compressed (10q). Words load into plain arrays at launch, in under 0.3 s for 50,000 words. The next card is always ready before the answer.
- **Progress** is an append-only event log in SQLite: `events(id, ts, type, word_id, payload)`, with every field under "Record from the first card". The state can be rebuilt from it at any time, and a snapshot makes launching fast. Undo is an event too. Export and import as one JSON file through the share sheet. Test answers never go into a real log.
- Everything works offline. Nothing leaves the phone.

## UI (super minimal, 2026-12-23; replaces the TikTok-style one)

The user: "iphone app should be a super [simple] version, like anki. minimal graphics and prioritize time to completion", "super minimal". Everything here is plain SwiftUI with system fonts, system colours (light and dark follow the phone) and standard controls. When in doubt, leave it out.

**One screen: the card.**
- Question: the sentence, large, with the word marked in blue and, for lower levels, furigana on the other words. Nothing else but one button across the bottom: 答えを見る. A tap anywhere on the card does the same.
- Answer: the same sentence stays where it is; below it a line, then the reading, the meaning in Japanese in one sentence (the user, 2026-12-24: the first sentence of the first sense that explains the word; `one_sentence` in `ios/tools/pack.py`). Cards name no dictionary, book or other source; 出典を表示 in the ⋯ menu, off at first, adds both sources small and grey under the meaning (the user, 2026-12-24). At the bottom two equal buttons side by side: 読めなかった and 読めた. A tap on the left or right half of the screen does the same as the button on that side (the user, 2026-12-24). The next card replaces it at once, without animation.
- 最初からやり直す in the menu under 記録 (with export and import) deletes every answer after a warning and starts as on the first day, with a new seed (the user, 2026-12-24: to test the beginning).
- Look: after dcdnt.xyz (the user, 2026-12-24): always black, with white text, grey for the rest and one blue for the marked word (the site's pink was tried and dropped the same day), the word estimate in the middle of the top line, Founders Grotesk Light and Bold with Hiragino Sans, square corners, 5-point gaps (`ios/Yomeru/App/Look.swift`).
- Text size: smaller and larger in the menu, eight steps from 80 to 200%, on top of the phone's own setting, remembered (the user, 2026-12-24).
- Top bar: 戻る (undo) on the left: it takes back the last answer and shows that card again with its answer hidden (the user, 2026-12-24); the small grey estimate (約8,200語) in the middle, ⋯ on the right.
- ⋯ is a standard menu: read the word aloud, never show this word or this sentence again, export and import progress, credits.

**Kept because the algorithm needs it:** one feed and no modes; 読めた only after the answer is shown and neither button within 400 ms of it (a double tap is not a judgement); both buttons of equal size and weight; every answer stored with its time; VoiceOver labels and Dynamic Type (free with standard controls). Definitions: easy first when the band is 1 to 3, otherwise standard.

**Left out:** swipe gestures and paging, side buttons, saved words, colours that change, haptics, custom animations, sound that plays by itself, word list, progress graphs, settings screen, first-launch explanation. Stats stay last and optional.

Credits: JMdict/KANJIDIC2 (EDRDG, CC BY-SA 4.0), wordfreq (CC BY-SA 4.0), Japanese WordNet (NICT notice), Wiktionary (CC BY-SA).

## Reference point: JiKen (jiken.fly.dev, added 2026-12-23)

The closest existing tests, and ones the user knows: JiKen (single kanji, 6,753 of them) and its later fork EnTest (English words, 10,000 sampled and the result multiplied by 5.55). Both are self-graded taps. Method, from reading the code:

- All items sit on one difficulty ranking x. P(know) = 1 / (1 + exp(t (x - a))), refitted after every answer by Nelder-Mead on squared error, starting from the last fit, with hand-tuned penalties (big jumps, too shallow or too steep early on). Errors are divided by a normal density fitted to the ranks asked, so rarely visited ranks weigh more.
- Next item: after a correct answer draw a target probability p = U^1.2 / 2 (below 0.5, harder); after a miss p = 1 - U^1.2 / 2 (above 0.5, easier); ask the item at the rank where the curve equals p. The first item is uniformly random.
- Total = area under the curve, replacing the curve by the actual answer for items already asked. Shown from 10 answers.
- Range: JiKen bends the curve by a power that depends only on the number of answers; EnTest uses +-80/sqrt(n+5) percent, set from about 50 tests. Neither looks at how consistent the answers are, so neither is a real interval.
- Ranks are learned: an answer that contradicts the person's own curve by more than 0.7 (JiKen) or 0.5 (EnTest) moves that item, in proportion to the surprise.

- The repository has no open licence ("shoot me a message"): do not copy its code or its ranking. Describe and re-implement the method independently from this paragraph only.
- **Required baseline.** The final comparison must include a "single-ranking logistic curve" test of this kind (questions drawn around the threshold, two-parameter curve on difficulty rank). Yomeru's algorithm has to beat it on held-out learners at 20, 40 and 60 questions, or the report must say it does not. If the benchmark lacks this baseline, the judge adds it before scoring.
- **Lesson to adopt: real answers should correct the difficulty scores.** b is only an expert prior. The engine must allow b and bs to be replaced by values learned from many people's answers: a pure function `calibrate(words, sessions)` that updates each word's difficulty by Bayesian shrinkage from the prior, corrects for adaptive question choice by conditioning on each person's estimated ability, and never moves a word far on little evidence. Validate on simulated populations. With one user it must barely change anything.
- **Lesson to avoid:** one curve over one ranking cannot represent a person who knows 発 but not 鬱 for reasons other than rank, which is why the shared-kanji and shared-reading terms exist. They must prove their worth in ablation.

### Requirements taken from reading JiKen and EnTest

1. **No curve-fitting failures.** The author logged fits that collapsed: 7 cliffs, 19 far too shallow and 42 flat curves in about 4,600 tests. Test our engine on the answer patterns that cause this (perfect cutoff, all known, all unknown, contradictory answers, 200+ answers) and require finite, sensible output every time.
2. **No re-weighting by where questions landed.** Choosing questions from earlier answers does not bias a likelihood-based estimate, and dividing by density lets one slip on a far-away item dominate. Use the likelihood with a small lapse rate; include a test where one easy word is missed by accident and check the estimate barely moves.
3. **Skewed knowledge curves.** The author wants a non-symmetric curve and never got to it. Competitors must handle learners whose knowledge falls off faster on one side.
4. **Kind order of questions.** After a miss, the next word should usually be one the person probably knows. Keep this as a constraint on the information-driven choice and measure what it costs in accuracy.
5. **Record everything, forever.** JiKen keeps only its last 9,000 answers, does not store question order or answer time (both on its wish list), and stores the curve rather than the result, so old results shift. Each answer event stores: order, time shown, time to reveal, time to grade, P(know) just before asking, engine version, word-list version. Each finished test stores its estimate and interval as shown.
6. **A few random questions.** Both tests make the first question random to learn item difficulty without bias. Put a small number of randomly chosen words (about 1 in 12, never before question 5, never two in a row) in each test and mark them, so `calibrate` has unbiased data. Measure the cost.
7. **Learning difficulty must not be circular.** JiKen and EnTest judge an item against a curve that was fitted using that same answer. `calibrate` must leave the answer out when judging its item, use all answers and not only surprising ones, and shrink by the amount of evidence.
8. **No labels on the question side.** JiKen prints difficulty rank, JLPT level and school grade next to the kanji. Ours shows the word in its sentence, with no furigana on the word itself.
9. **Reveal before claiming to know.** JiKen's keys accept "know" without the answer being checked. Ours accepts 読めなかった at any time, but 読めた only after the reveal.
10. **Say what counts.** Adopt its best instruction, in Japanese: "「あ、そうだった」は「読めなかった」" (recognising it only after seeing the answer counts as not known). Show it on the first card and once more around the tenth.
11. **Be careful with advice.** JiKen recommends exam levels from the low end of its range. Use the lower bound for "you can comfortably read ..." statements and the middle estimate for the headline number.
12. **Teach near the edge.** Its study mode drills only missed kanji it gave at least a 30% chance of being known. This agrees with our 0.2-0.6 zone; the recommender simulation should confirm or correct the range. Words missed in the test that fall in the zone are natural first cards. Its "right twice and it's learned" rule has no long-term review; FSRS replaces it.
13. **Answers are sent by POST with an event id**, so a page refresh or double tap never records an answer twice.

## Lessons from TikTok / ByteDance (added 2026-12-23)

Sources read: Monolith (Liu et al. 2022, arXiv 2209.07663); Trinity (Yan et al. 2024, arXiv 2402.02842, deployed on Douyin); Uncertainty-Aware Adaptive Recommendation across User Lifecycle (ByteDance, arXiv 2605.17788, tested on livestream); TikTok's transparency page and 2020 newsroom post; an independent audit of user control on TikTok (arXiv 2605.10690). The reported internal formula (sum of P(action) x value of action) is known only through press coverage of a leaked, "highly simplified" document.

1. **One score per card: sum over outcomes of P(outcome) x V(outcome), divided by expected seconds.** Outcomes for us: reads it (evidence gained); misses it and then learns it (coverage gained); would have forgotten it without this review (recall saved). V is defined in words and coverage, never in time spent. This is the common currency that lets reviews, new words and level-finding compete in one feed.
2. **Pipeline:** candidates -> predict -> score -> similarity check -> rules. The similarity check is a separate last step that swaps out a card too close to the last few (shared kanji, look-alike, same reading, same topic). Rules (miss streaks, learning load) also come last, so the score stays clean and testable.
3. **Uncertainty changes sign with experience.** ByteDance penalises uncertain picks for low-activity users and gives them an upper-confidence bonus for active ones. Reported gains: +0.0577% on their active-hours measure and +0.51% on quality watch time for the first group; +2.1% category breadth for the second. Small, but a control with random "uncertainty" gave nothing, so the signal itself matters. Our case differs: at the start, uncertain cards are how we find the level at all. So do not copy it blindly. What must be limited early is the risk of a MISS, not uncertainty. Test three openings in simulation, with learners who may quit after bad streaks: (a) pure information gain, (b) information gain with a cap on expected misses, (c) cautious first, exploring later. Include their random-uncertainty control.
4. **Update after every tap.** Monolith found that shorter gaps between feedback and model update were consistently better. Our whole posterior refreshes after each answer; keep it that way as history grows.
5. **Avoid "interest amnesia".** Trinity shows that models favouring recent data forget older, quieter interests, and fixes it with plain long-term counts per topic cluster. For us: old answers may lose weight as evidence about the general level, but must never vanish. Keep permanent known/missed counts per kanji, per reading and per topic, and use them as a floor under the decay.
6. **Topics as a source of evidence.** Someone may know food or law words far beyond their general level. Try a topic term in the covariance (JMdict field tags, WordNet categories). As with the kanji terms, it stays only if ablation shows it helps.
7. **Silent signals: answer time.** TikTok weighs strong implicit signals such as finishing a video. Ours is the time before revealing. A fast 読めた and a slow 読めた mean different things, and this may recover what is lost by having two buttons, not four. Judge it relative to the person's own typical speed and the word's length, cap it, ignore long pauses, and never let it overrule the tap. Check it on real data before using it: in the private Anki copy, does a slow pass predict a later lapse better than chance, after accounting for interval? Aggregates only. If it does not, leave it out.
8. **Cold start without a questionnaire.** TikTok starts people who choose no interests on generally popular videos. Ours starts on common words, one card at a time, and asks nothing.
9. **Easy, lasting control.** The audit found TikTok's most effective control is buried, and that unwanted topics often come back. Ours: a visible "もう出さない" on the back of every card, one tap, undoable, and it never relapses. It is a preference, not evidence of knowing the word.
10. **What we refuse to copy: optimising time in the app.** The objective is words learned and kept per minute. Report minutes used as a cost. No streak pressure, no autoplay, no tricks to prolong a session. When little of value is left today, the feed says so in one quiet line.

## Research gate (2026-12-23)

The review of papers is finished. If your task is to compete with an algorithm, judge, recommend or review, read `research/ideas.md` first. If you were told to wait for `research/READY`, keep to that: it appears when the word list, the ratings and the benchmark are final.
