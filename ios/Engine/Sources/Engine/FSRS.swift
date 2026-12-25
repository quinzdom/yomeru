import Foundation

/// Port of engine/fsrs7.js and the FSRS-7 half of engine/fsrs.js. Times are milliseconds, days are study days that turn at
/// 4 a.m., gaps are days with their fraction. Every gap is the moment recall falls to the wanted retention: no fixed steps.
/// Parameter fitting and simulation stay in JavaScript: the app does not use them.
public enum Grade: Int, Codable, Sendable, CaseIterable { case again = 1, hard, good, easy }

/// Slow strength, fast strength, difficulty 1...10.
public struct Memory: Equatable, Sendable, Codable {
    public var s: Double, ss: Double, d: Double
}

public enum FSRS {
    public static let dayMs = 86_400_000.0
    static let sRange = 0.0001...36500.0, dRange = 1.0...10.0

    /// `LEARNERS` in engine/fsrs7.js; the golden cases check that both are the same.
    public static let defaultParams: [Double] = [
        0.0357, 2.2395, 3.9221, 11.7841, 6.1602, 0.5995, 3.7105, 1.9404, 0.0, 1.433, 0.6262, 0.6663, 0.8028, 0.6398, 1.0, 1.2458, 0.5958,
        3.8504, 0.5448, 0.3025, 2.0513, 0.6162, 1.0869, 0.2179, 0.2198, 0.2, 0.9504, 0.1048, 0.726, 0.0, 0.5136, 0.3379, 0.448, 0.2403,
    ]

    static func clamp(_ x: Double, _ r: ClosedRange<Double>) -> Double { x < r.lowerBound ? r.lowerBound : x > r.upperBound ? r.upperBound : x }
    /// JavaScript's Math.round: halves go up.
    static func round(_ x: Double) -> Double { (x + 0.5).rounded(.down) == x + 1 ? x : (x + 0.5).rounded(.down) }

    private static func fastRecall(_ t: Double, _ ss: Double, _ w: [Double]) -> Double {
        let decay = clamp(w[23] * pow(ss, w[33] - 0.3), 0.01...0.95)
        return pow(1 + (exp(min(60, -log(w[25]) / decay)) - 1) * (t / ss), -decay)
    }

    /// Chance of recall `days` after the last answer: a weighted mean of a fast and a slow forgetting curve.
    public static func recall(days: Double, _ m: Memory, w: [Double] = defaultParams) -> Double {
        let t = max(0, days), s = max(m.s, sRange.lowerBound), ss = max(m.ss, sRange.lowerBound), hard = clamp(m.d, dRange) - 5
        let slow = pow(1 + (pow(w[26], -1 / w[24]) - 1) * exp(hard * (w[32] - 0.3)) * (t / s), -w[24])
        let a = w[27] * pow(ss, -w[29]), b = w[28] * pow(s, w[30]) * exp(hard * (w[31] - 0.5))
        return ((a * fastRecall(t, ss, w) + b * slow) / (a + b)) * (1 - 2e-5) + 1e-5
    }

    private static func firstDifficulty(_ g: Int, _ w: [Double]) -> Double { w[4] - exp(w[5] * Double(g - 1)) + 1 }

    public static func initialMemory(_ grade: Grade, w: [Double] = defaultParams) -> Memory {
        let s = clamp(w[grade.rawValue - 1], sRange)
        return Memory(s: s, ss: clamp(0.8 * s, sRange), d: clamp(firstDifficulty(grade.rawValue, w), dRange))
    }

    /// One strength after an answer; `at` is where its eight parameters begin.
    private static func strength(_ s: Double, _ d: Double, _ r: Double, _ grade: Grade, _ w: [Double], _ at: Int) -> Double {
        let missed = min(s, w[at + 3] * (pow(s + 1, w[at + 4]) - 1) * exp((1 - r) * w[at + 5]))
        if grade == .again { return clamp(missed, sRange) }
        let bonus = grade == .hard ? w[at + 6] : grade == .easy ? w[at + 7] : 1
        let growth = exp(w[at] - 1.5) * (11 - d) * pow(s, -w[at + 1]) * (exp((1 - r) * w[at + 2]) - 1) * bonus
        return clamp(max(missed, s * (1 + growth)), sRange)
    }

