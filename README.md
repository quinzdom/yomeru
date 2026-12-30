# Yomeru 読める

An iPhone app that finds out which Japanese words you can't read yet, teaches the most useful ones, and brings each one back just before you would forget it.

There is one screen: a real sentence with one word marked. Look, tap for the reading and meaning, then say whether you could read it (読めた / 読めなかった). The engine decides what every next card is for: measuring your level, teaching a new word, or a review.

## Where things are

| | |
|---|---|
| `engine/` | the reference engine in JavaScript: spaced repetition (FSRS), an estimate of which words you know, the choice of the next card and its sentence |
| `ios/` | the app in SwiftUI, and `ios/Engine`, a Swift port that has to reproduce the JavaScript engine's results |
| `tools/` | the pipelines that build the word list and the bank of sentences, and `tools/bench`, which compares versions of the engine on simulated learners |
| `tests/` | tests of the engine and the data |
| `research/` | notes behind the decisions |
| `DESIGN.md` | how it works and why |

## Running it

    node --test tests

Dictionaries, books, Anki decks, fonts and the word data built from them belong to other people or are private, so they are not here. Without them the app cannot be built as it stands, `tests/feed.test.js` and the Swift tests that open the data pack fail, and the tests of the data are skipped. The other engine tests run.

Sources and licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
