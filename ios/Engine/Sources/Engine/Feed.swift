import Foundation

// The feed: a port of engine/feeds/main.js (what to show) on engine/feeds/simple.js (book-keeping), without what only other
// rules use. The opening: 10 level cards, then every second card is one until there were 25; words missed
// on them wait while they look too hard and are set aside if they still do at the end. Between and after: reviews that are due, the most frequent words first; then the one later check of words
// passed at first sight without being surely known; then new words by what they are worth per second. Every 20th first-time
// card is a level card. The arithmetic and its order are the same as there: change the two together.
public struct MainFeed: FeedModel {
    public static let version = "main-7/" + CurrentEstimator.version

    /// The `defaults` of feeds/main.js.
    struct Options: Sendable {
        var today = 0.75, retention = 0.85, top = 0.9, teachFrom = 0.2, checkBelow = 0.7, checkDays = 25.0, start = 10, measure = 25, levelEvery = 20, judgeBelow = 0.3
    }
    static let options = Options()
    static let slip = 0.02, guess = [0.02, 0.05, 0.15], mature = 21.0, parkedDays = 30.0

    enum Status: Int, Codable { case known = 1, parked, taught }
    /// The order new words were last chosen in: by value, or, when there is nothing else, by text coverage.
    enum Order: String, Codable { case value, coverage }
    struct Seen: Equatable, Codable {
        var status: Status, belief: Double, parkedAt = 0.0
        /// When the word passed at first sight is checked once more.
        var checkAt: Double?
        /// When the feed shows it again: not always when the card says.
        var due: Double?
        /// The card of an opening word set aside as too hard. Needed only when a log is replayed with another word list, where the word may be judged differently.
        var aside: Card?
    }
    struct First: Equatable, Codable { var word: Int, known: Bool, cls: Int }
    struct Pending: Equatable, Codable { var word: Int, purpose: Purpose, p: Double, day: Int }

    /// Everything that changes.
    struct Book: Equatable, Codable {
        var seen: [Int: Seen] = [:]
        var cards: [Int: Card] = [:]
        /// Words with a card, in the order they were taught.
        var taught: [Int] = []
        /// Words waiting for their check.
        var checks: [Int] = []
        /// Every first-time card: what the estimator has heard.
        var first: [First] = []
        var n = 0, last = -1
        var pending: Pending?
        var sinceLevel = 0
        /// Level cards so far, and whether the last card was one.
        var levels = 0, lastLevel = false
        /// Words missed on level cards of the opening and not reviewed since.
        var opening: [Int] = []
        /// The last 5 words shown.
        var recent: [Int] = []
        /// New words chosen earlier; chosen again after `patience` first-time answers.
        var queue: [Int] = [], queueAge = 0, queueOrder: Order?
    }

    public struct Saved: Codable, Sendable { var book: Book, test: CurrentEstimator.Saved }

    private final class Facts: Sendable {
        let share: [Double], byCoverage: [Int]
        init(_ words: WordTable) {
            var sum = 0.0
            for v in words.p { sum += v }
            let share = words.p.map { $0 / sum }
            self.share = share
            byCoverage = share.indices.sorted { share[$0] != share[$1] ? share[$0] > share[$1] : $0 < $1 }
        }
    }

    private let words: WordTable, facts: Facts
    private var scheduler: Scheduler
    private var test: CurrentEstimator
    var book = Book()

    public init(words: WordTable, seed: Int) {
        self.init(words: words, test: CurrentEstimator(words: words), seed: seed)
    }

    public init(saved: Saved, words: WordTable, seed: Int) {
        self.init(words: words, test: CurrentEstimator(saved: saved.test, words: words), seed: seed)
        book = saved.book
    }

    private init(words: WordTable, test: CurrentEstimator, seed: Int) {
        var options = Scheduler.Options(tzOffsetMinutes: 540)
        (options.retention, options.today) = (Self.options.retention, Self.options.today)
        options.seed = .number(Double(seed))
        (self.words, self.test, facts, scheduler) = (words, test, Facts(words), Scheduler(options))
    }

    public var saved: Saved { Saved(book: book, test: test.saved) }
    public var cards: [Int: Card] { book.cards }
    public static func == (a: Self, b: Self) -> Bool { a.book == b.book && a.test == b.test }

    private func srs(_ tz: Double) -> Scheduler {
        var s = scheduler
        s.options.tzOffsetMinutes = tz
        return s
    }

