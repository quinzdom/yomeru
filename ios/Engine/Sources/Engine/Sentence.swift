import Foundation

/// A word at a place in a sentence. Places count UTF-16 units, as in the bank.
public struct Token: Equatable, Sendable {
    public var start: Int, length: Int
    /// Index in the word list, -1 for a word outside it.
    public var word: Int
    /// 1 written with other kanji than the list has, 3 a name, 4 grammar or an affix.
    public var kind: Int
    /// Estimated difficulty of a word outside the list.
    public var b: Double?
    public init(start: Int, length: Int, word: Int, kind: Int, b: Double?) {
        (self.start, self.length, self.word, self.kind, self.b) = (start, length, word, kind, b)
    }
}

/// One word marked in one sentence.
public struct SentenceUse: Equatable, Sendable {
    public var word: Int
    public var sentence: Int
    public var text: String
    public var furi: [Furi]
    public var start: Int, length: Int
    public var quality: Double
    /// 0 gives little away, 1 ordinary, 2 revealing.
    public var revealing: Int
    public var chars: Int
    public var fragment: Bool
    public var tokens: [Token]
    public var source: Int
    public var ref: String
    /// Which meaning of the easy and of the standard dictionary the word has here.
    public var easyMeaning = 0, standardMeaning = 0
    /// The dictionary's own example of the word: these are shown first.
    public var own = false

    public init(word: Int, sentence: Int, text: String, furi: [Furi], start: Int, length: Int, quality: Double, revealing: Int, chars: Int,
                fragment: Bool, tokens: [Token], source: Int = 0, ref: String = "", easyMeaning: Int = 0, standardMeaning: Int = 0, own: Bool = false) {
        (self.word, self.sentence, self.text, self.furi, self.start, self.length, self.quality) = (word, sentence, text, furi, start, length, quality)
        (self.revealing, self.chars, self.fragment, self.tokens) = (revealing, chars, fragment, tokens)
        (self.source, self.ref) = (source, ref)
        (self.easyMeaning, self.standardMeaning, self.own) = (easyMeaning, standardMeaning, own)
    }
}

/// A stretch of text with its reading ("" when it has none).
public struct Furi: Equatable, Hashable, Sendable {
    public var text: String, reading: String
    public init(_ text: String, _ reading: String = "") { (self.text, self.reading) = (text, reading) }
}

/// Port of engine/sentence.js: which sentence to show, and which of its other words need furigana.
public enum SentenceChooser {
    /// Chance that this person can read a word: (index or -1, difficulty if outside the list); nil if unknown.
    public typealias PKnow = (Int, Double?) -> Double?

    public enum Reveal: Sendable { case little, clear, neither }

    static let readable = 0.8, unknownCost = 0.9, comfort = (8.0, 35.0), fragmentFit = 0.4, spread = 12.0
    /// Unknown words in a sentence. easy: it can be read, and if there is one, no harder one is shown. near: when all are harder, only those this
    /// close to the easiest. hard: rather than a harder one than this, the easy one shown last is shown again.
    static let easy = 0.5, near = 0.25, hard = 1.0
    static let recent = [0, 0.5, 0.75, 0.9]

    private static func chance(_ p: PKnow, _ word: Int, _ b: Double?) -> Double {
        guard let x = p(word, b), !x.isNaN else { return word >= 0 ? 0.5 : 0 }
        return x > 0 ? min(x, 1) : 0
    }

    private static func others(_ use: SentenceUse) -> [Token] {
        use.tokens.filter { t in
            !(t.start < use.start + use.length && t.start + t.length > use.start) && t.kind != 4 && t.word != use.word
        }
    }

    public static func fit(_ use: SentenceUse, reveal: Reveal = .little, pKnow: PKnow) -> (fit: Double, unknown: Double) {
        var seen = Set<Int>(), unknown = 0.0
        for t in others(use) where seen.insert(t.word >= 0 ? t.word : -1 - t.start).inserted {
            unknown += (1 - chance(pKnow, t.word, t.b)) * (t.kind == 3 ? 0.15 : 1)
        }
        let n = Double(use.chars != 0 ? use.chars : use.text.utf16.count), (lo, hi) = comfort
        let length = n == 0 ? 1 : n < lo ? 0.55 + (0.45 * n) / lo : n > hi ? max(0.4, 1 - 0.022 * (n - hi)) : 1
        let q = use.quality > 0 ? min(use.quality, 1) : 0
        let byClass: [Double] = switch reveal {
        case .little: [1, 0.95, 0.75]
        case .clear: [0.75, 0.92, 1]
        case .neither: []
        }
        let cls = byClass.indices.contains(use.revealing) ? byClass[use.revealing] : 1
        return (q.squareRoot() * length * cls * exp(-unknownCost * unknown) * (use.fragment ? fragmentFit : 1), unknown)
    }

