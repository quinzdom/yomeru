import Foundation
import Testing
@testable import Engine

/// golden.json, made by ios/tools/golden.mjs from engine/*.js.
@dynamicMemberLookup
struct J: @unchecked Sendable {
    let any: Any?
    static let golden = J(any: try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(filePath: #filePath).deletingLastPathComponent().appending(path: "golden.json"))))
    subscript(dynamicMember key: String) -> J { J(any: (any as? [String: Any])?[key]) }
    subscript(_ i: Int) -> J {
        let l = any as? [Any] ?? []
        return J(any: i < l.count ? l[i] : nil)
    }
    var list: [J] { (any as? [Any])?.map { J(any: $0) } ?? [] }
    var isNull: Bool { any == nil || any is NSNull }
    var d: Double { (any as? NSNumber)?.doubleValue ?? .nan }
    var i: Int { (any as? NSNumber)?.intValue ?? Int.min }
    var s: String { any as? String ?? "" }
    var optional: Double? { isNull ? nil : d }
}

func close(_ a: Double, _ b: Double, _ tolerance: Double = 1e-9) -> Bool { a == b || abs(a - b) <= tolerance * max(1, abs(b)) }

func table(_ rows: [(id: String, p: Double, b: Double, bs: Double)]) -> WordTable {
    let n = rows.count
    return WordTable(id: rows.map(\.id), w: rows.map(\.id), r: rows.map(\.id), zipf: Array(repeating: 3, count: n), p: rows.map(\.p), b: rows.map(\.b),
                     bs: rows.map(\.bs), band: Array(repeating: 1, count: n), origin: Array(repeating: "", count: n), comps: Array(repeating: [], count: n),
                     adult: Array(repeating: false, count: n), ratings: Array(repeating: .init(t: 0, g: 0, kg: 0, kf: 0, z: 0), count: n))
}

func goldenTable(_ rows: [J]) -> WordTable {
    let n = rows.count
    return WordTable(id: rows.map { $0[0].s }, w: rows.map { $0[4].s }, r: rows.map { $0[4].s }, zipf: rows.map { $0[5].d }, p: rows.map { $0[1].d },
                     b: rows.map { $0[2].d }, bs: rows.map { $0[3].d }, band: rows.map { $0[8].i }, origin: rows.map { $0[7].s },
                     comps: Array(repeating: [], count: n), adult: Array(repeating: false, count: n),
                     ratings: rows.map { .init(t: 0, g: 0, kg: $0[6].isNull ? .nan : Float($0[6].d), kf: 0, z: 0) }, asks: rows.map { $0[9].i != 0 })
}

let goldenWords = goldenTable(J.golden.words.list)

struct GoldenTests {
    let g = J.golden

    @Test func rng() {
        func seed(_ j: J) -> Rng.Seed {
            if let l = j.any as? [Any] { return .list(l.map { seed(J(any: $0)) }) }
            if let s = j.any as? String { return .text(s) }
            return .number(j.d)
        }
        for c in g.rng.list {
            var r = Rng(seed: seed(c.seed))
            #expect([r.next(), r.next()] == c.next.list.map(\.d))
            #expect([r.int(6), r.int(50000), r.int(4_294_967_296)] == c.ints.list.map(\.i))
            for x in c.normal.list { #expect(close(r.normal(), x.d)) }
            #expect(r.weighted([1, 0, 2.5, 3]) == c.weighted.i)
            #expect(r.shuffled(Array(0..<8)) == c.shuffle.list.map(\.i))
            #expect(r.words.map(Int.init) == c.state.list.map(\.i))
        }
    }

    @Test func fsrs() {
        var n = 0
        for c in g.fsrs.list {
            var o = Scheduler.Options(tzOffsetMinutes: c.o.tzOffsetMinutes.d)
            o.retention = c.o.retention.d; o.seed = .number(c.o.seed.d); o.fuzz = c.o.fuzz.any as! Bool
            o.soonest = c.o.soonest.d; o.today = c.o.today.d
            #expect(o.params == c.o.params.list.map(\.d))
            let srs = Scheduler(o)
            var card = Card(id: c.id.s, now: c.steps[0].now.d)
            for step in c.steps.list {
                let now = step.now.d, four = Grade.allCases.map { srs.review(card, $0, now: now) }
                #expect(step.recall.isNull ? srs.recall(card, now: now) == nil : close(srs.recall(card, now: now)!, step.recall.d))
                for (got, want) in zip(four, step.out.list) {
                    #expect(got.state.rawValue == want[0].s && got.step == want[1].i && got.reps == want[5].i && got.lapses == want[6].i)
                    #expect(got.ivl == want[7].i && close(got.due, want[8].d) && got.dueDay == want[9].optional.map { Int($0) } && got.lastDay == want[10].i)
                    #expect(close(got.memory!.s, want[2].d) && close(got.memory!.ss, want[3].d) && close(got.memory!.d, want[4].d))
                    n += 1
                }
                card = srs.review(card, Grade(rawValue: step.grade.i)!, now: now)
            }
        }
        #expect(n == 120 * 12 * 4)
    }

    @Test func sentences() {
        let p = g.sentences.p.list.map(\.d)
        func pKnow(_ i: Int, _ b: Double?) -> Double? { i >= 0 ? (i == 39 ? nil : p[i]) : b.map { 1 / (1 + exp($0)) } }
        func index(_ id: String) -> Int { id.isEmpty ? -1 : Int(id.dropFirst())! }
        for (k, c) in g.sentences.cases.list.enumerated() {
            let uses = c.uses.list.map { u in
                SentenceUse(word: 0, sentence: u.sent_id.i, text: u.text.s, furi: u.furi.list.map { Furi($0[0].s, $0[1].s) }, start: u.start.i, length: u.len.i,
                            quality: u.q.d, revealing: u.class.i, chars: u.chars.i, fragment: u.fragment.i == 1,
                            tokens: u.toks.list.map { Token(start: $0[0].i, length: $0[1].i, word: index($0[2].s), kind: $0[3].i, b: $0[4].optional) }, own: u.own.i == 1)
            }
            let reveal: SentenceChooser.Reveal = c.reveal.s == "little" ? .little : c.reveal.s == "clear" ? .clear : .neither
            let shown = c.shown.list.map(\.i)
            var rng = Rng(seed: .number(Double(k)))
            #expect(SentenceChooser.choose(uses, shown: shown, reveal: reveal, rng: &rng, pKnow: pKnow) == c.pick.i)
            #expect(SentenceChooser.pick(uses, shown: shown, reveal: reveal, random: nil, pKnow: pKnow) == c.sure.i)
            for (u, want) in zip(uses, c.fits.list) {
                let got = SentenceChooser.fit(u, reveal: reveal, pKnow: pKnow)
                #expect(close(got.fit, want[0].d) && close(got.unknown, want[1].d))
            }
            #expect(SentenceChooser.furigana(uses[0], pKnow: pKnow) == c.furigana.list.map { index($0.s) })
            let layout = SentenceChooser.layout(uses[0], pKnow: pKnow)
            #expect(layout.map { [$0.text, $0.ruby, $0.target ? "1" : "0"] } == c.layout.list.map { [$0.text.s, $0.ruby.s, ($0.target.any as! Bool) ? "1" : "0"] })
        }
    }

    @Test func estimator() throws {
        var worst = 0.0
        func check(_ a: Double, _ b: Double, _ what: @autoclosure () -> String) {
            let off = abs(a - b) / max(1, abs(b))
            worst = max(worst, off)
            #expect(off <= 1e-9, "\(what()): \(a) instead of \(b)")
        }
        let probe = g.estimator.probe.list.map(\.i)
        #expect(g.estimator.cases.list.count == 7)
        for c in g.estimator.cases.list {
            var rng = Rng(seed: .number(c.seed.d)), t = CurrentEstimator(words: goldenWords)
            for (k, s) in c.steps.list.enumerated() {
                let got = t.next(rng: &rng)
                guard got == s.asked.i else { Issue.record("\(c.name.s) question \(k): \(got) instead of \(s.asked.i)"); break }
                t.answer(s.word.i, known: s.known.any as! Bool, info: AnswerInfo(sentenceClass: s.cls.optional.map { Int($0) }, day: s.day.optional))
                if !s.e.isNull {
                    let e = t.estimate()
                    for (a, b) in [(e.known, s.e.known), (e.lo, s.e.lo), (e.hi, s.e.hi), (e.coverage, s.e.coverage), (e.covLo, s.e.covLo), (e.covHi, s.e.covHi), (e.level, s.e.level)] {
                        check(a, b.d, "\(c.name.s) estimate \(k)")
                    }
                    #expect(e.band == s.e.band.i)
                }
                if !s.p.isNull {
                    for (a, b) in zip(t.predict(probe), s.p.list) { check(a, b.d, "\(c.name.s) predict \(k)") }
                }
                if s.restore.any as! Bool {
                    let data = try JSONEncoder().encode(t.saved)
                    let back = CurrentEstimator(saved: try JSONDecoder().decode(CurrentEstimator.Saved.self, from: data), words: goldenWords)
                    #expect(back == t)
                    t = back
                }
            }
        }
        print("GOLDEN estimator: largest relative difference \(worst)")
    }

    /// Time of one question and its answer on the full list: swift test -c release -Xswiftc -enable-testing --filter estimatorSpeed
    @Test func estimatorSpeed() throws {
        let words = try Pack(path: packPath).words
        var t = CurrentEstimator(words: words), rng = Rng(seed: "speed"), times: [Double] = [], day = 20000.0
        for k in 0..<200 {
            if k % 9 == 8 { day += 1 }
            let took = ContinuousClock().measure {
                let i = t.next(rng: &rng)
                t.answer(i, known: rng.next() < 1 / (1 + exp(words.b[i])), info: AnswerInfo(sentenceClass: 1, day: day))
            }
            times.append(took / .milliseconds(1))
        }
        print("SPEED estimator: \(words.count) words, mean \(times.reduce(0, +) / 200) ms, worst \(times.max()!) ms")
    }

    @Test func feed() throws {
        #expect(g.feed.list.count == 6)
        var worst = 0.0
        func check(_ a: Double, _ b: Double, _ what: @autoclosure () -> String) {
            let off = abs(a - b) / max(1, abs(b))
            worst = max(worst, off)
            #expect(off <= 1e-9, "\(what()): \(a) instead of \(b)")
        }
        /// Times are compared to the millisecond.
        func time(_ a: Double?, _ b: J) -> Bool { b.isNull ? a == nil : a.map { abs($0 - b.d) < 1e-3 } ?? false }
        for (s, c) in g.feed.list.enumerated() {
            let words = c.short.i == 0 ? goldenWords : goldenTable(Array(J.golden.words.list.prefix(c.short.i)))
            var feed = CurrentFeed(words: words, seed: c.seed.i), rng = Rng(seed: ["feed", .number(Double(s))])
            for (k, step) in c.steps.list.enumerated() {
                let now = step[0].d
                var other = feed
                let got = feed.next(now: now, tz: 540, hidden: [], rng: &rng)
                guard got.word == step[1].i, got.purpose.rawValue == step[2].s else { Issue.record("person \(s) card \(k): \(got) instead of \(step[1].i) \(step[2].s)"); break }
                check(got.p, step[3].d, "p, card \(k)")
                // Replaying the card leaves the same state as choosing it.
                if other.book.pending == nil {
                    other.resume(got, now: now, tz: 540, hidden: [])
                    guard other == feed else { Issue.record("person \(s) card \(k): resume differs from next"); break }
                }
                let before = (feed, rng)
                feed.answer(Answer(word: got.word, known: step[4].i == 1, now: now, tz: 540, sentenceClass: step[5].i))
                if !step[7].isNull {
                    let a = feed.summary(now: now, tz: 540), b = step[7]
                    for (x, y) in [(a.known, b.known), (a.lo, b.lo), (a.hi, b.hi), (a.coverage, b.coverage)] { check(x, y.d, "summary, card \(k)") }
                    #expect(a.shown == (b.shown.any as! Bool) && a.learning == b.learning.i && a.due == b.due.i)
                }
                if !step[8].isNull {
                    #expect(step[8].list.count == feed.book.seen.count)
                    for row in step[8].list {
                        guard let i = words.index[row[0].s], let x = feed.book.seen[i] else { Issue.record("word \(row[0].s) not seen"); continue }
                        check(x.belief, row[2].d, "belief, card \(k)")
                        #expect(x.status.rawValue == row[1].i && x.parkedAt == row[3].d, "word \(i), card \(k)")
                        #expect(time(x.checkAt, row[4]) && time(x.due, row[5]), "due, word \(i), card \(k)")
                    }
                }
                if step[6].i == 1 { (feed, rng) = before }
                if step[9].i == 1 {
                    let data = try JSONEncoder().encode(feed.saved)
                    let back = CurrentFeed(saved: try JSONDecoder().decode(CurrentFeed.Saved.self, from: data), words: words, seed: c.seed.i)
                    #expect(back == feed)
                    feed = back
                }
            }
        }
        print("GOLDEN feed: largest relative difference \(worst)")
    }

    /// Release: swift test -c release -Xswiftc -enable-testing --filter Speed
    @Test func longLogSpeed() throws {
        let words = try Pack(path: packPath).words, time = ContinuousClock()
        func ms(_ d: Duration) -> Double { d / .milliseconds(1) }
        // A log of 5,000 answers, as the app writes it.
        var live = Learner(words: words, seed: 1), events: [Event] = [], rng = Rng(seed: "long"), now = 1.79e12
        for k in 0..<5000 {
            var copy = live.feed
            let p = copy.next(now: now, tz: 540, hidden: [], rng: &rng)
            var x = Event.Payload()
            (x.card, x.tz, x.purpose, x.p, x.rule, x.sentenceClass) = ("\(k)", 540, p.purpose, p.p, p.rule, 1)
            x.known = rng.next() < (p.purpose == .review ? 0.85 : 1 / (1 + exp(words.b[p.word])))
            x.candidates = p.candidates?.map { .init(id: words.id[$0.word], score: $0.score) }
            let e = Event(ts: now, type: .answer, word: words.id[p.word], payload: x)
            events.append(e)
            live.apply(e)
            now += k % 100 == 99 ? 86_400_000 : 8000
        }
        var again: Learner?
        let replay = time.measure { again = Learner.replay(events, words: words, seed: 1) }
        #expect(again?.feed == live.feed)
        print("SPEED replay: 5,000 answers (\(live.feed.book.first.count) first) \(ms(replay)) ms")
        // 5,000 first answers in the log, then ordinary cards.
        var feed = CurrentFeed(words: words, seed: 1)
        for i in 0..<5000 {
            let w = (i * 4391) % words.count
            feed.answer(Answer(word: w, known: rng.next() < 1 / (1 + exp(words.b[w])), now: now, tz: 540))
        }
        var cards: [Double] = [], summaries: [Double] = []
        now += 2 * 86_400_000
        for _ in 0..<600 {
            var p: Proposal?
            var took = time.measure { p = feed.next(now: now, tz: 540, hidden: [], rng: &rng) }
            took += time.measure { feed.answer(Answer(word: p!.word, known: rng.next() < 0.8, now: now, tz: 540)) }
            cards.append(ms(took))
            summaries.append(ms(time.measure { _ = feed.summary(now: now, tz: 540) }))
            now += 8000
        }
        // First-time answers, which the estimator hears: now and then one that refits the grid.
        var firsts: [Double] = []
        var more = feed
        for i in 5000..<5600 {
            let w = (i * 4391) % words.count, known = rng.next() < 1 / (1 + exp(words.b[w]))
            firsts.append(ms(time.measure { more.answer(Answer(word: w, known: known, now: now, tz: 540)) }))
        }
        firsts.sort()
        print("SPEED first-time answer after 5,000: median \(firsts[300]) ms, worst \(firsts[599]) ms")
        // New words too: with reviews waiting the feed does not get to them.
        for _ in 0..<3 {
            var c = feed
            c.book.taught = []
            c.book.checks = []
            c.book.queue = []
            c.book.sinceLevel = 0
            print("SPEED new choice among all words: \(ms(time.measure { _ = c.next(now: now, tz: 540, hidden: [], rng: &rng) })) ms")
        }
        cards.sort()
        summaries.sort()
        print("SPEED next+answer after 5,000 first answers: median \(cards[300]) ms, worst \(cards[599]) ms; summary median \(summaries[300]) ms, worst \(summaries[599]) ms")
    }

}