    // MARK: What to show

    public mutating func next(now: Double, tz: Double, hidden: Set<Int>, measuring: Bool = false, plan: Plan? = nil, rng: inout Rng) -> Proposal {
        let srs = srs(tz), day = srs.dayOf(now)
        if let p = book.pending, p.day == day, !hidden.contains(p.word) { return Proposal(word: p.word, purpose: p.purpose, p: p.p) }
        var candidates: [Proposal.Candidate]?
        var (word, purpose) = measuring ? (level(hidden, &rng), .level) : rule(srs, now, hidden, plan, &rng, &candidates) // measuring: the person asked for it
        var forced: String?
        if word < 0 || word == book.last { (word, purpose, forced) = (fresh(.coverage, now, hidden, &candidates), .teach, "no-other") }
        if word < 0 || word == book.last { (word, purpose, forced) = (ahead(hidden), .review, "early-review") }
        if word < 0 || word == book.last {
            let last = book.last, n = words.count
            word = (1...max(1, n)).lazy.map { (last + $0) % n }.first { !hidden.contains($0) } ?? 0
            (purpose, forced) = (.random, "all-known")
        }
        let p = min(1, max(0, chance(word, now, srs)))
        book.pending = Pending(word: word, purpose: purpose, p: p, day: day)
        return Proposal(word: word, purpose: purpose, p: p, candidates: candidates, rule: forced)
    }

    private mutating func rule(_ srs: Scheduler, _ now: Double, _ hidden: Set<Int>, _ plan: Plan?, _ rng: inout Rng, _ candidates: inout [Proposal.Candidate]?) -> (Int, Purpose) {
        let o = Self.options
        if book.n < o.start || (book.levels < o.measure && !book.lastLevel) { return (level(hidden, &rng), .level) }
        let review = due(now, hidden)
        if review >= 0 { return (review, .review) }
        let again = check(srs, now, hidden)
        if again >= 0 { return (again, .review) }
        if let plan {
            let word = front(plan, hidden: hidden) // in the order of the book, whatever kanji they share (the user, 2026-12-25)
            if word >= 0 { return (word, .teach) }
        }
        if book.sinceLevel >= o.levelEvery - 1 { return (level(hidden, &rng), .level) }
        return (fresh(.value, now, hidden, &candidates), .teach)
    }

    /// The first word of the novel still to be shown, or -1.
    func front(_ plan: Plan, hidden: Set<Int>) -> Int {
        for at in stride(from: 0, to: plan.words.count, by: 64) {
            let part = plan.words[at..<min(at + 64, plan.words.count)].filter { $0 != book.last && !hidden.contains($0) && (book.seen[$0] == nil || book.seen[$0]?.status == .parked) }
            if let i = zip(part, test.predict(part)).first(where: { plan.always.contains($0.0) || $0.1 < Plan.sure }) { return i.0 }
        }
        return -1
    }

    /// How many of these words are still to be shown.
    func waiting(_ list: [Int], _ plan: Plan, hidden: Set<Int>) -> Int {
        let open = list.filter { !hidden.contains($0) && (book.seen[$0] == nil || book.seen[$0]?.status == .parked) }
        return zip(open, test.predict(open)).count { plan.always.contains($0.0) || $0.1 < Plan.sure }
    }

    /// What next() did to the queue of new words when it chose this card, without choosing again.
    public mutating func resume(_ proposal: Proposal, now: Double, tz: Double, hidden: Set<Int>) {
        let order: Order? = proposal.rule != nil ? .coverage : proposal.purpose == .teach ? .value : nil
        if let order {
            trimQueue(order, now, hidden)
            if let c = proposal.candidates {
                (book.queue, book.queueAge) = (c.map(\.word), 0)
            } else {
                spreadLookAlikes(now, hidden)
            }
        }
        book.pending = Pending(word: proposal.word, purpose: proposal.purpose, p: proposal.p, day: srs(tz).dayOf(now))
    }

    /// The word whose answer says most about the level. Never one without a sentence: the question would be unclear.
    private func level(_ hidden: Set<Int>, _ rng: inout Rng) -> Int {
        guard book.first.count < words.count else { return -1 }
        for _ in 0..<50 {
            let i = test.next(rng: &rng)
            if words.asks[i] && !hidden.contains(i) { return i }
        }
        return -1
    }

