import Foundation

// The seams of the engine (DESIGN.md, "How the parts fit together"). The winner of a contest replaces one file:
// Estimator.swift or Feed.swift. Everything else knows only the protocols here and the two names below.
public typealias CurrentEstimator = MainEstimator
public typealias CurrentFeed = MainFeed

/// The word list as plain arrays, sorted by usefulness. An index into it stands for a word everywhere in the engine.
public final class WordTable: Sendable {
    /// Ratings behind `b`; NaN when a word has none.
    public struct Ratings: Sendable, Equatable { public var t: Float, g: Float, kg: Float, kf: Float, z: Float }

    public let id: [String], w: [String], r: [String]
    public let zipf: [Double], p: [Double], b: [Double], bs: [Double]
    public let band: [Int], origin: [String], comps: [[String]], adult: [Bool], ratings: [Ratings]
    /// Whether the word has a sentence, and so may be a question about the level.
    public let asks: [Bool]
    public let index: [String: Int]
    /// Word indices from easy to hard.
    private let byDifficulty: [Int]

    public var count: Int { id.count }

    public init(id: [String], w: [String], r: [String], zipf: [Double], p: [Double], b: [Double], bs: [Double], band: [Int], origin: [String],
                comps: [[String]], adult: [Bool], ratings: [Ratings], asks: [Bool]? = nil) {
        self.asks = asks ?? [Bool](repeating: true, count: id.count)
        (self.id, self.w, self.r, self.zipf, self.p, self.b, self.bs) = (id, w, r, zipf, p, b, bs)
        (self.band, self.origin, self.comps, self.adult, self.ratings) = (band, origin, comps, adult, ratings)
        index = Dictionary(zip(id, id.indices), uniquingKeysWith: { a, _ in a })
        byDifficulty = b.indices.sorted { b[$0] < b[$1] }
    }

    /// Place in the order of how often words stand in text, from 1; the same order as on the word map.
    public func place(of word: Int) -> Int {
        let mine = p[word]
        var n = 1
        p.withUnsafeBufferPointer { p in for i in p.indices where p[i] > mine || (p[i] == mine && i < word) { n += 1 } }
        return n
    }

    /// The word of the list whose difficulty is closest: stands in for a word outside the list.
    public func nearest(difficulty: Double) -> Int? {
        guard !byDifficulty.isEmpty else { return nil }
        var lo = 0, hi = byDifficulty.count
        while lo < hi {
            let mid = (lo + hi) / 2
            if b[byDifficulty[mid]] < difficulty { lo = mid + 1 } else { hi = mid }
        }
        if lo == byDifficulty.count { return byDifficulty[lo - 1] }
        return lo > 0 && difficulty - b[byDifficulty[lo - 1]] < b[byDifficulty[lo]] - difficulty ? byDifficulty[lo - 1] : byDifficulty[lo]
    }
}

public struct Estimate: Equatable, Sendable, Codable {
    public var known: Double, lo: Double, hi: Double
    public var coverage: Double, covLo: Double, covHi: Double
    /// 0.0 to 9.9, and one of six bands.
    public var level: Double, band: Int
}

public enum Purpose: String, Codable, Sendable { case level, teach, review, random }

public struct AnswerInfo: Sendable, Equatable {
    /// 0 gives little away, 1 ordinary, 2 revealing.
    public var sentenceClass: Int?
    public var purpose: Purpose?
    /// Day number of the answer, for the drift of the level. nil: the day of the last one.
    public var day: Double?
    public init(sentenceClass: Int? = nil, purpose: Purpose? = nil, day: Double? = nil) { (self.sentenceClass, self.purpose, self.day) = (sentenceClass, purpose, day) }
}

