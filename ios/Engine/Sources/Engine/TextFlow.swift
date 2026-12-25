import Foundation

/// Line breaking for Japanese with furigana. Pure arithmetic: the caller measures and draws.
public enum TextFlow {
    /// The smallest part that is never split: a kanji run with its reading, one kana, a number, a Latin word.
    public struct Atom: Equatable, Sendable {
        public var text: String, ruby: String
        /// Whether the reading belongs to the answer and stays hidden until then. Its room is kept from the start.
        public var isAnswer: Bool
        public var isTarget: Bool
        public var baseWidth = 0.0, rubyWidth = 0.0
        /// Room taken in the line; the reading may lean over kana next to it.
        public var width = 0.0
    }

    /// Never at the start of a line.
    static let noStart = Set("、。，．,.・：；:;？！?!゛゜ヽヾゝゞ々ー’”）〕］｝〉》」』】〙〗〟)]}…‥ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ～〜%％")
    /// Never at the end of a line.
    static let noEnd = Set("‘“（〔［｛〈《「『【〘〖〝([{")

    private enum Script { case kanji, hiragana, katakana, latin, mark }

    private static func script(_ c: Character) -> Script {
        let v = c.unicodeScalars.first!.value
        switch v {
        case 0x3041...0x3096: return .hiragana
        case 0x30A1...0x30FA, 0x30FC: return .katakana
        case 0x3400...0x9FFF, 0xF900...0xFAFF, 0x20000...0x3FFFF, 0x3005, 0x3006: return .kanji
        case 0x30...0x39, 0x41...0x5A, 0x61...0x7A, 0xC0...0x24F: return .latin
        default: return .mark
        }
    }

    public static func atoms(_ pieces: [SentenceChooser.Piece]) -> [Atom] {
        var out: [Atom] = []
        for p in pieces {
            let ruby = p.ruby.isEmpty ? p.answer : p.ruby
            if !ruby.isEmpty {
                out.append(Atom(text: p.text, ruby: ruby, isAnswer: p.ruby.isEmpty, isTarget: p.target))
                continue
            }
            var previous: Script?
            for c in p.text {
                let s = script(c)
                if s == .latin, previous == .latin { out[out.count - 1].text.append(c) } else { out.append(Atom(text: String(c), ruby: "", isAnswer: false, isTarget: p.target)) }
                previous = s
            }
        }
        return out
    }

    /// Fills in the widths. `measure(text, isRuby, isTarget)`.
    public static func measured(_ atoms: [Atom], rubySize: Double, measure: (String, Bool, Bool) -> Double) -> [Atom] {
        var a = atoms
        for i in a.indices {
            a[i].baseWidth = measure(a[i].text, false, a[i].isTarget)
            a[i].rubyWidth = a[i].ruby.isEmpty ? 0 : measure(a[i].ruby, true, a[i].isTarget)
        }
        for i in a.indices {
            let extra = a[i].rubyWidth - a[i].baseWidth
            // A long reading may cover half a ruby letter of a plain neighbour on each side.
            func lean(_ j: Int) -> Double { a.indices.contains(j) && a[j].ruby.isEmpty ? rubySize / 2 : 0 }
            a[i].width = a[i].baseWidth + max(0, extra - lean(i - 1) - lean(i + 1))
        }
        return a
    }

    /// How bad it is to break between two atoms.
    static func penalty(_ a: Atom, _ b: Atom) -> Double {
        guard let last = a.text.last, let first = b.text.first else { return 0 }
        if noStart.contains(first) || noEnd.contains(last) { return 50 }
        if a.isTarget && b.isTarget { return 5 }
        switch (script(last), script(first)) {
        case (.katakana, .katakana): return 1.5
        case (.latin, .latin): return 0.5
        case (.kanji, .kanji): return 0.15
        case (.kanji, .hiragana): return 0.3 // 食|べる
        case (.hiragana, .hiragana): return 0.1
        default: return 0
        }
    }

    /// Lines as ranges of atoms, broken in good places. `balanced`, for a headline: even lengths, and one line more rather
    /// than a word cut in two. Otherwise as few lines as possible, and the last may be short.
    public static func lines(_ a: [Atom], width: Double, balanced: Bool) -> [Range<Int>] {
        guard !a.isEmpty else { return [] }
        let n = a.count
        var best = [Double](repeating: .infinity, count: n + 1), from = [Int](repeating: 0, count: n + 1)
        best[0] = 0
        let perLine = balanced ? 0.4 : 10.0
        for end in 1...n {
            var w = 0.0
            for start in stride(from: end - 1, through: 0, by: -1) {
                w += a[start].width
                if w > width + 0.01, start < end - 1 { break }
                guard best[start] < .infinity else { continue }
                let slack = max(0, width - w) / width
                var cost = perLine + slack * slack * (balanced ? 1 : 2)
                if end == n {
                    cost = perLine + (balanced ? slack * slack * 0.5 : 0) + (w < width * 0.2 && start > 0 ? 0.3 : 0)
                } else {
                    cost += penalty(a[end - 1], a[end])
                }
                if best[start] + cost < best[end] { (best[end], from[end]) = (best[start] + cost, start) }
            }
        }
        var out: [Range<Int>] = [], end = n
        while end > 0 {
            out.append(from[end]..<end)
            end = from[end]
        }
        return out.reversed()
    }
}