    /// A word due for review: learning steps first, then the most frequent in text.
    private func due(_ now: Double, _ hidden: Set<Int>) -> Int {
        var best = -1, score = Double.infinity
        let held = book.opening.filter { (book.seen[$0]?.due ?? .infinity) <= now }
        let waits = held.isEmpty ? [] : Set(zip(held, test.prior(held)).filter { $0.1 < Self.options.judgeBelow }.map(\.0)) // looks too hard: not before the level is known
        for i in book.taught where !waits.contains(i) {
            guard let due = book.seen[i]?.due, due <= now, i != book.last, !hidden.contains(i), let c = book.cards[i] else { continue }
            let s = c.dueDay == nil ? due - 1e15 : -facts.share[i]
            if s < score { (score, best) = (s, i) }
        }
        return best
    }

    /// A word passed at first sight whose one later check is due, the least certain first.
    private func check(_ srs: Scheduler, _ now: Double, _ hidden: Set<Int>) -> Int {
        var best = -1, belief = 0.0
        let end = srs.dayStart(srs.dayOf(now) + 1) // like the reviews: from the start of its day
        for i in book.checks {
            guard let s = book.seen[i], let at = s.checkAt, at < end, i != book.last, !hidden.contains(i) else { continue }
            if best < 0 || s.belief < belief { (best, belief) = (i, s.belief) }
        }
        return best
    }

    /// The words with a review to come and the day it is on: those of today or before that were not answered today yet, the first
    /// review of the day. `again`: words answered today that come back before the day is over.
    func coming(now: Double, tz: Double, hidden: Set<Int>) -> (days: [Int], again: Int) {
        let srs = srs(tz), today = srs.dayOf(now)
        var days: [Int] = [], again = 0
        for (i, c) in book.cards where !hidden.contains(i) && book.seen[i]?.status == .taught {
            let day = max(today, c.dueDay ?? srs.dayOf(c.due))
            if day == today, let last = c.lastDay, last >= today { again += 1 } else { days.append(day) }
        }
        for i in book.checks where !hidden.contains(i) {
            if let at = book.seen[i]?.checkAt { days.append(max(today, srs.dayOf(at))) }
        }
        return (days, again)
    }

    /// Days from the last review of every word in review to its next; 0 for the same day.
    func intervals(tz: Double, hidden: Set<Int>) -> [Int] {
        let srs = srs(tz)
        return book.cards.compactMap { i, c in
            guard !hidden.contains(i), book.seen[i]?.status == .taught, let last = c.lastDay ?? c.last.map(srs.dayOf) else { return nil }
            return max(0, (c.dueDay ?? srs.dayOf(c.due)) - last)
        }
    }

    /// About how many words will have their first review of the day tomorrow and on the days after, if every day's reviews are done:
    /// the due dates known today are not enough, for the words of today come back too. Plays the days through a few times with the
    /// chances and the schedule of FSRS. New words still to come are not in it.
    func forecast(_ days: Int, now: Double, tz: Double, hidden: Set<Int>) -> [Double] {
        let srs = srs(tz), today = srs.dayOf(now), end = today + days
        func first(_ c: Card) -> Int { max(today, c.dueDay ?? srs.dayOf(c.due)) }
        let cards = book.cards.filter { !hidden.contains($0.key) && book.seen[$0.key]?.status == .taught && first($0.value) <= end }.sorted { $0.key < $1.key }
        let checks = book.checks.compactMap { i in hidden.contains(i) ? nil : book.seen[i].flatMap { s in s.checkAt.map { (word: i, day: max(today, srs.dayOf($0)), belief: s.belief) } } }.filter { $0.day <= end }
        var out = [Double](repeating: 0, count: days), rng = Rng(seed: ["forecast", .number(Double(today))])
        let runs = max(1, min(10, 3000 / max(1, cards.count + checks.count)))
        func moment(_ day: Int) -> Double { day == today ? now : srs.dayStart(day) + FSRS.dayMs / 2 }
        /// One word from the day of its next answer on.
        func play(_ start: Card, _ day: Int) {
            var c = start, day = day, at = max(moment(day), start.dueDay == nil ? start.due : 0)
            while true {
                c = srs.review(c, rng.next() < (srs.recall(c, now: at) ?? 0) ? .good : .again, now: at, day: day)
                if let next = c.dueDay {
                    guard next <= end else { return }
                    out[next - today - 1] += 1
                    (day, at) = (next, moment(next))
                } else { at = c.due } // a repeat on the same day
            }
        }
        for _ in 0..<runs {
            for (_, c) in cards {
                let day = first(c)
                if day > today { out[day - today - 1] += 1 }
                play(c, day)
            }
            for k in checks {
                if k.day > today { out[k.day - today - 1] += 1 }
                if rng.next() >= k.belief { play(srs.review(Card(id: words.id[k.word], now: moment(k.day)), .again, now: moment(k.day), day: k.day), k.day) }
            }
        }
        return out.map { $0 / Double(runs) }
    }

