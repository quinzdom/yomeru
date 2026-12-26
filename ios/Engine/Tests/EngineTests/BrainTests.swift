import Foundation
import SQLite3
import Testing
@testable import Engine

/// A clock the test moves by hand.
final class Clock: @unchecked Sendable {
    var now = 1.79e12, tz = 540.0
}

let packPath = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Yomeru/Resources/pack.sqlite").standardized.path

func scratch() -> String { FileManager.default.temporaryDirectory.appending(path: "yomeru-\(UUID().uuidString).sqlite").path }

extension Brain {
    func play(_ n: Int, clock: Clock, rng: inout Rng, undo: Double = 0, ahead: Bool = false) throws {
        for _ in 0..<n {
            let card = start()
            clock.now += 3000 + rng.next() * 9000
            if rng.next() < 0.01 { clock.now += 86_400_000 * Double(1 + rng.int(4)) }
            if rng.next() < 0.002 { clock.tz = clock.tz == 540 ? -300 : 540 } // a flight
            let r = rng.next()
            if r < undo { if try self.undo() != nil, rng.next() < 0.3 { _ = try self.undo() }; continue }
            if r < undo + 0.01 { _ = try hide(card.id); continue }
            if r < undo + 0.02 { try setSaved(card.word, !card.isSaved) }
            if r > 0.995, let s = card.sentence { try report(sentence: s, word: card.word) }
            let known = rng.next() < 1 / (1 + exp(learnerWords.b[card.word] - 0.5))
            let given = Given(known: known, via: .button, revealed: true, shownAt: clock.now - 2500, revealMs: 1500, gradeMs: 2500)
            let next = ahead ? lookAhead().map { known ? $0.ifKnown : $0.ifMissed } : nil
            #expect(try answer(card.id, given, next: next) != nil)
        }
    }
    var learnerWords: WordTable { learner.words }
    var state: Learner { learner }
}

func brain(_ log: String, _ clock: Clock, pack: String = packPath) throws -> Brain { try Brain(pack: pack, log: log) { (clock.now, clock.tz) } }

