import Foundation

/// Port of engine/rng.js: xoshiro128** 1.1, seeded by hashing text. A value type: a copy continues on its own.
public struct Rng: Equatable, Sendable, Codable {
    private var s0: UInt32, s1: UInt32, s2: UInt32, s3: UInt32
    private var spare: Double?

    /// A seed is a number, a text or a list of them, as in JavaScript.
    public indirect enum Seed: Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByArrayLiteral {
        case number(Double), text(String), list([Seed])
        public init(stringLiteral value: String) { self = .text(value) }
        public init(integerLiteral value: Int) { self = .number(Double(value)) }
        public init(arrayLiteral elements: Seed...) { self = .list(elements) }

        var canonical: String {
            switch self {
            case .text(let t): "s\(t.utf16.count):\(t)"
            case .number(let n): "n\(jsNumber(n == 0 ? 0 : n));"
            case .list(let l): "a\(l.count)[" + l.map(\.canonical).joined() + "]"
            }
        }
    }

    public init(seed: Seed) {
        var a: UInt32 = 0x9e37_79b9, b: UInt32 = 0x243f_6a88, c: UInt32 = 0xb7e1_5162, d: UInt32 = 0x6a09_e667
        var length: UInt32 = 0
        for unit in seed.canonical.utf16 {
            let k = UInt32(unit)
            a = rotl((a ^ k) &* 0x0100_0193, 13)
            b = rotl((b ^ k) &* 0x5bd1_e995, 11)
            c = rotl((c ^ k) &* 0x1b87_3593, 17)
            d = rotl((d ^ k) &* 0xcc9e_2d51, 7)
            length &+= 1
        }
        a ^= length
        a = a &+ b &+ c &+ d
        b = b &+ a; c = c &+ a; d = d &+ a
        a = fmix(a); b = fmix(b); c = fmix(c); d = fmix(d)
        a = a &+ b &+ c &+ d
        b = b &+ a; c = c &+ a; d = d &+ a
        if a | b | c | d == 0 { a = 1 }
        (s0, s1, s2, s3, spare) = (a, b, c, d, nil)
    }

    /// The four words of the generator, as `rng.state()` gives them.
    public var words: [UInt32] { [s0, s1, s2, s3] }

    public mutating func uint32() -> UInt32 {
        let result = rotl(s1 &* 5, 7) &* 9
        let t = s1 << 9
        s2 ^= s0; s3 ^= s1; s1 ^= s2; s0 ^= s3
        s2 ^= t
        s3 = rotl(s3, 11)
        return result
    }

    /// Uniform in [0, 1) with 53 random bits.
    public mutating func next() -> Double {
        let hi = uint32() >> 5, lo = uint32() >> 6
        return (Double(hi) * 67_108_864 + Double(lo)) / 9_007_199_254_740_992
    }

    /// Uniform in 0..<n without modulo bias.
    public mutating func int(_ n: Int) -> Int {
        precondition(n >= 1 && n <= 4_294_967_296, "rng.int needs an integer from 1 to 2^32")
        let limit = 4_294_967_296 - (4_294_967_296 % n)
        while true {
            let x = Int(uint32())
            if x < limit { return x % n }
        }
    }

    public mutating func normal(mean: Double = 0, sd: Double = 1) -> Double {
        if let z = spare {
            spare = nil
            return mean + sd * z
        }
        var u = 0.0, v = 0.0, q = 0.0
        repeat {
            u = 2 * next() - 1
            v = 2 * next() - 1
            q = u * u + v * v
        } while q >= 1 || q == 0
        let m = (-2 * log(q) / q).squareRoot()
        spare = v * m
        return mean + sd * u * m
    }

    public mutating func pick<T>(_ items: [T]) -> T { items[int(items.count)] }

    /// Index drawn in proportion to non-negative weights.
    public mutating func weighted(_ weights: [Double]) -> Int {
        let total = weights.reduce(0, +)
        precondition(total > 0 && total.isFinite, "rng.weighted needs a positive, finite total")
        var x = next() * total, last = 0
        for (i, w) in weights.enumerated() where w != 0 {
            last = i
            x -= w
            if x < 0 { return i }
        }
        return last
    }

    public mutating func shuffled<T>(_ items: [T]) -> [T] {
        var out = items
        for i in stride(from: out.count - 1, to: 0, by: -1) { out.swapAt(i, int(i + 1)) }
        return out
    }
}

@inline(__always) private func rotl(_ x: UInt32, _ n: UInt32) -> UInt32 { (x << n) | (x >> (32 - n)) }

private func fmix(_ x: UInt32) -> UInt32 {
    var h = x
    h ^= h >> 16
    h = h &* 0x85eb_ca6b
    h ^= h >> 13
    h = h &* 0xc2b2_ae35
    return h ^ (h >> 16)
}

/// A number written as JavaScript writes it (shortest digits, its rules for exponents).
func jsNumber(_ x: Double) -> String {
    if x == x.rounded(), abs(x) < 1e15 { return String(Int64(x)) }
    var text = "\(abs(x))".lowercased(), exponent = 0
    if let e = text.firstIndex(of: "e") {
        exponent = Int(text[text.index(after: e)...])!
        text = String(text[..<e])
    }
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    var digits = String(parts[0]) + (parts.count > 1 && parts[1] != "0" ? String(parts[1]) : "")
    var point = parts[0].count + exponent
    while digits.hasPrefix("0"), digits.count > 1 { digits.removeFirst(); point -= 1 }
    while digits.hasSuffix("0"), digits.count > 1 { digits.removeLast() }
    let k = digits.count, sign = x < 0 ? "-" : ""
    if k <= point, point <= 21 { return sign + digits + String(repeating: "0", count: point - k) }
    if point > 0, point <= 21 { return sign + digits.prefix(point) + "." + digits.dropFirst(point) }
    if point > -6, point <= 0 { return sign + "0." + String(repeating: "0", count: -point) + digits }
    let e = point - 1, mantissa = k == 1 ? digits : digits.prefix(1) + "." + digits.dropFirst()
    return "\(sign)\(mantissa)e\(e < 0 ? "-" : "+")\(abs(e))"
}