    /// The word whose review comes soonest, for when there is nothing else.
    private func ahead(_ hidden: Set<Int>) -> Int {
        var best = -1, soonest = Double.infinity
        for i in book.taught where i != book.last && !hidden.contains(i) {
            let due = book.seen[i]?.due ?? .infinity
            if best < 0 || due < soonest { (best, soonest) = (i, due) }
        }
        return best
    }

    private func isOpen(_ i: Int, _ now: Double, _ hidden: Set<Int>) -> Bool {
        guard i != book.last, !hidden.contains(i) else { return false }
        guard let s = book.seen[i] else { return true }
        return s.status == .parked && now - s.parkedAt > Self.parkedDays * FSRS.dayMs
    }

    /// New words are chosen again after 10 first-time answers, later more rarely: one answer in a thousand changes little.
    private var patience: Int { max(10, book.first.count / 20) }

    private mutating func trimQueue(_ order: Order, _ now: Double, _ hidden: Set<Int>) {
        if book.queueAge >= patience || book.queueOrder != order { book.queue = [] }
        book.queueOrder = order
        while let i = book.queue.first, !isOpen(i, now, hidden) { book.queue.removeFirst() }
    }

    private func kanji(_ i: Int) -> [UInt16] { words.w[i].utf16.filter { $0 >= 0x3400 && $0 <= 0x9FFF } }

    /// No look-alikes close together.
    private mutating func spreadLookAlikes(_ now: Double, _ hidden: Set<Int>) {
        guard book.queue.count > 1 else { return }
        let near = Set(book.recent.flatMap(kanji))
        guard let k = book.queue.firstIndex(where: { isOpen($0, now, hidden) && !kanji($0).contains(where: near.contains) }), k > 0 else { return }
        book.queue.insert(book.queue.remove(at: k), at: 0)
    }

    /// The next word never taught.
    private mutating func fresh(_ order: Order, _ now: Double, _ hidden: Set<Int>, _ candidates: inout [Proposal.Candidate]?) -> Int {
        trimQueue(order, now, hidden)
        spreadLookAlikes(now, hidden)
        if book.queue.isEmpty {
            let chosen = pickNew(order, now, hidden)
            candidates = chosen
            (book.queue, book.queueAge) = (chosen.map(\.word), 0)
        }
        return book.queue.first ?? -1
    }

    /// Keeps the `size` lowest scores in `best`, a sorted list.
    private static func keep(_ best: inout [(score: Double, word: Int, p: Double)], _ size: Int, _ score: Double, _ word: Int, _ p: Double) {
        if best.count == size, score >= best[size - 1].score { return }
        var at = best.count
        while at > 0, best[at - 1].score > score { at -= 1 }
        best.insert((score, word, p), at: at)
        if best.count > size { best.removeLast() }
    }

    /// 'value': text share times the chance that it is new, per second it will cost; P up to `top`.
    /// 'coverage': the most frequent in text among P 0.2 to 0.6. The score of a candidate is its P.
    private func pickNew(_ order: Order, _ now: Double, _ hidden: Set<Int>) -> [Proposal.Candidate] {
        let few = patience, many = 2 * few
        var out: [Proposal.Candidate] = []
        var near: [(score: Double, word: Int, p: Double)] = [] // closest to the wanted range, when too few are inside it
        func visit(_ list: [Int], _ p: [Double], _ lo: Double, _ hi: Double) {
            var k = 0
            while k < list.count && out.count < many {
                if p[k] >= lo && p[k] <= hi {
                    out.append(.init(word: list[k], score: p[k]))
                } else {
                    Self.keep(&near, few, p[k] < lo ? lo - p[k] : p[k] - hi, list[k], p[k])
                }
                k += 1
            }
        }
        switch order {
        case .value:
            let list = facts.byCoverage.filter { isOpen($0, now, hidden) }, p = test.predict(list)
            var best: [(score: Double, word: Int, p: Double)] = []
            for k in list.indices where p[k] <= Self.options.top { // seconds measured on real learners
                Self.keep(&best, many, -facts.share[list[k]] * (1 - p[k]) / (10 + 100 * (1 - p[k])), list[k], p[k])
            }
            out = best.map { .init(word: $0.word, score: $0.p) }
            if best.isEmpty { visit(list, p, 0, 0.9) }
        case .coverage:
            var block: [Int] = [], k = 0
            while k < words.count && out.count < many {
                let i = facts.byCoverage[k]
                if isOpen(i, now, hidden) { block.append(i) }
                if block.count == 512 || k == words.count - 1 {
                    visit(block, test.predict(block), 0.2, 0.6)
                    block.removeAll(keepingCapacity: true)
                }
                k += 1
            }
        }
        for x in near {
            if out.count >= few { break }
            out.append(.init(word: x.word, score: x.p))
        }
        return out
    }