    /// Memory after one more answer, `days` since the last one.
    public static func nextMemory(_ m: Memory, _ grade: Grade, days: Double, w: [Double] = defaultParams) -> Memory {
        let t = max(0, days), now = Memory(s: clamp(m.s, sRange), ss: clamp(m.ss, sRange), d: clamp(m.d, dRange)), r = recall(days: t, now, w: w)
        let slow = strength(now.s, now.d, r, grade, w, 7), fast = strength(now.ss, now.d, fastRecall(t, now.ss, w), grade, w, 15)
        let moved = now.d - ((w[6] * Double(grade.rawValue - 3) * (10 - now.d)) / 9) * (grade == .again ? r + 0.1 : 1)
        return Memory(s: slow, ss: clamp(grade == .again ? min(fast, 0.8 * slow) : fast, sRange), d: clamp(0.01 * firstDifficulty(4, w) + 0.99 * moved, dRange))
    }

    /// Days until recall falls to `retention`; not rounded. The curve only falls, so halving finds it.
    public static func idealInterval(_ m: Memory, retention: Double, w: [Double] = defaultParams) -> Double {
        var lo = 0.0, hi = max(m.s, m.ss, 1)
        while hi < sRange.upperBound && recall(days: hi, m, w: w) > retention { hi = min(sRange.upperBound, hi * 2) }
        for _ in 0..<50 {
            let mid = (lo + hi) / 2
            if recall(days: mid, m, w: w) > retention { lo = mid } else { hi = mid }
        }
        return (lo + hi) / 2
    }

    static func fuzzBounds(_ interval: Double, _ minimum: Double, _ maximum: Double) -> (Double, Double) {
        let lowest = min(minimum, maximum), range = lowest...maximum
        let x = clamp(interval, range)
        var delta = 0.0
        if x >= 2.5 {
            delta = 1
            for (start, end, factor) in [(2.5, 7, 0.15), (7, 20, 0.1), (20, Double.infinity, 0.05)] {
                delta += factor * max(0, min(x, end) - start)
            }
        }
        let lower = clamp(round(x - delta), range)
        var upper = clamp(round(x + delta), range)
        if upper == lower, upper > 2, upper < maximum { upper = lower + 1 }
        return (lower, upper)
    }

    static func wholeInterval(_ interval: Double, _ minimum: Double, _ maximum: Double, _ fuzz: Double?) -> Double {
        guard let fuzz else { return clamp(round(interval), min(minimum, maximum)...maximum) }
        let (lower, upper) = fuzzBounds(interval, minimum, maximum)
        return (lower + fuzz * (1 + upper - lower)).rounded(.down)
    }

    static func passFloor(_ interval: Double, _ last: Double, _ maximum: Double, _ fuzz: Double?) -> Double {
        if round(interval) > last { return last + 1 }
        return fuzz != nil && fuzzBounds(interval, 1, maximum).1 >= last ? last : 0
    }
}

/// The schedule of one taught word.
public struct Card: Equatable, Sendable, Codable {
    public enum State: String, Codable, Sendable { case new, learning, review, relearning }
    public var id: String
    public var state: State = .new
    public var step = 0
    public var memory: Memory?
    public var reps = 0, lapses = 0
    public var ivl = 0
    public var due: Double
    public var dueDay: Int?
    public var last: Double?
    public var lastDay: Int?

    public init(id: String, now: Double) { self.id = id; due = now }
}