    /// Index into `uses`, or nil when there is none. `shown`: sentences already seen with this word, oldest first.
    public static func choose(_ uses: [SentenceUse], shown: [Int], reveal: Reveal = .little, rng: inout Rng, pKnow: PKnow) -> Int? {
        pick(uses, shown: shown, reveal: reveal, random: rng.next(), pKnow: pKnow)
    }

    static func pick(_ all: [SentenceUse], shown: [Int], reveal: Reveal, random: Double?, pKnow: PKnow) -> Int? {
        guard !all.isEmpty else { return nil }
        var back: [Int: Int] = [:]
        for (ago, s) in shown.reversed().enumerated() where back[s] == nil { back[s] = ago }
        let own = all.indices.filter { all[$0].own && back[all[$0].sentence] == nil }
        if !own.isEmpty && own.count < all.count { return pick(own.map { all[$0] }, shown: shown, reveal: reveal, random: random, pKnow: pKnow).map { own[$0] } }
        let uses = all
        let fresh = uses.indices.filter { uses[$0].sentence != shown.last }
        let again = uses.indices.filter { uses[$0].sentence == shown.last }
        let fits = uses.map { fit($0, reveal: reveal, pKnow: pKnow) }
        func least(_ list: [Int]) -> Double { list.map { fits[$0].unknown }.min() ?? .infinity }
        let `repeat` = fresh.isEmpty || (!again.isEmpty && least(fresh) > hard && least(again) <= easy)
        let from = `repeat` ? again : fresh, limit = max(easy, least(from) + near)
        let pool = from.filter { fits[$0].unknown <= limit }
        let score = pool.map { i in
            let tired = `repeat` ? 1 : back[uses[i].sentence].map { recent[min($0, recent.count - 1)] } ?? 1
            return fits[i].fit * tired
        }
        var best = 0
        for i in score.indices where score[i] > score[best] { best = i }
        guard let random, score[best] > 0 else { return pool[best] }
        let weights = score.map { $0 > 0 ? exp(spread * ($0 / score[best] - 1)) : 0 }
        var x = random * weights.reduce(0, +)
        for i in pool.indices {
            x -= weights[i]
            if x < 0 { return pool[i] }
        }
        return pool[best]
    }

    /// Words of the list in this sentence that get furigana for this person.
    public static func furigana(_ use: SentenceUse, pKnow: PKnow) -> [Int] {
        var out: [Int] = []
        for t in others(use) where t.word >= 0 && !out.contains(t.word) {
            if t.kind == 1 || chance(pKnow, t.word, t.b) < readable { out.append(t.word) }
        }
        return out
    }

    public struct Piece: Equatable, Hashable, Sendable {
        public var text: String
        /// Furigana to show from the start; "" for none.
        public var ruby: String
        public var target: Bool
        /// Reading of a piece of the marked word, to show with the answer.
        public var answer: String
        public init(text: String, ruby: String, target: Bool, answer: String) {
            (self.text, self.ruby, self.target, self.answer) = (text, ruby, target, answer)
        }
    }

    /// The sentence ready to draw.
    public static func layout(_ use: SentenceUse, pKnow: PKnow) -> [Piece] {
        let furi = use.furi.isEmpty ? [Furi(use.text)] : use.furi
        let units = Array(furi.map(\.text).joined().utf16), end = use.start + use.length
        func slice(_ a: Int, _ b: Int) -> String { String(decoding: units[max(0, a)..<min(units.count, max(a, b))], as: UTF16.self) }
        let own = use.start < units.count ? slice(use.start, end) : ""
        var help: [Int: Bool] = [:]
        for t in use.tokens {
            let need = t.kind == 1 || chance(pKnow, t.word, t.b) < readable
            for i in t.start..<(t.start + t.length) { help[i] = need }
        }
        var out: [Piece] = [], p = 0
        for f in furi {
            let a = p, b = p + f.text.utf16.count
            p = b
            var cuts = [a]
            if f.reading.isEmpty { cuts += [min(max(use.start, a), b), min(max(end, a), b)] }
            cuts.append(b)
            for (s, e) in zip(cuts, cuts.dropFirst()) where s < e {
                let target = s < end && e > use.start
                let show = !f.reading.isEmpty && !target && !own.contains(f.text) && help[s] != false
                out.append(Piece(text: slice(s, e), ruby: show ? f.reading : "", target: target, answer: target ? f.reading : ""))
            }
        }
        return out
    }
}