    // MARK: Answers

    /// P(remembered now) of a taught word.
    private func recall(_ i: Int, _ s: Seen, _ now: Double, _ srs: Scheduler) -> Double {
        book.cards[i].flatMap { srs.recall($0, now: now) } ?? s.belief
    }

    private func chance(_ i: Int, _ now: Double, _ srs: Scheduler) -> Double {
        guard let s = book.seen[i] else { return test.predict([i])[0] }
        return s.status == .taught ? recall(i, s, now, srs) : s.belief
    }

    /// P(can read it now) of every word of the list.
    func chances(now: Double, tz: Double) -> [Double] {
        var p = test.predictAll()
        let srs = srs(tz)
        for i in book.seen.keys { p[i] = chance(i, now, srs) }
        return p
    }

    public mutating func answer(_ a: Answer) {
        let i = a.word, srs = srs(a.tz), o = Self.options
        let purpose = book.pending?.word == i ? book.pending!.purpose : .random
        if purpose == .review, book.seen[i]?.status == .parked, let card = book.seen[i]?.aside { // reviewed all the same, so it was not set aside then
            book.cards[i] = card
            book.taught.append(i)
            book.seen[i]?.status = .taught
            book.seen[i]?.due = card.due
            book.seen[i]?.aside = nil
        }
        let was = book.seen[i]
        let p = chance(i, a.now, srs)

        func learn(_ s: inout Seen) {
            let card = srs.review(book.cards[i] ?? Card(id: words.id[i], now: a.now), a.known ? .good : .again, now: a.now)
            book.cards[i] = card
            s.due = card.due
        }

        var s = was ?? Seen(status: .known, belief: 0)
        s.aside = nil
        let opens = purpose == .level && book.levels < o.measure
        if was?.status == .taught {
            learn(&s)
            book.opening.removeAll { $0 == i }
        } else {
            if was == nil {
                book.queueAge += 1
                book.first.append(First(word: i, known: a.known, cls: a.sentenceClass))
                // No day: a drifting level made the live count worse.
                test.answer(i, known: a.known, info: AnswerInfo(sentenceClass: a.sentenceClass, purpose: purpose == .teach ? .teach : .level))
            }
            let guess = Self.guess.indices.contains(a.sentenceClass) ? Self.guess[a.sentenceClass] : 0.05, slip = Self.slip
            s.belief = a.known ? (p * (1 - slip)) / (p * (1 - slip) + (1 - p) * guess) : (p * slip) / (p * slip + (1 - p) * (1 - guess))
            if a.known {
                s.status = .known
                s.checkAt = was?.status != .known && p < o.checkBelow ? a.now + FSRS.dayMs * o.checkDays * (0.4 + 0.6 * p) : nil
                if s.checkAt != nil { book.checks.append(i) }
            } else if was != nil || opens || purpose == .teach || p >= o.teachFrom {
                s.status = .taught
                book.taught.append(i)
                if opens { book.opening.append(i) }
                learn(&s)
            } else {
                (s.status, s.parkedAt) = (.parked, a.now)
            }
        }
        book.seen[i] = s
        if !book.checks.isEmpty && (was?.status == .known || s.status != .known) { book.checks.removeAll { $0 == i } }
        book.recent.append(i)
        if book.recent.count > 5 { book.recent.removeFirst() }
        book.n += 1
        book.sinceLevel = purpose == .level ? 0 : was == nil || was?.status == .parked ? book.sinceLevel + 1 : book.sinceLevel
        book.last = i
        if book.pending?.word == i { book.pending = nil }
        count(purpose, a.now)
    }

