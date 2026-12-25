import Foundation

/// Everything known about the person: a value computed from the log, event by event.
public struct Learner: Equatable, Sendable {
    /// What the estimate was when a day of use began.
    public struct Day: Equatable, Sendable, Codable {
        public var day: Int, known: Double, lo: Double, hi: Double, shown: Bool, learned: Int
    }

    struct Rest: Equatable, Codable {
        /// Sentences seen with each word, oldest first, the latest eight.
        var sentences: [Int: [Int]] = [:]
        var saved: [Int] = []
        var hidden: Set<Int> = []
        var reported: Set<Int> = []
        /// Answers and hidden cards that count; also the number that seeds the next choice.
        var turns = 0
        var days: [Day] = []
        var today: Int?
        /// Events about words that are not in this word list. They stay in the log.
        var elsewhere = 0
        /// Measuring cards the person asked for that are still to come.
        var measure: Int?
    }

    public internal(set) var feed: CurrentFeed
    var rest = Rest()
    let words: WordTable, seed: Int

    public var saved: [Int] { rest.saved }
    public var hidden: Set<Int> { rest.hidden }
    public var turns: Int { rest.turns }
    public var elsewhere: Int { rest.elsewhere }

    public init(words: WordTable, seed: Int) {
        (self.words, self.seed) = (words, seed)
        feed = CurrentFeed(words: words, seed: seed)
    }

    public static func == (a: Self, b: Self) -> Bool { a.feed == b.feed && a.rest == b.rest && a.seed == b.seed }

    // MARK: Snapshot

    static let version = "1/" + CurrentFeed.version
    private struct Saved: Codable { var feed: CurrentFeed.Saved, rest: Rest }
    func encoded() throws -> Data { try JSONEncoder().encode(Saved(feed: feed.saved, rest: rest)) }
    init(encoded: Data, words: WordTable, seed: Int) throws {
        let s = try JSONDecoder().decode(Saved.self, from: encoded)
        (self.words, self.seed, rest) = (words, seed, s.rest)
        feed = CurrentFeed(saved: s.feed, words: words, seed: seed)
    }

    // MARK: Events

    /// Words taught here that have left the short learning steps.
    public var learned: Int { feed.cards.values.reduce(0) { $0 + ($1.state == .review ? 1 : 0) } }

    static func day(_ ts: Double, _ tz: Double) -> Int { Scheduler(.init(tzOffsetMinutes: tz)).dayOf(ts) }

    private mutating func startDay(_ ts: Double, _ tz: Double) {
        let day = Self.day(ts, tz)
        guard day != rest.today else { return }
        if let before = rest.today {
            let s = feed.summary(now: ts, tz: tz)
            rest.days.append(Day(day: before, known: s.known, lo: s.lo, hi: s.hi, shown: s.shown, learned: learned))
        }
        rest.today = day
    }

    private mutating func measured(_ purpose: Purpose?) {
        if purpose == .level, let n = rest.measure { rest.measure = n > 1 ? n - 1 : nil }
    }

    /// Takes in one event. Undo is not one of them: see `replay` and `Brain.undo`.
    mutating func apply(_ e: Event) {
        let word = e.word.flatMap { words.index[$0] }
        if e.word != nil, word == nil {
            rest.elsewhere += 1
            if e.type == .answer { feed.skip(e.payload.purpose ?? .random, now: e.ts); measured(e.payload.purpose) }
            return
        }
        let x = e.payload
        switch e.type {
        case .undo: break
        case .answer:
            guard let word, let known = x.known else { return }
            let tz = x.tz ?? 540
            startDay(e.ts, tz)
            if let purpose = x.purpose, let p = x.p {
                let candidates = x.candidates?.compactMap { c in words.index[c.id].map { Proposal.Candidate(word: $0, score: c.score) } }
                feed.resume(Proposal(word: word, purpose: purpose, p: p, candidates: candidates, rule: x.rule), now: x.shownAt ?? e.ts, tz: tz, hidden: rest.hidden)
            }
            feed.answer(Answer(word: word, known: known, now: e.ts, tz: tz, ms: x.revealMs ?? x.gradeMs, sentence: x.sentence,
                               sentenceClass: x.sentenceClass ?? 1, seenBefore: x.seenBefore ?? false))
            if let s = x.sentence {
                var list = rest.sentences[word] ?? []
                list.append(s)
                if !known, let example = x.example { list.append(example) }
                rest.sentences[word] = Array(list.suffix(8))
            }
            rest.turns += 1
            measured(x.purpose)
        case .measure: rest.measure = x.cards
        case .hide:
            guard let word else { return }
            rest.hidden.insert(word)
            rest.turns += 1
        case .unhide:
            if let word { rest.hidden.remove(word) }
        case .save:
            if let word, !rest.saved.contains(word) { rest.saved.append(word) }
        case .unsave:
            rest.saved.removeAll { $0 == word }
        case .report:
            if let s = x.sentence { rest.reported.insert(s) }
        }
    }

    /// The state after a whole log. Undone cards are left out, so an undo works at any distance.
    static func replay(_ events: [Event], words: WordTable, seed: Int) -> Learner {
        let undone = Set(events.lazy.filter { $0.type == .undo }.compactMap(\.payload.card))
        var l = Learner(words: words, seed: seed)
        for e in events where !(e.payload.card.map(undone.contains) ?? false) || (e.type != .answer && e.type != .hide) { l.apply(e) }
        return l
    }

    // MARK: Questions about the person

    public func summary(now: Double, tz: Double) -> FeedSummary { feed.summary(now: now, tz: tz) }

    /// For choosing sentences and furigana: also answers for words outside the list, by their difficulty.
    func knows(_ tokens: some Sequence<Token>, now: Double, tz: Double) -> SentenceChooser.PKnow {
        var outside: [Double: Int] = [:], needed = Set<Int>()
        for t in tokens {
            if t.word >= 0 { needed.insert(t.word) } else if let b = t.b, let near = words.nearest(difficulty: b) { outside[b] = near; needed.insert(near) }
        }
        let list = needed.sorted(), p = Dictionary(uniqueKeysWithValues: zip(list, feed.pKnow(list, now: now, tz: tz)))
        return { word, b in word >= 0 ? p[word] : b.flatMap { outside[$0] }.flatMap { p[$0] } }
    }
}