struct BrainTests {
    @Test func rebuiltStateEqualsLiveState() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "live")
        try await b.play(5000, clock: clock, rng: &rng, undo: 0.06)
        let live = await b.state, again = try await b.rebuilt()
        #expect(live.feed == again.feed)
        #expect(live.rest == again.rest)
        #expect(live.turns > 4000 && live.feed.cards.count > 100 && live.rest.days.count > 20)
        // Opening the app again, with and without a snapshot, gives the same state and the same next card.
        await b.saveSnapshot()
        let card = await b.start(), opened = try brain(path, clock)
        #expect(await opened.state == live)
        let first = await opened.start()
        #expect(first.word == card.word && first.sentence == card.sentence && first.pieces == card.pieces)
        // Export into an empty app.
        let other = try brain(scratch(), clock), added = try await other.merge(b.export())
        #expect(added.added > 5000 && added.card.word == card.word)
        let copied = await other.state
        #expect(copied == live)
        #expect(try await other.merge(b.export()).added == 0)
    }

    @Test func statsCountWhatStands() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        clock.now = 1_790_010_000_000 // 02:40 in Tokyo: still the day before
        func give(_ known: Bool, _ ms: Double) async throws {
            let card = await b.start()
            clock.now += ms
            _ = try await b.answer(card.id, Brain.Given(known: known, via: .button, revealed: true, shownAt: clock.now - ms, revealMs: ms / 2, gradeMs: ms), next: nil)
        }
        #expect(try await b.stats().all == EventLog.Stats())
        try await give(true, 4000)
        try await give(false, 600_000) // left lying: counts as a minute
        try await give(false, 5000)
        _ = try await b.undo()
        #expect(try await b.stats().all == EventLog.Stats(words: 2, right: 1, wrong: 1, seconds: 64))
        #expect(try await b.stats().all.share == 0.5)
        #expect(EventLog.Stats().share == nil)
        #expect(try await b.stats().today == b.stats().all)
        clock.now += 2 * 3_600_000 // past four
        try await give(true, 3000)
        let (today, all) = try await b.stats()
        #expect(today == EventLog.Stats(words: 1, right: 1, wrong: 0, seconds: 3))
        #expect(all.right == 2 && all.wrong == 1 && all.seconds == 67)
    }

    /// 20 measuring cards on request: also when reviews are due, after an undo, and when the app opens again.
    @Test func measuringOnRequest() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "measure")
        try await b.play(300, clock: clock, rng: &rng)
        clock.now += 86_400_000 * 3
        func give(_ b: Brain) async throws {
            let card = await b.start()
            clock.now += 4000
            _ = try await b.answer(card.id, Brain.Given(known: true, via: .button, revealed: true, shownAt: clock.now - 4000, revealMs: 2000, gradeMs: 4000), next: nil)
        }
        #expect(try await b.measure(20).measuring == 20)
        for left in stride(from: 20, to: 10, by: -1) {
            let card = await b.start()
            #expect(card.proposal.purpose == .level && card.measuring == left && card.isNew)
            try await give(b)
        }
        #expect(try await b.undo()?.measuring == 11)
        try await give(b)
        let again = try brain(path, clock)
        #expect(await again.state == b.state)
        for left in stride(from: 10, to: 0, by: -1) {
            #expect(await again.start().measuring == left)
            try await give(again)
        }
        let after = await again.start()
        #expect(after.measuring == nil && after.proposal.purpose == .review)
        #expect(try await again.rebuilt() == again.state)
        let other = try brain(scratch(), clock)
        _ = try await other.merge(again.export())
        #expect(await other.state == again.state)
    }

    /// The record on a card is what the log holds for the word before it, without what was taken back.
    @Test func factsFollowTheLog() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        var rng = Rng(seed: "facts"), given: [Int: [Bool]] = [:], returning = 0
        let map = await b.wordMap().flatMap(\.words), place = Dictionary(uniqueKeysWithValues: map.enumerated().map { ($1.id, $0 + 1) })
        for i in 0..<400 {
            let card = await b.start(), past = given[card.word] ?? []
            #expect(card.facts.answers == past.count && card.facts.right == past.count { $0 } && (card.facts.last == nil) == past.isEmpty)
            #expect(card.facts.rank == place[card.word] && card.facts.share > 0)
            returning += past.isEmpty ? 0 : 1
            clock.now += 5000
            let known = rng.next() < 0.6
            _ = try await b.answer(card.id, Brain.Given(known: known, via: .button, revealed: true, shownAt: clock.now - 5000, revealMs: 2000, gradeMs: 5000), next: nil)
            if i % 9 == 4 { #expect(try await b.undo()?.facts == card.facts) } else { given[card.word, default: []].append(known) }
        }
        #expect(returning > 50)
    }

    /// A measuring card always has a sentence.
    @Test func measuringCardsHaveSentences() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        var rng = Rng(seed: "measure"), measured = 0
        for i in 0..<300 {
            if i % 100 == 60 { _ = try await b.measure(20) }
            let card = await b.start()
            clock.now += 5000
            if card.proposal.purpose == .level {
                measured += 1
                #expect(card.sentence != nil, "\(card.spelling)")
            }
            _ = try await b.answer(card.id, Brain.Given(known: rng.next() < 0.5, via: .button, revealed: true, shownAt: clock.now - 5000, revealMs: 2000, gradeMs: 5000), next: nil)
        }
        #expect(measured > 60)
    }

    @Test func progressCountsLearnedWords() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "progress"), missed: [Int: Int] = [:], learned: [Int: Int] = [:]
        #expect(try await b.progress().total == 0)
        for i in 0..<900 {
            if i % 90 == 89 { clock.now += 86_400_000 }
            clock.now += 5000
            let card = await b.start(), day = Int((clock.now + 5 * 3_600_000) / 86_400_000), known = rng.next() < 0.6
            _ = try await b.answer(card.id, Brain.Given(known: known, via: .button, revealed: true, shownAt: clock.now, revealMs: 1, gradeMs: 2), next: nil)
            if i % 17 == 3 { // taken back: it leaves no trace
                _ = try await b.undo()
                continue
            }
            let isNew = known && learned[card.word] == nil && missed[card.word].map { day > $0 } ?? false
            if !known, missed[card.word] == nil { missed[card.word] = day }
            if isNew { learned[card.word] = day }
            #expect(try await b.justLearned(card.wordID) == (isNew ? learned.values.count { $0 == day } : nil))
        }
        let p = try await b.progress(), now = Int((clock.now + 5 * 3_600_000) / 86_400_000)
        #expect(p.total == learned.count && p.total > 50)
        #expect(p.week == (0..<7).map { d in learned.values.count { $0 == now - 6 + d } })
        #expect(p.kanji > 0 && p.kanji <= 2136)
    }

    @Test func stepsOfProgress() {
        #expect([0, 9, 10, 25, 49, 50, 99, 100, 250, 700].map { Brain.Progress(total: $0).goal } == [10, 10, 25, 50, 50, 100, 100, 250, 500, 1000])
    }

    @Test func diaryCountsEveryDay() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        var rng = Rng(seed: "diary"), days: [Int: EventLog.Day] = [:], last: [Int: Int] = [:], before = (day: 0, left: 0), firsts = 0, dueOn: [Int: Int] = [:], metOn: [Int: Int] = [:]
        #expect(try await b.diary().days.isEmpty)
        for i in 0..<900 {
            if i % 90 == 89 { clock.now += 86_400_000 * Double(1 + i % 3) }
            clock.now += 5000
            let card = await b.start(), day = Int((clock.now + 5 * 3_600_000) / 86_400_000), known = rng.next() < 0.6
            _ = try await b.answer(card.id, Brain.Given(known: known, via: .button, revealed: true, shownAt: clock.now, revealMs: 1, gradeMs: i % 50 == 0 ? 90_000 : 2000), next: nil)
            if i % 17 == 3 { _ = try await b.undo(); before = (day, try await b.done().left); continue }
            var d = days[day] ?? .init()
            if known { d.right += 1 } else { d.wrong += 1 }
            d.seconds += i % 50 == 0 ? 60 : 2
            let isFirst = card.proposal.purpose == .review && last[card.word].map { $0 < day } ?? false, now = try await b.done()
            if before.day == day { #expect(now.left == before.left - (isFirst ? 1 : 0)) } // only the first review of the day counts down
            if isFirst { firsts += 1 }
            before = (day, now.left)
            if card.proposal.purpose == .review, let l = last[card.word], l < day { if known { d.kept += 1 } else { d.forgotten += 1 } }
            if isFirst { dueOn[card.word] = day }
            if dueOn[card.word] == day { d.reviewing += i % 50 == 0 ? 60 : 2 } // its repeats too
            if card.proposal.purpose == .teach, last[card.word] == nil { d.met += 1; metOn[card.word] = day }
            if card.proposal.purpose == .level { d.measured += 1 }
            if metOn[card.word] == day { d.meeting += i % 50 == 0 ? 60 : 2 }
            (days[day], last[card.word]) = (d, day)
            if i % 40 == 0 { #expect(now.day == day && now.cards == d.cards && now.reviewed == d.kept + d.forgotten) }
        }
        let d = try await b.diary()
        #expect(d.days == days && d.days.count > 8)
        #expect(d.last(1) == d.now && d.last(10_000).cards == days.values.reduce(0) { $0 + $1.cards })
        #expect(d.days.values.allSatisfy { $0.again >= 0 } && d.last(10_000).again > 0 && d.last(10_000).measured > 0)
        #expect(d.last(10_000).kept > 20 && d.last(10_000).forgotten > 5)
        // Nobody's pace yet: 10 seconds; then their own, and a day takes its cards times that.
        #expect(Brain.Diary().pace == 10 && d.last(14).reviewing > 0 && d.pace > 2 && d.pace < 10)
        #expect(Brain.Diary().newPace == 10 && d.last(14).met > 0 && d.newPace > 2 && d.newPace < 10)
        #expect(try await b.done().seconds == d.secondsLeft && d.secondsLeft == Double(d.due[0]) * d.pace)
        let all = await b.state.feed.cards.count
        #expect(d.due.reduce(0, +) > 0 && d.again <= all && firsts > 25)
    }

    /// The forecast against days really played: every review done, answered with the chances of FSRS, no new words.
    @Test func forecastMatchesPlayedDays() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        #expect(await b.forecast() == [Double](repeating: 0, count: 7))
        try await b.rehearse(1500, level: 0)
        let guess = await b.forecast(), start = await b.state.feed, tz = clock.tz, runs = 12
        #expect(await b.state.feed == start)
        var played = [Double](repeating: 0, count: 7)
        for run in 0..<runs {
            var feed = start, rng = Rng(seed: ["played", .number(Double(run))]), now = clock.now
            let srs = Scheduler(.init(tzOffsetMinutes: tz)), today = srs.dayOf(now)
            for day in today...today + 7 {
                if day > today { now = srs.dayStart(day) + FSRS.dayMs / 2 }
                if day > today { played[day - today - 1] += Double(feed.coming(now: now, tz: tz, hidden: []).days.count { $0 == day }) }
                while srs.dayOf(now) == day {
                    let p = feed.next(now: now, tz: tz, hidden: [], rng: &rng)
                    if p.purpose == .review, p.rule == nil {
                        feed.answer(Answer(word: p.word, known: rng.next() < (feed.cards[p.word].flatMap { srs.recall($0, now: now) } ?? p.p), now: now, tz: tz))
                        now += 5000
                    } else { // nothing is due: wait for the next repeat, if one comes today
                        feed.book.pending = nil
                        guard let next = feed.cards.values.filter({ $0.dueDay == nil && $0.due > now }).map(\.due).min(), srs.dayOf(next) == day else { break }
                        now = next
                    }
                }
            }
        }
        played = played.map { $0 / Double(runs) }
        let a = guess.reduce(0, +), c = played.reduce(0, +)
        #expect(c > 50 && abs(a - c) / c < 0.1, "\(guess) \(played)")
        for (x, y) in zip(guess, played) { #expect(abs(x - y) < max(8, 0.25 * y), "\(guess) \(played)") }
        print("FORECAST", guess.map { Int($0.rounded()) }, "played", played.map { Int($0.rounded()) })
    }

    @Test func maturityCountsEveryCard() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        #expect(await b.maturity() == Brain.Maturity())
        try await b.rehearse(1500, level: 0)
        let m = await b.maturity()
        #expect(m.total == (await b.state.feed.cards.count))
        #expect(m.fresh > 0 && m.young > 0 && m.mature > 0, "\(m)")
        // A review n days later comes at the start of its day: between n - 1 and n whole days after the answer.
        // So maturity counts a word with n = 1 as fresh and one with n = 21 as young, unless it was answered just as its day began.
        let days = await b.intervals(), feed = await b.state.feed
        #expect(days == days.sorted() && days.first == 0 && days.count == feed.cards.keys.count { feed.book.seen[$0]?.status == .taught })
        let others = m.total - days.count // cards of words not in review: only maturity counts them
        #expect(days.count { $0 > 21 } <= m.mature && m.mature <= days.count { $0 >= 21 } + others, "\(m) \(days)")
        #expect(days.count { $0 < 1 } <= m.fresh && m.fresh <= days.count { $0 <= 1 } + others, "\(m) \(days)")
        print("INTERVALS", days.count, "of", m, "over 21:", days.count { $0 > 21 }, "from 21:", days.count { $0 >= 21 }, "0:", days.count { $0 < 1 }, "to 1:", days.count { $0 <= 1 })
    }

    @Test func definitionFollowsTheSentence() throws {
        let p = try Pack(path: packPath), w = p.words.w.firstIndex(of: "対応")!
        var use = p.uses(of: w)[0]
        (use.easyMeaning, use.standardMeaning) = (2, 1)
        #expect(p.definitions(of: w, in: use).map(\.text) == ["相手に合わせた行動をすること。", "状況を見て、それにふさわしく動くこと。"])
        #expect(p.definitions(of: w).count == 2)
    }

    @Test func newWordsAreMarked() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "new"), met = Set<Int>(), reviews = 0
        for _ in 0..<120 {
            let card = await b.start()
            #expect(card.isNew == met.insert(card.word).inserted)
            reviews += card.isNew ? 0 : 1
            try await b.play(1, clock: clock, rng: &rng)
            if await b.start().word == card.word { met.remove(card.word) } // hidden or shown again: not answered
        }
        #expect(reviews > 5)
    }

    @Test func resetStartsOver() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "reset")
        try await b.play(300, clock: clock, rng: &rng)
        await b.saveSnapshot()
        let first = try await b.reset()
        #expect(await b.overview().answers == 0)
        #expect(try await b.stats().all == EventLog.Stats())
        #expect(try await b.undo() == nil)
        // It stays so after opening again, and can be used as before.
        let again = try brain(path, clock)
        #expect(await again.state == b.state)
        #expect(await again.start().word == first.word)
        try await again.play(50, clock: clock, rng: &rng)
        let live = await again.state, rebuilt = try await again.rebuilt()
        #expect(live.feed == rebuilt.feed && live.rest == rebuilt.rest)
    }

    @Test func kanjiFollowTheirWords() async throws {
        func rows(level: Double) async throws -> (Brain, [Brain.Kanji]) {
            let b = try brain(scratch(), Clock())
            try await b.rehearse(200, level: level)
            return (b, await b.kanji())
        }
        let (_, weak) = try await rows(level: -4), (b, strong) = try await rows(level: 3)
        #expect(weak.count >= 3065 && Set(weak.map(\.id)).count == weak.count && weak.map(\.id) == strong.map(\.id))
        #expect((weak + strong).allSatisfy { (0...1).contains($0.chance) && !$0.words.isEmpty && $0.words.allSatisfy(\.isEmpty) == false })
        #expect(zip(weak, strong).filter { $0.chance < $1.chance }.count > 3000)
        #expect(weak.map(\.grade) == weak.map(\.grade).sorted())
        #expect((1...7).map { g in weak.filter { $0.grade == g }.count } == [80, 160, 200, 202, 193, 191, 1109])
        #expect(weak.prefix(12).map(\.id).joined() == "一右雨円王音下火花貝学気")
        // One kanji by hand.
        let w = await b.learnerWords, p = await b.state.feed.chances(now: Clock().now, tz: Clock().tz)
        let uses = w.w.indices.filter { w.w[$0].contains("食") }, all = uses.map { w.p[$0] }.reduce(0, +)
        let byHand = uses.map { w.p[$0] * p[$0] }.reduce(0, +) / all
        #expect(abs(byHand - strong.first { $0.id == "食" }!.chance) < 1e-9)
    }

    @Test func lookingAheadChangesNothing() async throws {
        let clock = Clock(), a = try brain(scratch(), clock)
        var rng = Rng(seed: "ahead")
        try await a.play(300, clock: clock, rng: &rng, undo: 0.05, ahead: true)
        #expect(try await a.rebuilt() == a.state)
        let before = await a.state, card = await a.start(), ahead = await a.lookAhead()!
        #expect(await a.state == before && ahead.card == card.id)
        // The card seen in advance is the one the feed chooses after the answer.
        let given = Brain.Given(known: false, via: .flick, revealed: true, shownAt: clock.now, revealMs: 0, gradeMs: 0)
        let next = try await a.answer(card.id, given, next: nil)!
        #expect(next.word == ahead.ifMissed.word && next.sentence == ahead.ifMissed.sentence)
        #expect(next.word != card.word)
    }

    @Test func waitIsTheOneThatIsSet() async throws {
        let clock = Clock(), b = try brain(scratch(), clock)
        var rng = Rng(seed: "wait"), kinds: Set<String> = []
        for _ in 0..<700 {
            let card = await b.start(), before = await b.state, w = await b.waits()!
            #expect(await b.state == before)
            let known = rng.next() < 0.6, wait = known ? w.known : w.missed
            _ = try await b.answer(card.id, Brain.Given(known: known, via: .button, revealed: true, shownAt: clock.now, revealMs: 0, gradeMs: 0), next: nil)
            let l = await b.state, seen = l.feed.book.seen[card.word]!
            if seen.status == .taught, let c = l.feed.book.cards[card.word] {
                let today = Int(((clock.now + clock.tz * 60_000 - 4 * 3_600_000) / 86_400_000).rounded(.down))
                #expect(wait == (c.dueDay.map { .days($0 - today) } ?? .minutes(max(1, Int(((c.due - clock.now) / 60_000).rounded())))))
                kinds.insert(c.dueDay == nil ? "minutes" : "days")
            } else if seen.status == .known, seen.checkAt == nil {
                #expect(wait == .never)
                kinds.insert("never")
            } else if let at = seen.checkAt {
                #expect(wait == .days(Int(((at - clock.now) / 86_400_000).rounded())))
                kinds.insert("check")
            }
            clock.now += rng.next() < 0.02 ? 86_400_000 : 60_000
        }
        #expect(kinds == ["minutes", "days", "never", "check"], "\(kinds)")
    }

    @Test func doubleTapCountsOnce() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock), card = await b.start()
        let given = Brain.Given(known: true, via: .flick, revealed: true, shownAt: clock.now, revealMs: 900, gradeMs: 1500)
        #expect(try await b.answer(card.id, given, next: nil) != nil)
        #expect(try await b.answer(card.id, given, next: nil) == nil)
        #expect(await b.state.turns == 1)
        // Not even a second copy of the app can store it twice.
        let log = try EventLog(path: path), e = try log.events().events[0].event
        #expect(e.payload.p != nil && e.payload.seed != nil && e.payload.revealMs == 900 && e.payload.feed == CurrentFeed.version)
        #expect(try log.append(e) == nil)
        #expect(try log.events().events.count == 1)
        // Back and answered the other way: both answers stay in the log, one counts.
        let back = try await b.undo()!
        #expect(back.word == card.word && back.sentence == card.sentence && back.isReturning && back.id != card.id)
        #expect(try await b.undo() == nil)
        var no = given
        no.known = false
        #expect(try await b.answer(back.id, no, next: nil) != nil)
        #expect(try log.events().events.count == 3)
        #expect(await b.state.turns == 1)
        #expect(try await b.rebuilt() == b.state)
    }

    @Test func crashInTheMiddleOfAWrite() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "crash")
        try await b.play(60, clock: clock, rng: &rng)
        let state = await b.state, n = try EventLog(path: path).lastID
        // The app dies with half a transaction written: copy the files as they lie on the disk at that moment.
        let writer = try SQLiteDatabase(writablePath: path)
        try writer.run("pragma cache_size = 1")
        try writer.run("begin immediate")
        for i in 0..<500 { try writer.run("insert into events(ts, type, word_id, payload) values(0, 'answer', 'x', json_object('card', ?))", "half-\(i)") }
        let copy = scratch()
        for end in ["", "-wal"] { try FileManager.default.copyItem(atPath: path + end, toPath: copy + end) }
        try writer.run("rollback")
        #expect(try EventLog(path: copy).lastID == n)
        #expect(try await brain(copy, clock).state == state)
        // The last record torn off: everything before it is still there.
        let torn = scratch()
        for end in ["", "-wal"] { try FileManager.default.copyItem(atPath: path + end, toPath: torn + end) }
        let wal = try FileHandle(forWritingTo: URL(filePath: torn + "-wal")), size = try wal.seekToEnd()
        try wal.truncate(atOffset: size - 100)
        let left = try EventLog(path: torn).lastID
        #expect(left >= n - 1 && left <= n)
        #expect(try await brain(torn, clock).state.turns >= state.turns - 1)
        // A damaged snapshot is thrown away.
        await b.saveSnapshot()
        try writer.run("update snapshot set state = x'00ff'")
        #expect(try await brain(path, clock).state == state)
    }

    @Test func changedWordList() async throws {
        let path = scratch(), clock = Clock(), b = try brain(path, clock)
        var rng = Rng(seed: "list")
        try await b.play(200, clock: clock, rng: &rng)
        await b.saveSnapshot()
        // The same list without every third word, and in another order.
        let pack = scratch()
        try FileManager.default.copyItem(atPath: packPath, toPath: pack)
        let db = try SQLiteDatabase(writablePath: pack), names = try db.prepare("select name, data from col")
        var columns: [String: [UInt8]] = [:], total = 0
        while try names.step() { columns[names.text(0)] = try Pack.inflated(names.data(1)) }
        for (name, bytes) in columns {
            let cells = bytes.split(separator: 10, omittingEmptySubsequences: false)
            total = cells.count
            let kept = Array(cells.indices.reversed().filter { $0 % 3 != 0 }.map { cells[$0] }.joined(separator: [10]))
            let size = withUnsafeBytes(of: UInt32(kept.count).littleEndian) { Data($0) }
            try db.run("update col set data = ? where name = ?", size + (try (Data(kept) as NSData).compressed(using: .zlib) as Data), name)
        }
        try db.run("delete from chunk")
        try db.run("update meta set value = 'other' where key = 'words_sha'")
        try db.run("pragma wal_checkpoint(truncate)")
        try db.run("pragma journal_mode = delete")
        let changed = try brain(path, clock, pack: pack), log = try EventLog(path: path)
        let state = await changed.state, before = await b.state
        #expect(state.words.count == total - (total + 2) / 3)
        #expect(state.elsewhere > 20 && state.turns + state.elsewhere >= before.turns)
        #expect(try log.events().events.count >= 200)
        // Every word that is still in the list keeps its schedule. Only opening words never reviewed since may be judged again.
        let reviewed = Dictionary(grouping: try log.events().events.map(\.event).filter { $0.type == .answer }, by: { $0.word ?? "" }).filter { $0.value.count > 1 }
        #expect(before.feed.cards.values.filter { reviewed[$0.id] != nil }.count > 10)
        for (word, card) in before.feed.cards where reviewed[card.id] != nil { if let i = state.words.index[card.id] { #expect(state.feed.cards[i] == card, "\(word)") } }
        try await changed.play(20, clock: clock, rng: &rng)
        // Back to the first list: the answers about the missing words count again.
        let back = try brain(path, clock)
        #expect(await back.state.elsewhere == 0)
        #expect(await back.state.turns >= before.turns + 15)
    }
}

struct SpeedTests {
    @Test func fiftyThousandWords() throws {
        var rng = Rng(seed: "big")
        let n = 50_000
        let words = table((0..<n).map { i in ("\(i)|語", 1 / Double(i + 10), -7 + 11 * (Double(i) / Double(n)).squareRoot() + rng.normal(), Double(50 + rng.int(100)) / 100) })
        let time = ContinuousClock()
        var feed = CurrentFeed(words: words, seed: 1), now = 1.79e12, took: [Duration] = []
        for _ in 0..<600 {
            took.append(time.measure {
                let p = feed.next(now: now, tz: 540, hidden: [], rng: &rng)
                feed.answer(Answer(word: p.word, known: rng.next() < 1 / (1 + exp(words.b[p.word])), now: now, tz: 540))
                _ = feed.summary(now: now, tz: 540)
            })
            now += 8000
        }
        took.sort()
        print("SPEED 50,000 words: median \(took[300]), slowest \(took[599]) per card")
        // Other tests and programs share the processor: the limit is checked at 95%, the slowest is printed.
        #expect(took[570] < .milliseconds(50))
    }

    @Test func launch() async throws {
        let time = ContinuousClock()
        var content: Pack?
        let a = try time.measure { content = try Pack(path: packPath) }
        var feed: CurrentFeed?
        let b = time.measure { feed = CurrentFeed(words: content!.words, seed: 1) }
        let clock = Clock(), brain = try brain(scratch(), clock)
        _ = await brain.start()
        let c = await time.measure { _ = await brain.lookAhead() }
        print("SPEED launch: \(content!.words.count) words \(a), estimator and feed \(b), both next cards \(c)")
        #expect(feed != nil)
    }
}

/// The words of a novel come first, chapter by chapter, in its own sentences; its own spellings join the list.
@Test func novelComesFirst() async throws {
    let clock = Clock(), plain = try Pack(path: packPath)
    let known = try #require(plain.words.w.indices.filter { plain.words.w[$0].count == 3 }.max { plain.words.b[$0] < plain.words.b[$1] })
    let json: [String: Any] = [
        "title": "本", "source": "作者『本』", "chapters": ["一", "二"], "size": [10, 10],
        "new": [["id": "90からだ|躰", "w": "躰", "r": "からだ", "as": plain.words.id[known], "ask": 1]],
        "words": [
            ["id": plain.words.id[known], "c": 1, "n": 1, "k": [[1, 1]], "s": [["f": [["これは", ""], [plain.words.w[known], "よみ"], ["だ。", ""]], "a": 3, "n": 3, "t": ["3,3,0,\(plain.words.id[known])"]]]],
            ["id": "90からだ|躰", "c": 0, "n": 2, "k": [[0, 1], [1, 1]], "s": [["f": [["僕の", ""], ["躰", "からだ"], ["。", ""]], "a": 2, "n": 1, "t": []]], "d": [["人のからだ。", "辞書"], ["ほかの意味。", "辞書"]]],
        ]]
    // Another novel with one of the same words, in its own sentence and with its own meaning: it must not mix in.
    let other: [String: Any] = [
        "title": "別", "source": "別人『別』", "chapters": ["甲"], "size": [5], "new": [["id": "90からだ|躰", "w": "躰", "r": "からだ", "as": plain.words.id[known], "ask": 1]],
        "words": [["id": "90からだ|躰", "c": 0, "n": 1, "k": [[0, 1]], "s": [["f": [["躰", "からだ"], ["だ。", ""]], "a": 0, "n": 1, "t": []]], "d": [["べつの意味。", "辞書"]]]]]
    let path = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".sqlite").path
    let b = try Brain(pack: packPath, novels: [JSONSerialization.data(withJSONObject: other), JSONSerialization.data(withJSONObject: json)], log: path) { (clock.now, clock.tz) }
    #expect(await b.start().proposal.purpose == .level)
    for _ in 0..<12 { // the opening
        let c = await b.start()
        if c.proposal.purpose == .teach { break }
        _ = try await b.answer(c.id, .init(known: true, via: .button, revealed: true, shownAt: clock.now, revealMs: 1, gradeMs: 2), next: nil)
        clock.now += 5000
    }
    _ = await b.follow("本")
    let card = await b.start()
    #expect(card.proposal.purpose == .level || card.spelling == "躰")
    let all = try #require(await b.books().last)
    #expect(all.chapters.map(\.left) == [1, 1] && all.pace > 0 && all.pace <= 10)
    // Of 20 running words three have a card: at worst 85% can be read, and marks above need words, never fewer for a higher one.
    #expect(all.readable >= 0.85 && all.readable < 1 && all.chapters[0].readable >= 0.9)
    #expect(all.marks.map(\.words) == all.marks.map(\.words).sorted() && all.marks.last?.words ?? 0 >= 1)
    var seen: [String] = []
    for _ in 0..<40 {
        let c = await b.start()
        if c.proposal.purpose == .teach { seen.append(c.spelling) }
        #expect(await b.chaptersSeen()?.count == (seen.isEmpty || c.spelling == "躰" && c.isNew ? 0 : 1))
        if c.spelling == "躰", seen.count == 1 {
            #expect(c.chapter?.index == 0 && c.chapter?.left == 1)
            #expect(c.pieces.map(\.text).joined() == "僕の躰。" && c.definitions.first?.text == "人のからだ。" && c.more == ["ほかの意味。"] && c.credit == "作者『本』")
        }
        if c.spelling == plain.words.w[known], c.isNew { #expect(c.pieces.map(\.text).joined() == "これは\(c.spelling)だ。" && c.isBook) }
        if seen.count == 2 { break }
        _ = try await b.answer(c.id, .init(known: true, via: .button, revealed: true, shownAt: clock.now, revealMs: 1, gradeMs: 2), next: nil)
        clock.now += 5000
    }
    #expect(seen == ["躰", plain.words.w[known]])
    #expect(await b.chaptersSeen()?.title == "一")
    let last = await b.start()
    _ = try await b.answer(last.id, .init(known: false, via: .button, revealed: true, shownAt: clock.now, revealMs: 1, gradeMs: 2), next: nil)
    #expect(await b.chaptersSeen()?.title == "二")
}