    /// When the word would come back after each answer, worked out before the answer is given. Follows answer(), and changes nothing.
    public func wait(_ i: Int, known: Bool, purpose: Purpose, now: Double, tz: Double) -> Wait {
        let srs = srs(tz), o = Self.options, was = book.seen[i], p = chance(i, now, srs)
        let taught = was?.status == .taught || (purpose == .review && was?.status == .parked && was?.aside != nil)
        if taught || (!known && (was != nil || purpose == .teach || (purpose == .level && book.levels < o.measure) || p >= o.teachFrom)) {
            let card = srs.review(book.cards[i] ?? was?.aside ?? Card(id: words.id[i], now: now), known ? .good : .again, now: now)
            return card.dueDay.map { .days(max(1, $0 - srs.dayOf(now))) } ?? .minutes(max(1, Int(((card.due - now) / 60_000).rounded())))
        }
        guard known else { return .days(Int(Self.parkedDays)) }
        guard was?.status != .known, p < o.checkBelow else { return .never }
        return .days(max(1, Int((o.checkDays * (0.4 + 0.6 * p)).rounded())))
    }

    private mutating func count(_ purpose: Purpose, _ now: Double) {
        book.lastLevel = purpose == .level
        guard book.lastLevel else { return }
        book.levels += 1
        if book.levels == Self.options.measure { judgeOpening(now) }
    }

    /// An answer about a word that is no longer in the list: it still counts as a card.
    public mutating func skip(_ purpose: Purpose, now: Double) {
        book.n += 1
        count(purpose, now)
    }

    /// The opening is over, the level is known: words missed in it and not reviewed since leave the reviews if they are too hard.
    private mutating func judgeOpening(_ now: Double) {
        for (i, p) in zip(book.opening, test.prior(book.opening)) where p < Self.options.judgeBelow {
            guard var s = book.seen[i] else { continue }
            (s.aside, s.due, s.status, s.parkedAt) = (book.cards[i], nil, .parked, now)
            book.seen[i] = s
            book.cards[i] = nil
        }
        book.taught.removeAll { book.seen[$0]?.status != .taught }
        book.opening = []
    }

    // MARK: What it knows

    public func summary(now: Double, tz: Double) -> FeedSummary {
        let e = test.estimate(), srs = srs(tz), n = Double(words.count)
        let was = test.predict(book.first.map(\.word))
        var known = e.known, cover = e.coverage, spread = 0.0, learning = 0, waiting = 0
        for (f, before) in zip(book.first, was) {
            guard let s = book.seen[f.word] else { continue }
            var q = s.belief
            if s.status == .taught, let c = book.cards[f.word], let m = c.memory {
                q = recall(f.word, s, now, srs)
                if c.dueDay == nil || FSRS.recall(days: Self.mature, m) < 0.9 { learning += 1 }
                if let due = s.due, due <= now { waiting += 1 }
            }
            known += q - before; cover += facts.share[f.word] * (q - before); spread += q * (1 - q)
        }
        let left = Double(words.count - book.first.count) / n, common = Double(max(1, words.band.count { $0 <= 6 })) // without the obscure ones
        func side(_ d: Double) -> Double { ((d * left) * (d * left) + 2.7 * spread).squareRoot() }
        known = min(n, max(0, known))
        let lo = max(0, known - side(e.known - e.lo)), hi = min(n, known + side(e.hi - e.known))
        return FeedSummary(
            known: known, lo: lo, hi: hi, coverage: min(1, max(0, cover)), shown: book.n >= 20 && hi - lo <= max(0.15 * common, 300),
            learning: learning, due: waiting, level: min(9.9, 9.9 * known / common), band: min(6, 1 + Int(6 * known / common)), ceiling: known > 0.95 * common)
    }

    public func standing(of word: Int) -> Standing {
        switch book.seen[word]?.status {
        case nil: .unseen
        case .known: .known
        case .parked: .missed
        case .taught: book.cards[word]?.state == .review ? .learned : .learning
        }
    }

    public func pKnow(_ indices: [Int], now: Double, tz: Double) -> [Double] {
        let srs = srs(tz)
        return zip(indices, test.predict(indices)).map { i, p in book.seen[i] == nil ? p : chance(i, now, srs) }
    }
}
