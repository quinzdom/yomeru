# Yomeru for iPhone

One screen: a sentence, its answer, two buttons. iOS 26 or later, Xcode 27.3, no outside packages.

    ios/tools/sim.sh        build, install and open it in the simulator (iPhone 18 Pro)
    ios/tools/device.sh     build and install it on the connected iPhone, without opening it (answers on the phone are kept)

A free Apple Account's install stops opening after 7 days: run `device.sh` again. The first time, unlock the phone, trust
the Mac and turn on Developer Mode (設定 › プライバシーとセキュリティ).

## Parts

| | |
|---|---|
| `Engine/` | Swift package without UIKit: rng, FSRS, sentence choice, estimator, feed, line breaking, event log, `Brain` |
| `Yomeru/` | the screens. They know only `Brain`; no algorithm lives in a view |
| `tools/pack.py` | makes `Yomeru/Resources/pack.sqlite` from `data/build` and `data/local`. Run it after either changes |
| `tools/golden.mjs` | runs `engine/*.js` and writes the cases that the Swift port must reproduce |

    python3 -I ios/tools/pack.py
    node ios/tools/golden.mjs && (cd ios/Engine && swift test)

## When a contest is decided

`Engine/Sources/Engine/Estimator.swift` and `Feed.swift` hold ports of today's placeholders. Replace the file, keep the
protocol in `Contracts.swift` (`EstimatorModel`, `FeedModel`), change the typealias at its top and `version`, make new golden
cases. Both are values: a copy from before an answer is how undo and looking ahead work. A new `version` makes the app
rebuild its state from the log at the next launch.

## Progress

`Application Support/log.sqlite`, table `events(id, ts, type, word_id, payload)`, append-only. An answer to one showing of a card
is stored at most once. The state is always the log, applied; the snapshot only saves time. Export and import: the ⋯ menu.

## Looking at screens

`sim.sh -YomeruTest YES` uses an empty log that is thrown away. Debug builds also take, together with it:
`-YomeruPlay 900 -YomeruLevel 0.5` (answers made up for a reader of that level) and `-YomeruKeep YES` (keep the test log).