/// Finds out what someone can read. A value: copying it is how undo and looking ahead work.
public protocol EstimatorModel: Sendable, Equatable {
    /// What can be saved; `init(saved:words:)` gives a model with the same predictions.
    associatedtype Saved: Codable & Sendable
    static var version: String { get }
    init(words: WordTable)
    init(saved: Saved, words: WordTable)
    var saved: Saved { get }
    /// Index of the best next question, never one already answered while there are others.
    func next(rng: inout Rng) -> Int
    mutating func answer(_ word: Int, known: Bool, info: AnswerInfo)
    func estimate() -> Estimate
    func predict(_ indices: [Int]) -> [Double]
    /// The chance from the level alone, without the word's own answer.
    func prior(_ indices: [Int]) -> [Double]
    /// predict() for every word.
    func predictAll() -> [Double]
}

/// A card the feed wants to show.
public struct Proposal: Equatable, Sendable {
    public struct Candidate: Equatable, Sendable {
        public var word: Int, score: Double
        public init(word: Int, score: Double) { (self.word, self.score) = (word, score) }
    }
    public var word: Int
    public var purpose: Purpose
    /// P(known) just before.
    public var p: Double
    /// When a new choice among rivals was made for this card: all of them, best first. nil: chosen earlier or not from a list.
    public var candidates: [Candidate]?
    /// Name of a rule that forced the choice, if one did.
    public var rule: String?
    public init(word: Int, purpose: Purpose, p: Double, candidates: [Candidate]? = nil, rule: String? = nil) {
        (self.word, self.purpose, self.p, self.candidates, self.rule) = (word, purpose, p, candidates, rule)
    }
}

public struct Answer: Equatable, Sendable {
    public var word: Int, known: Bool
    /// Milliseconds since 1970, and minutes east of UTC at that moment: they give the study day, also years later.
    public var now: Double, tz: Double
    public var ms: Double?
    public var sentence: Int?, sentenceClass: Int, seenBefore: Bool
    public init(word: Int, known: Bool, now: Double, tz: Double, ms: Double? = nil, sentence: Int? = nil, sentenceClass: Int = 1, seenBefore: Bool = false) {
        (self.word, self.known, self.now, self.tz, self.ms) = (word, known, now, tz, ms)
        (self.sentence, self.sentenceClass, self.seenBefore) = (sentence, sentenceClass, seenBefore)
    }
}

public struct FeedSummary: Equatable, Sendable {
    public var known: Double, lo: Double, hi: Double, coverage: Double
    /// Whether the range is narrow enough to show a number.
    public var shown: Bool
    public var learning: Int, due: Int
    /// 0.0 to 9.9, and one of six bands.
    public var level: Double, band: Int
    /// The estimate has reached the top of the list: say 「◯語以上」.
    public var ceiling: Bool
}

public enum Standing: Sendable { case unseen, known, missed, learning, learned }

/// Picks one card at a time. Also a value: a copy from before an answer is how the answer is taken back.
/// How long until a word comes back. `never`: it was known at first sight and needs no review.
public enum Wait: Sendable, Equatable { case minutes(Int), days(Int), never }

public protocol FeedModel: Sendable, Equatable {
    associatedtype Saved: Codable & Sendable
    static var version: String { get }
    init(words: WordTable, seed: Int)
    init(saved: Saved, words: WordTable, seed: Int)
    var saved: Saved { get }
    /// The schedule of every taught word.
    var cards: [Int: Card] { get }
    /// Never a word in `hidden`, never the same word twice in a row. The same card again until it is answered.
    mutating func next(now: Double, tz: Double, hidden: Set<Int>, measuring: Bool, plan: Plan?, rng: inout Rng) -> Proposal
    /// Puts the feed in the condition it was in after next() had returned `proposal`, without choosing again: for replaying the log.
    mutating func resume(_ proposal: Proposal, now: Double, tz: Double, hidden: Set<Int>)
    mutating func answer(_ answer: Answer)
    func wait(_ word: Int, known: Bool, purpose: Purpose, now: Double, tz: Double) -> Wait
    func summary(now: Double, tz: Double) -> FeedSummary
    /// P(this person can read it now): from memory for taught words, from the estimate for the others.
    func pKnow(_ words: [Int], now: Double, tz: Double) -> [Double]
    /// For the word list.
    func standing(of word: Int) -> Standing
}