public struct Scheduler: Sendable {
    public struct Options: Sendable, Equatable {
        public var params = FSRS.defaultParams
        public var retention = 0.9
        public var maxInterval = 36500
        /// Minutes. A word never comes back sooner than this.
        public var soonest = 1.0
        /// Recall at which a word comes back within the same day. From the next day on, `retention` counts.
        public var today = 0.75
        public var fuzz = true
        public var seed = Rng.Seed.number(0)
        public var rolloverHour = 4.0
        /// Minutes east of UTC. Changes when the person travels; days already in the log stay as they were.
        public var tzOffsetMinutes: Double
        public init(tzOffsetMinutes: Double) { self.tzOffsetMinutes = tzOffsetMinutes }

        public static func == (a: Self, b: Self) -> Bool {
            a.params == b.params && a.retention == b.retention && a.maxInterval == b.maxInterval && a.soonest == b.soonest && a.today == b.today && a.fuzz == b.fuzz
                && a.seed.canonical == b.seed.canonical && a.rolloverHour == b.rolloverHour && a.tzOffsetMinutes == b.tzOffsetMinutes
        }
    }

    public var options: Options
    public init(_ options: Options) { self.options = options }

    private var dayShift: Double { options.tzOffsetMinutes * 60000 - options.rolloverHour * 3_600_000 }
    public func dayOf(_ ms: Double) -> Int { Int(((ms + dayShift) / FSRS.dayMs).rounded(.down)) }
    public func dayStart(_ day: Int) -> Double { Double(day) * FSRS.dayMs - dayShift }

    /// Days since the last answer, with their fraction. A clock set backwards counts as 0.
    private func timeSince(_ card: Card, _ now: Double) -> Double { card.last.map { max(0, now - $0) / FSRS.dayMs } ?? 0 }

    public func recall(_ card: Card, now: Double) -> Double? {
        card.memory.map { FSRS.recall(days: timeSince(card, now), $0, w: options.params) }
    }

    public func isDue(_ card: Card, now: Double) -> Bool {
        card.dueDay.map { $0 <= dayOf(now) } ?? (card.due <= now)
    }

    /// The card after an answer. If recall falls to `today` before the study day ends, it is due at that moment. If not, it is
    /// due on the day recall falls to `retention`, tomorrow at the earliest. `day` keeps the study day written in the log when history is replayed.
    public func review(_ card: Card, _ grade: Grade, now: Double, day: Int? = nil) -> Card {
        let day = day ?? dayOf(now), o = options, w = o.params, passed = grade != .again, wasReview = card.state == .review
        let memory = card.memory.map { FSRS.nextMemory($0, grade, days: timeSince(card, now), w: w) } ?? FSRS.initialMemory(grade, w: w)
        var next = card
        (next.memory, next.step, next.last, next.lastDay) = (memory, 0, now, day)
        next.reps += 1
        if wasReview && !passed { next.lapses += 1 }
        let due = now + max(FSRS.idealInterval(memory, retention: o.today, w: w) * FSRS.dayMs, o.soonest * 60000)
        if due < dayStart(day + 1) && !(wasReview && passed) {
            next.state = (wasReview && !passed) || card.state == .relearning ? .relearning : .learning
            (next.ivl, next.due, next.dueDay) = (0, due, nil)
            return next
        }
        var fuzz: Double?
        if o.fuzz {
            var rng = Rng(seed: .list([o.seed, "fuzz", .text(card.id), .number(Double(next.reps))]))
            fuzz = rng.next()
        }
        let ideal = FSRS.idealInterval(memory, retention: o.retention, w: w), maximum = Double(o.maxInterval), floor = wasReview && passed ? FSRS.passFloor(ideal, Double(card.ivl), maximum, fuzz) : 0
        next.ivl = Int(FSRS.wholeInterval(ideal, max(1, floor), maximum, fuzz))
        next.state = .review
        (next.dueDay, next.due) = (day + next.ivl, dayStart(day + next.ivl))
        return next
    }
}
