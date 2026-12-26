import Foundation

/// A card with everything the screen needs to draw it.
public struct ShownCard: Equatable, Sendable, Identifiable {
    /// Names this one showing.
    public private(set) var id: String
    public var word: Int, wordID: String
    public var spelling: String, reading: String
    /// The word itself with its reading over each kanji.
    public var furi: [Furi]
    public var proposal: Proposal
    /// The sentence, or the bare word when none exists.
    public var pieces: [SentenceChooser.Piece]
    public var sentence: Int?, sentenceClass: Int, seenBefore: Bool
    public var credit: String, isBook: Bool
    /// Definitions for this person's band first.
    public var definitions: [Pack.Definition]
    /// A new word of the novel: its chapter, from 0, and how many of the chapter's words are still to be shown, with this one.
    public var chapter: (index: Int, left: Int)? { chapterIndex.map { ($0, chapterLeft) } }
    var chapterIndex: Int?, chapterLeft = 0
    /// The other meanings of the same entry.
    public var more: [String] = []
    /// A sentence that makes the meaning clear, for the answer side.
    public var example: [SentenceChooser.Piece], exampleID: Int?
    public var seed: Int
    public var isSaved: Bool
    /// Number of the card since the first launch, for the two lines of explanation.
    public var turn: Int
    /// The first time this person meets the word here.
    public var isNew: Bool
    /// Taken back: shown with its answer open.
    public var isReturning = false
    /// Measuring cards still to come that the person asked for, with this one.
    public var measuring: Int?
    public var facts: Facts

    /// For 詳しい情報.
    public struct Facts: Equatable, Sendable {
        /// Place in the order of frequency, from 1, and the share of running text.
        public var rank: Int, share: Double
        /// wago, kango, gairaigo or mixed; and the part of speech.
        public var origin: String, pos: String
        /// Earlier answers to this word, and when the last one was.
        public var answers: Int, right: Int, last: Double?
    }

    /// The same card for a new showing.
    func returned(isSaved: Bool) -> ShownCard {
        var c = self
        (c.id, c.isSaved, c.isReturning) = (UUID().uuidString, isSaved, true)
        return c
    }
}

public struct Entry: Sendable, Equatable {
    public var furi: [Furi], reading: String, otherReadings: [String], pos: String
    public var definitions: [Pack.Definition], kanji: [Pack.Kanji]
    /// Other words of the list written with the same kanji, most useful first.
    public var relatives: [String: [Furi]]
}

public struct WordRow: Sendable, Equatable, Identifiable {
    public var id: Int, spelling: String, reading: String, standing: Standing, isHidden: Bool, isSaved: Bool
}

public struct Overview: Sendable, Equatable {
    public var summary: FeedSummary, total: Int, learned: Int, answers: Int
    public var days: [Learner.Day]
}

