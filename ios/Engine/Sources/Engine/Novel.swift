import CryptoKit
import Foundation

/// A novel the person wants to read: its words, chapter by chapter, each with sentences of the novel (made by tools/build_book.py).
public struct Novel: Sendable {
    public struct Word: Decodable, Sendable {
        var id: String
        /// Chapter it first stands in, and how often it comes in the whole book.
        var c: Int, n: Int
        /// Where in that chapter, in thousandths.
        var o: Int?
        /// Chapter and how often it comes there.
        var k: [[Int]]?
        var s: [Sentence]
        /// The meaning it has in the first sentence and, where that helps, a fuller one: text and dictionary.
        var d: [[String]]?
    }
    struct Sentence: Decodable, Sendable {
        /// Text and reading.
        var f: [[String]]
        var a: Int, n: Int
        /// "start,length,kind,word id"
        var t: [String]
    }
    /// A spelling that is not in the word list. `like`: the same word there. `as`: a word that is about as hard to read.
    struct Extra: Decodable, Sendable {
        var id: String, w: String, r: String
        var like: String?, `as`: String?
        /// The estimate says nothing about this spelling, so it is always shown.
        var ask: Int?
    }
    private struct File: Decodable { var title: String, source: String, chapters: [String], size: [Int]?, new: [Extra], words: [Word] }

    public let title: String, source: String, chapters: [String]
    /// Before the title in 『』.
    public var author: String { source.components(separatedBy: "『")[0] }
    let new: [Extra], words: [Word], hash: String
    /// Running words of each chapter, also those without a card: kana, grammar, numbers.
    let size: [Int]

    public init(_ data: Data) throws {
        let f = try JSONDecoder().decode(File.self, from: data)
        (title, source, chapters, new, words) = (f.title, f.source, f.chapters, f.new, f.words)
        size = f.size ?? []
        hash = SHA256.hash(data: Data(f.new.map(\.id).joined(separator: "\n").utf8)).prefix(6).map { String(format: "%02x", $0) }.joined()
    }
}

/// The words of a novel in the order they are taught: the order in which they first stand in the book.
public struct Plan: Sendable, Equatable {
    var words: [Int] = []
    /// Shown whatever the estimate says.
    var always: Set<Int> = []
    /// A word more likely known than this is left out.
    static let sure = 0.9
}

extension WordTable {
    /// The list with the novel's own spellings at its end.
    convenience init(_ t: (id: [String], w: [String], r: [String], zipf: [Double], p: [Double], b: [Double], bs: [Double], band: [Int], origin: [String], comps: [[String]], adult: [Bool], ratings: [Ratings], asks: [Bool]), adding new: [Novel.Extra]) {
        var t = t
        let wanted = Set(new.flatMap { [$0.as, $0.like].compactMap { $0 } })
        var at: [String: Int] = [:]
        for (i, id) in t.id.enumerated() where wanted.contains(id) { at[id] = i }
        let rarest = t.p.min() ?? 0, last = t.id.count - 1
        for x in new {
            let i = x.as.flatMap { at[$0] } ?? x.like.flatMap { at[$0] } ?? last
            t.id.append(x.id); t.w.append(x.w); t.r.append(x.r); t.zipf.append(t.zipf[i]); t.p.append(rarest); t.b.append(t.b[i]); t.bs.append(t.bs[i])
            t.band.append(t.band[i]); t.origin.append(t.origin[i]); t.comps.append([]); t.adult.append(false); t.ratings.append(t.ratings[i]); t.asks.append(false)
        }
        self.init(id: t.id, w: t.w, r: t.r, zipf: t.zipf, p: t.p, b: t.b, bs: t.bs, band: t.band, origin: t.origin, comps: t.comps, adult: t.adult, ratings: t.ratings, asks: t.asks)
    }
}