/// The one owner of the data, the log and the state. The screens talk only to this.
public actor Brain {
    /// How a card was answered.
    public struct Given: Sendable {
        public var known: Bool, via: Event.Via, revealed: Bool, shownAt: Double, revealMs: Double?, gradeMs: Double
        public init(known: Bool, via: Event.Via, revealed: Bool, shownAt: Double, revealMs: Double?, gradeMs: Double) {
            (self.known, self.via, self.revealed, self.shownAt, self.revealMs, self.gradeMs) = (known, via, revealed, shownAt, revealMs, gradeMs)
        }
    }
    /// The next card for either answer, ready before the answer is given.
    public struct Ahead: Sendable { public var card: String, ifKnown: ShownCard, ifMissed: ShownCard }

    private let content: Pack, log: EventLog, app: String
    private let clock: @Sendable () -> (now: Double, tz: Double)
    private(set) var learner: Learner
    private var current: ShownCard?
    /// The state before each of the last cards, for going back.
    private var past: [(card: ShownCard, before: Learner)] = []
    private var sinceSnapshot = 0
    /// For each novel the order of its words, and the words of each chapter.
    private let plans: [(plan: Plan, chapters: [[Int]])]
    /// The novel whose words come before all other new words.
    private var follows: Int?
    /// Rows of the log that this version could not read.
    public let unreadable: Int

    public static let systemClock: @Sendable () -> (now: Double, tz: Double) = {
        (Date().timeIntervalSince1970 * 1000, Double(TimeZone.current.secondsFromGMT()) / 60)
    }

    public init(pack: String, novels: [Data] = [], log path: String, app: String = "", clock: @escaping @Sendable () -> (now: Double, tz: Double) = Brain.systemClock) throws {
        content = try Pack(path: pack, novels: novels.map { try Novel($0) })
        plans = content.novels.indices.map(content.plan)
        log = try EventLog(path: path)
        (self.app, self.clock) = (app, clock)
        (learner, unreadable) = try Self.load(log, content)
    }

    private static func snapshotVersion(_ content: Pack) -> String { Learner.version + "/" + content.wordsHash }

    private static func load(_ log: EventLog, _ content: Pack) throws -> (Learner, Int) {
        if let snap = log.snapshot(version: snapshotVersion(content)), var l = try? Learner(encoded: snap.state, words: content.words, seed: log.seed) {
            let (rest, bad) = try log.events(after: snap.event)
            // An undo reaches back before the snapshot only if the app stopped between the two: then everything is replayed.
            if !rest.contains(where: { $0.event.type == .undo }) {
                for (_, e) in rest { l.apply(e) }
                return (l, bad)
            }
        }
        let (all, bad) = try log.events()
        return (Learner.replay(all.map(\.event), words: content.words, seed: log.seed), bad)
    }

    /// The state computed again from the whole log. For tests, and after an import.
    func rebuilt() throws -> Learner { Learner.replay(try log.events().events.map(\.event), words: content.words, seed: log.seed) }

    // MARK: Cards

    public func start() -> ShownCard {
        if let current { return current }
        let card = next(after: learner)
        current = card
        return card
    }

    /// The novel new words come from, by its title; nil for none. A new word that is on the screen gives way to one of the novel, and back.
    public func follow(_ title: String?) -> ShownCard? {
        let to = title.flatMap { t in content.novels.firstIndex { $0.title == t } }
        guard to != follows else { return nil }
        follows = to
        guard let c = current, c.proposal.purpose != .review, c.measuring == nil else { return nil }
        let card = next(after: learner)
        current = card
        return card
    }

    public struct Chapter: Sendable, Identifiable {
        public var id: Int, title: String
        /// Words still to be shown, and all its words with the chance that the person reads them.
        public var left: Int, block: WordBlock
        /// Share of its running words the person can read, kana and grammar with them.
        public var readable: Double
        /// How far into the chapter every word has been shown or is surely known, from 0 to 1.
        public var reach: Double
    }
    /// A share of the running words of the novel, and about how many words have to be learned until then, in the order they are taught. 0: reached.
    public struct Mark: Sendable, Equatable { public var share: Double, words: Int }
    public static let shares = [0.9, 0.95, 0.98, 0.99, 1]
    public struct Book: Sendable, Identifiable {
        public var title: String, author: String, chapters: [Chapter], readable: Double, marks: [Mark]
        /// Seconds a word still to be shown takes on its first day (`Diary.newPace`).
        public var pace: Double
        public var id: String { title }
    }

    public func books() -> [Book] {
        let (now, tz) = clock(), p = learner.feed.chances(now: now, tz: tz), pace = ((try? diary()) ?? Diary()).newPace
        return content.novels.indices.map { book($0, p, pace) }
    }

    private func book(_ n: Int, _ p: [Double], _ pace: Double) -> Book {
        let novel = content.novels[n], (plan, chapters) = plans[n], words = content.words
        var unread = [Double](repeating: 0, count: chapters.count), gain: [Int: Double] = [:]
        for x in content.counts(n) where unread.indices.contains(x.chapter) {
            unread[x.chapter] += Double(x.count) * (1 - p[x.word])
            gain[x.word, default: 0] += Double(x.count) * (1 - p[x.word])
        }
        let size = novel.size.count == chapters.count ? novel.size : chapters.map { max(1, $0.count) }, all = Double(max(1, size.reduce(0, +)))
        let missing = unread.reduce(0, +), places = content.places(n)
        let marks = Self.shares.map { share -> Mark in
            var still = missing, count = 0.0
            for i in plan.words {
                if still <= max((1 - share) * all, 0.5) { break }
                still -= gain[i] ?? 0
                count += 1 - p[i]
            }
            return Mark(share: share, words: Int(count.rounded(.up)))
        }
        let parts = zip(novel.chapters, chapters).enumerated().map { i, x in
            let next = learner.feed.front(Plan(words: x.1, always: plan.always), hidden: learner.rest.hidden)
            return Chapter(id: i, title: x.0, left: learner.feed.waiting(x.1, plan, hidden: learner.rest.hidden),
                    block: WordBlock(id: i, words: x.1.map { MapWord(id: $0, spelling: words.w[$0], chance: p[$0], standing: learner.feed.standing(of: $0)) }),
                    readable: 1 - unread[i] / Double(max(1, size[i])), reach: next < 0 ? 1 : places[next] ?? 0)
        }
        return Book(title: novel.title, author: novel.author, chapters: parts, readable: 1 - missing / all, marks: marks, pace: pace)
    }

    /// How many chapters of the novel that is followed, from the first, have had all their words shown; and the title of the last of these.
    public func chaptersSeen() -> (count: Int, title: String)? {
        guard let n = follows else { return nil }
        let (plan, chapters) = plans[n], word = learner.feed.front(plan, hidden: learner.rest.hidden)
        let seen = word < 0 ? chapters.count : chapters.firstIndex { $0.contains(word) } ?? 0
        return (seen, seen > 0 ? content.novels[n].chapters[seen - 1] : "")
    }

    /// Chooses and prepares the card that follows a state. The state itself never changes here: what the feed did while
    /// choosing is part of the event of the answer, so the live state is always exactly the log, applied.
    /// The seed depends only on the person and the turn: the same moment gives the same card.
    private func next(after learner: Learner) -> ShownCard {
        let (now, tz) = clock(), turn = learner.turns
        var l = learner, rng = Rng(seed: ["next", .number(Double(l.seed)), .number(Double(turn))])
        let proposal = l.feed.next(now: now, tz: tz, hidden: l.rest.hidden, measuring: l.rest.measure != nil, plan: follows.map { plans[$0].plan }, rng: &rng)
        return prepare(proposal, learner, turn: turn, now: now, tz: tz)
    }

    private func prepare(_ proposal: Proposal, _ l: Learner, turn: Int, now: Double, tz: Double, only: Int? = nil) -> ShownCard {
        let word = proposal.word, words = content.words
        var rng = Rng(seed: ["sentence", .number(Double(l.seed)), .number(Double(turn))])
        func fine(_ list: [SentenceUse]) -> [SentenceUse] { list.filter { !l.rest.reported.contains($0.sentence) && (only == nil || only == $0.sentence) } }
        let bank = fine(content.uses(of: word)), here = follows.map { fine(content.novelUses(of: word, in: $0)) } ?? []
        let novel = here.isEmpty && bank.isEmpty ? fine(content.novelUses(of: word)) : here
        let met = l.rest.sentences[word] ?? []
        // The novel's own sentences until each has been shown, then all.
        let uses = novel.contains { !met.contains($0.sentence) } ? novel : novel + bank
        let pKnow = l.knows(uses.lazy.flatMap(\.tokens), now: now, tz: tz), shown = l.rest.sentences[word] ?? []
        let detail = content.detail(of: word)
        let use = SentenceChooser.choose(uses, shown: shown, reveal: .little, rng: &rng, pKnow: pKnow).map { uses[$0] }
        var example: SentenceUse?
        if let use {
            let others = uses.filter { $0.sentence != use.sentence && !$0.fragment }
            example = SentenceChooser.pick(others, shown: shown + [use.sentence], reveal: .clear, random: nil, pKnow: pKnow).map { others[$0] }
        }
        let credit = use.map(content.credit) ?? (label: "", isBook: false)
        let past = (try? log.history(of: words.id[word])) ?? (answers: 0, right: 0, last: nil)
        let band = l.feed.summary(now: now, tz: tz).band
        let definitions = content.definitions(of: word, in: use)
        let mine = follows.map { plans[$0] }, chapter = proposal.purpose == .teach ? mine?.chapters.firstIndex { $0.contains(word) } : nil
        return ShownCard(
            id: UUID().uuidString, word: word, wordID: words.id[word], spelling: words.w[word], reading: words.r[word], furi: detail.furi, proposal: proposal,
            pieces: use.map { SentenceChooser.layout($0, pKnow: pKnow) } ?? detail.furi.map { .init(text: $0.text, ruby: "", target: true, answer: $0.reading) },
            sentence: use?.sentence, sentenceClass: use?.revealing ?? 0, seenBefore: use.map { shown.contains($0.sentence) } ?? !shown.isEmpty,
            credit: credit.label, isBook: credit.isBook,
            definitions: band <= 3 ? definitions : definitions.filter { !$0.easy } + definitions.filter(\.easy),
            chapterIndex: chapter, chapterLeft: chapter.flatMap { c in mine.map { l.feed.waiting($0.chapters[c], $0.plan, hidden: l.rest.hidden) } } ?? 0,
            more: definitions.first?.easy == false || band > 3 ? content.more(of: word, in: use) : [],
            example: example.map { SentenceChooser.layout($0, pKnow: pKnow) } ?? [], exampleID: example?.sentence,
            seed: l.seed, isSaved: l.rest.saved.contains(word), turn: turn, isNew: l.feed.standing(of: word) == .unseen,
            measuring: proposal.purpose == .level ? l.rest.measure : nil,
            facts: .init(rank: words.place(of: word), share: words.p[word], origin: words.origin[word], pos: detail.pos, answers: past.answers, right: past.right, last: past.last))
    }

    #if DEBUG
    /// For looking at the screens: a word with its longest sentence (of at least `chars` characters, from any word), as the current card.
    public func stage(spelling: String?, chars: Int, text: String = "") -> ShownCard? {
        let (now, tz) = clock()
        let words = spelling.map { s in content.words.w.indices.filter { content.words.w[$0] == s } } ?? Array(content.words.w.indices)
        for w in words {
            guard let use = (content.novelUses(of: w) + content.uses(of: w)).filter({ use in use.chars >= chars && (text.isEmpty || SentenceChooser.layout(use, pKnow: { _, _ in 1 }).map(\.text).joined().contains(text)) }).max(by: { $0.chars < $1.chars }) else { continue }
            let card = prepare(Proposal(word: w, purpose: .random, p: 0.5), learner, turn: learner.turns, now: now, tz: tz, only: use.sentence)
            current = card
            return card
        }
        return nil
    }

    /// Answers `n` cards like a reader of a given level, one every ten seconds, 120 a day until now.
    public func rehearse(_ n: Int, level: Double) throws {
        var rng = Rng(seed: ["rehearse", .number(level)])
        let end = clock().now
        for i in 0..<n {
            let ts = end - Double((n - 1 - i) / 120) * 86_400_000 - Double((n - 1 - i) % 120) * 10_000
            let l = learner, tz = clock().tz
            var copy = l, choice = Rng(seed: .number(Double(i)))
            let p = copy.feed.next(now: ts, tz: tz, hidden: l.rest.hidden, rng: &choice)
            var x = Event.Payload()
            (x.card, x.tz, x.purpose, x.p) = ("rehearsal-\(i)", tz, p.purpose, p.p)
            x.known = p.purpose == .review ? rng.next() < 0.85 : rng.next() < 1 / (1 + exp(content.words.b[p.word] - level))
            x.candidates = p.candidates?.map { .init(id: content.words.id[$0.word], score: $0.score) }
            let e = Event(ts: ts, type: .answer, word: content.words.id[p.word], payload: x)
            try log.append(e)
            learner.apply(e)
        }
        current = nil
    }
    #endif

    private func event(_ card: ShownCard, _ given: Given) -> Event {
        let (now, tz) = clock()
        var x = Event.Payload()
        (x.card, x.known, x.via, x.revealed, x.tz) = (card.id, given.known, given.via, given.revealed, tz)
        (x.sentence, x.sentenceClass, x.seenBefore, x.example) = (card.sentence, card.sentenceClass, card.seenBefore, given.known ? nil : card.exampleID)
        (x.shownAt, x.revealMs, x.gradeMs) = (given.shownAt, given.revealMs, given.gradeMs)
        (x.purpose, x.p, x.rule, x.seed) = (card.proposal.purpose, card.proposal.p, card.proposal.rule, card.seed)
        x.candidates = card.proposal.candidates?.map { .init(id: content.words.id[$0.word], score: $0.score) }
        (x.feed, x.words, x.app) = (CurrentFeed.version, content.wordsHash, app)
        return Event(ts: now, type: .answer, word: card.wordID, payload: x)
    }

    /// How long until the current word comes back after either answer.
    public func waits() -> (known: Wait, missed: Wait)? {
        guard let c = current else { return nil }
        let (now, tz) = clock()
        func wait(_ known: Bool) -> Wait { learner.feed.wait(c.word, known: known, purpose: c.proposal.purpose, now: now, tz: tz) }
        return (wait(true), wait(false))
    }

    /// Both possible next cards.
    public func lookAhead() -> Ahead? {
        guard let current, let known = nextCard(after: current.id, known: true), let missed = nextCard(after: current.id, known: false) else { return nil }
        return Ahead(card: current.id, ifKnown: known, ifMissed: missed)
    }

    /// The card that would follow this answer. One at a time, so that a real answer never waits for both.
    public func nextCard(after card: String, known: Bool) -> ShownCard? {
        guard let current, current.id == card else { return nil }
        var l = learner
        l.apply(event(current, Given(known: known, via: .flick, revealed: true, shownAt: clock().now, revealMs: nil, gradeMs: 0)))
        return next(after: l)
    }

    /// Stores the answer. `next` is the card already on the screen (from `lookAhead`), or nil to choose one now.
    /// Returns the card to show, or nil if this showing has been answered before: then nothing changes.
    public func answer(_ card: String, _ given: Given, next: ShownCard?) throws -> ShownCard? {
        guard let shown = current, shown.id == card else { return nil }
        let e = event(shown, given)
        guard let id = try log.append(e) else { return nil }
        remember(shown)
        learner.apply(e)
        let following = next.flatMap { $0.turn == learner.turns && !learner.rest.hidden.contains($0.word) ? $0 : nil } ?? self.next(after: learner)
        current = following
        snapshotIfNeeded(id)
        return following
    }

    private func remember(_ card: ShownCard) {
        past.append((card, learner))
        if past.count > 30 { past.removeFirst() }
    }

    /// Takes back the last card, answered or hidden, and returns it, to be shown with its answer closed. nil at the beginning.
    public func undo() throws -> ShownCard? {
        guard let (old, before) = past.last else { return nil }
        var x = Event.Payload()
        x.card = old.id
        guard try log.append(Event(ts: clock().now, type: .undo, word: old.wordID, payload: x)) != nil else { past.removeLast(); return nil }
        past.removeLast()
        // Saved words and reported sentences are not part of the answer: they stay.
        let (saved, reported) = (learner.rest.saved, learner.rest.reported)
        learner = before
        (learner.rest.saved, learner.rest.reported) = (saved, reported)
        log.deleteSnapshot()
        sinceSnapshot += 1
        let again = old.returned(isSaved: saved.contains(old.word))
        current = again
        return again
    }

    public var canUndo: Bool { !past.isEmpty }

    /// もう出さない: a wish, not evidence. Goes on to the next card and can be taken back like an answer.
    public func hide(_ card: String) throws -> ShownCard? {
        guard let shown = current, shown.id == card else { return nil }
        var x = Event.Payload()
        x.card = shown.id
        let e = Event(ts: clock().now, type: .hide, word: shown.wordID, payload: x)
        guard let id = try log.append(e) else { return nil }
        remember(shown)
        learner.apply(e)
        let next = next(after: learner)
        current = next
        snapshotIfNeeded(id)
        return next
    }

    /// もう一度測る: the next `n` cards measure the level. The card on the screen makes room for the first of them.
    public func measure(_ n: Int) throws -> ShownCard {
        var x = Event.Payload()
        x.cards = n
        let e = Event(ts: clock().now, type: .measure, word: nil, payload: x)
        guard let id = try log.append(e) else { return start() }
        learner.apply(e)
        past = [] // 戻る does not reach back across it
        let next = next(after: learner)
        current = next
        snapshotIfNeeded(id)
        return next
    }

    public func setSaved(_ word: Int, _ on: Bool) throws {
        let e = Event(ts: clock().now, type: on ? .save : .unsave, word: content.words.id[word], payload: .init())
        try log.append(e)
        learner.apply(e)
        if current?.word == word { current?.isSaved = on }
    }

    /// The sentence is never shown again. The card stays as it is.
    public func report(sentence: Int, word: Int) throws {
        var x = Event.Payload()
        x.sentence = sentence
        let e = Event(ts: clock().now, type: .report, word: content.words.id[word], payload: x)
        try log.append(e)
        learner.apply(e)
    }

    // MARK: Keeping

    private func snapshotIfNeeded(_ id: Int) {
        sinceSnapshot += 1
        if sinceSnapshot >= 25 { saveSnapshot() }
    }

    /// Also called when the app goes to the background.
    public func saveSnapshot() {
        guard sinceSnapshot > 0 else { return }
        sinceSnapshot = 0
        if let data = try? learner.encoded() { try? log.saveSnapshot(data, after: log.lastID, version: Self.snapshotVersion(content)) }
    }

    public func export() throws -> Data { try log.export() }

    public func merge(_ data: Data) throws -> (added: Int, card: ShownCard) {
        let n = try log.merge(data)
        if n > 0 {
            learner = Learner.replay(try log.events().events.map(\.event), words: content.words, seed: log.seed)
            current = nil
            past = []
        }
        return (n, start())
    }

    /// Forgets everything and starts as on the first day.
    public func reset() throws -> ShownCard {
        try log.erase()
        learner = Learner.replay([], words: content.words, seed: log.seed)
        (current, past, sinceSnapshot) = (nil, [], 0)
        return start()
    }

    // MARK: For the sheet

    public func overview() -> Overview {
        let (now, tz) = clock()
        return Overview(summary: learner.summary(now: now, tz: tz), total: content.words.count, learned: learner.learned, answers: learner.turns, days: learner.rest.days)
    }

    /// Today's and all answers; the day starts at four in the morning, as it does for the reviews.
    public func stats() throws -> (today: EventLog.Stats, all: EventLog.Stats) {
        let (now, tz) = clock(), day = 86_400_000.0, shift = tz * 60_000 - 4 * 3_600_000
        return (try log.stats(since: ((now + shift) / day).rounded(.down) * day - shift), try log.stats())
    }

    /// What the person has gained: words learned (`EventLog.learned`) and kanji they can read.
    public struct Progress: Equatable, Sendable {
        /// The last seven days, today last.
        public var week = [Int](repeating: 0, count: 7), total = 0
        /// About how many of the 常用漢字 they can read in words.
        public var kanji = 0.0
        public var today: Int { week[6] }

        /// The next round number of learned words.
        public var goal: Int {
            var unit = 10
            while total >= 5 * unit { unit *= 10 }
            return total < unit ? unit : total * 2 < 5 * unit ? unit * 5 / 2 : unit * 5
        }
    }

    /// The day starts at four in the morning, as in `stats`.
    private var dayShift: Double { clock().tz * 60_000 - 4 * 3_600_000 }
    private var today: Int { Int(((clock().now + dayShift) / 86_400_000).rounded(.down)) }

    public func progress() throws -> Progress {
        let days = try log.learned(shift: dayShift), now = today
        return Progress(week: (0..<7).map { days[now - 6 + $0] ?? 0 }, total: days.values.reduce(0, +), kanji: kanji().reduce(0) { $0 + ($1.grade <= 7 ? $1.chance : 0) })
    }

    /// Cards on every day, and the reviews to come.
    public struct Diary: Equatable, Sendable {
        /// Days are numbered from 1970 and start at four in the morning.
        public var today = 0, days: [Int: EventLog.Day] = [:]
        /// Words to review today and not answered yet today (with those left from before), then tomorrow and so on. `again`: words
        /// already answered today that come back today.
        public var due = [Int](repeating: 0, count: 14), again = 0
        public init() {}
        /// Seconds one due word takes on its day, repeats after a miss included: this person's last 14 days, and as long as those hold
        /// few reviews mostly the 10 seconds first measured (73 reviews, 2026-12-26).
        public var pace: Double { let d = last(14); return (20 * 10 + d.reviewing) / Double(20 + d.kept + d.forgotten) }
        /// The same for a new word on the day it is first shown. Its reviews on later days are not in it.
        public var newPace: Double { let d = last(14); return (20 * 10 + d.meeting) / Double(20 + d.met) }
        /// About how long the reviews left today will take.
        public var secondsLeft: Double { Double(due[0]) * pace }
        public var now: EventLog.Day { days[today] ?? .init() }
        /// The last `n` days added up, today included.
        public func last(_ n: Int) -> EventLog.Day { days.filter { $0.key > today - n && $0.key <= today }.values.reduce(.init(), +) }
    }

    public func diary() throws -> Diary {
        var d = Diary()
        let (now, tz) = clock(), next = learner.feed.coming(now: now, tz: tz, hidden: learner.rest.hidden)
        (d.today, d.days, d.again) = (today, try log.days(shift: dayShift), next.again)
        for day in next.days where d.due.indices.contains(day - d.today) { d.due[day - d.today] += 1 }
        return d
    }

    /// About how many reviews tomorrow and each of the six days after will bring (`Feed.forecast`).
    public func forecast() -> [Double] {
        let (now, tz) = clock()
        return learner.feed.forecast(7, now: now, tz: tz, hidden: learner.rest.hidden)
    }

    /// Days between the last review and the next, for every word in review, the shortest first.
    public func intervals() -> [Int] { learner.feed.intervals(tz: clock().tz, hidden: learner.rest.hidden).sorted() }

    /// Which day it is, the cards answered on it, of the first reviews of the day those done and those left, and the seconds those left will take.
    public func done() throws -> (day: Int, cards: Int, reviewed: Int, left: Int, seconds: Double) {
        let d = try diary()
        return (d.today, d.now.cards, d.now.kept + d.now.forgotten, d.due[0], d.secondsLeft)
    }

    /// Right after an answer: how many words were learned today, if this answer made `word` one of them; otherwise nil.
    public func justLearned(_ word: String) throws -> Int? {
        let shift = dayShift, start = Double(today) * 86_400_000 - shift
        guard try log.learned(shift: shift, word: word)[today] == 1, try log.history(of: word, since: start).right == 1 else { return nil }
        return try log.learned(shift: shift)[today]
    }

    /// The words in review by how long they last: until the next review less than a day, less than three weeks, or longer (Anki's "mature").
    public struct Maturity: Equatable, Sendable {
        public var fresh = 0, young = 0, mature = 0
        public var total: Int { fresh + young + mature }
    }

    public func maturity() -> Maturity {
        var m = Maturity()
        for c in learner.feed.cards.values {
            let days = (c.due - (c.last ?? c.due)) / 86_400_000
            if days < 1 { m.fresh += 1 } else if days < 21 { m.young += 1 } else { m.mature += 1 }
        }
        return m
    }

    public struct Kanji: Sendable, Equatable, Identifiable {
        public var id: String
        /// How often the person can read the word when they meet this kanji: the mean over its words, common words counting more.
        public var chance: Double
        /// School year: 1 to 6, 7 for those of the later school years, 8 for kanji not taught at school.
        public var grade: Int
        /// Its three most common words.
        public var words: [String]
    }

    /// Every kanji of the word list in school order: the official list of each year, then those not taught at school, the most common first.
    public func kanji() -> [Kanji] {
        let (now, tz) = clock(), p = learner.feed.chances(now: now, tz: tz), share = content.words.p, grades = content.grades()
        var uses: [Unicode.Scalar: [Int]] = [:]
        for (i, w) in content.words.w.enumerated() {
            for c in Set(w.unicodeScalars) where c.properties.isUnifiedIdeograph { uses[c, default: []].append(i) }
        }
        var rows: [(place: Int, total: Double, kanji: Kanji)] = []
        for (c, list) in uses {
            var total = 0.0, read = 0.0
            for i in list { total += share[i]; read += share[i] * p[i] }
            let common = list.sorted { share[$0] != share[$1] ? share[$0] > share[$1] : $0 < $1 }.prefix(3)
            let school = grades[String(c)] ?? (8, 0)
            rows.append((school.place, total, Kanji(id: String(c), chance: read / total, grade: school.year, words: common.map { content.words.w[$0] })))
        }
        rows.sort { $0.kanji.grade != $1.kanji.grade ? $0.kanji.grade < $1.kanji.grade : $0.place != $1.place ? $0.place < $1.place : $0.total != $1.total ? $0.total > $1.total : $0.kanji.id < $1.kanji.id }
        return rows.map(\.kanji)
    }

    /// A hundred words that are next to each other in how common they are.
    public struct WordBlock: Sendable, Equatable, Identifiable {
        /// Place of its first word in the order of frequency, from 0.
        public var id: Int
        public var words: [MapWord]
        /// About how many of them the person can read.
        public var known: Double { words.reduce(0) { $0 + $1.chance } }
    }
    public struct MapWord: Sendable, Equatable, Identifiable {
        public var id: Int, spelling: String, chance: Double, standing: Standing
    }

    /// The whole list, the most common words first, in blocks of `size`.
    public func wordMap(size: Int = 100) -> [WordBlock] {
        let (now, tz) = clock(), p = learner.feed.chances(now: now, tz: tz), words = content.words
        let order = words.w.indices.sorted { words.p[$0] != words.p[$1] ? words.p[$0] > words.p[$1] : $0 < $1 }
        return stride(from: 0, to: order.count, by: size).map { a in
            WordBlock(id: a, words: order[a..<min(a + size, order.count)].map {
                MapWord(id: $0, spelling: words.w[$0], chance: p[$0], standing: learner.feed.standing(of: $0))
            })
        }
    }

    public func entry(_ word: Int) -> Entry {
        let words = content.words, d = content.detail(of: word), kanji = content.kanji(in: words.w[word])
        var relatives: [String: [Furi]] = [:]
        for k in kanji {
            var found: [Furi] = []
            for i in words.w.indices where i != word && words.w[i].contains(k.character) {
                found.append(Furi(words.w[i], words.r[i]))
                if found.count == 5 { break }
            }
            relatives[k.character] = found
        }
        return Entry(furi: d.furi, reading: words.r[word], otherReadings: d.otherReadings, pos: d.pos, definitions: content.definitions(of: word), kanji: kanji, relatives: relatives)
    }

    /// The word list: by spelling or reading, or everything already met.
    public func search(_ text: String, savedOnly: Bool = false, limit: Int = 200) -> [WordRow] {
        let query = text.trimmingCharacters(in: .whitespacesAndNewlines), words = content.words
        let kana = query.applyingTransform(.hiraganaToKatakana, reverse: true) ?? query
        var starts: [Int] = [], contains: [Int] = []
        let pool: any Sequence<Int> = savedOnly ? learner.rest.saved.reversed() : words.w.indices
        for i in pool {
            if query.isEmpty {
                starts.append(i)
            } else {
                let r = words.r[i].applyingTransform(.hiraganaToKatakana, reverse: true) ?? words.r[i]
                if words.w[i].hasPrefix(query) || r.hasPrefix(kana) { starts.append(i) } else if words.w[i].contains(query) { contains.append(i) }
            }
            if starts.count >= limit { break }
        }
        return (starts + contains).prefix(limit).map { row($0) }
    }

    public func wordRow(_ i: Int) -> WordRow { row(i) }

    private func row(_ i: Int) -> WordRow {
        let words = content.words
        return WordRow(id: i, spelling: words.w[i], reading: words.r[i], standing: learner.feed.standing(of: i),
                       isHidden: learner.rest.hidden.contains(i), isSaved: learner.rest.saved.contains(i))
    }

    /// もう出さない for a word whose card has just been answered.
    public func hide(word: Int) throws {
        var x = Event.Payload()
        x.card = "word-" + UUID().uuidString
        let e = Event(ts: clock().now, type: .hide, word: content.words.id[word], payload: x)
        try log.append(e)
        learner.apply(e)
    }

    /// Lets a hidden word come back.
    public func unhide(_ word: Int) throws {
        let e = Event(ts: clock().now, type: .unhide, word: content.words.id[word], payload: .init())
        try log.append(e)
        learner.apply(e)
    }
}
