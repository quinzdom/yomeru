import Compression
import CryptoKit
import Foundation

/// The packed data (made by ios/tools/pack.py), read-only. Not thread-safe: the Brain owns it.
public final class Pack {
    public struct Definition: Equatable, Hashable, Sendable {
        public var easy: Bool, source: String, furi: [Furi]
        public var text: String { furi.map(\.text).joined() }
    }
    public struct Kanji: Equatable, Hashable, Sendable {
        public var character: String, on: String, kun: String
    }

    public let words: WordTable
    public let meta: [String: String]
    /// Changes whenever the word list does; a snapshot made with another list is not used.
    public var wordsHash: String { (meta["words_sha"] ?? "") + (novels.isEmpty ? "" : "+" + novels.map(\.hash).joined(separator: "+")) }
    public let novels: [Novel]
    /// Words that have a record; those after them are spellings of the novels.
    private let stored: Int
    /// Where a word stands in each novel that has it.
    private var inNovel: [Int: [(novel: Int, at: Int)]] = [:]
    private let sources: [Int: (kind: String, label: String)]
    private let chunkQuery, kanjiQuery, gradeQuery: SQLiteStatement
    /// The records last read, a chunk each: the text of all its words and where each one begins.
    private var chunks: [(first: Int, starts: [Int], bytes: [UInt8])] = []

    public init(path: String, novels: [Novel] = []) throws {
        self.novels = novels
        var ids = Set<String>()
        let new = novels.flatMap(\.new).filter { ids.insert($0.id).inserted }
        let db = try SQLiteDatabase(readOnlyPath: path)
        var meta: [String: String] = [:]
        var s = try db.prepare("select key, value from meta")
        while try s.step() { meta[s.text(0)] = s.text(1) }
        guard meta["format"] == "4" else { throw SQLiteError(description: "pack.sqlite has another format", code: 0) }
        self.meta = meta

        var sources: [Int: (kind: String, label: String)] = [:]
        s = try db.prepare("select id, kind, label from source")
        while try s.step() { sources[s.int(0)] = (s.text(1), s.text(2)) }
        self.sources = sources

        var columns: [String: [UInt8]] = [:]
        s = try db.prepare("select name, data from col")
        while try s.step() { columns[s.text(0)] = try Self.inflated(s.data(1)) }
        func texts(_ name: String) -> [String] {
            (columns[name] ?? []).split(separator: 10, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
        }
        func numbers(_ name: String) -> [Double] { Self.numbers(columns[name] ?? []) }
        let id = texts("id"), w = texts("w"), t = numbers("xt"), g = numbers("xg"), kg = numbers("xkg"), kf = numbers("xkf"), xz = numbers("xz")
        stored = id.count
        words = WordTable((
            id: id, w: w, r: zip(texts("r"), w).map { $0.isEmpty ? $1 : $0 }, zipf: numbers("z"), p: numbers("p"), b: numbers("b"), bs: numbers("bs"),
            band: numbers("lv").map { Int($0) }, origin: texts("origin"),
            comps: (columns["comps"] ?? []).split(separator: 10, omittingEmptySubsequences: false).map { $0.split(separator: 9).map { String(decoding: $0, as: UTF8.self) } },
            adult: numbers("adult").map { $0 != 0 }, ratings: id.indices.map { .init(t: Float(t[$0]), g: Float(g[$0]), kg: Float(kg[$0]), kf: Float(kf[$0]), z: Float(xz[$0])) },
            asks: numbers("asks").map { $0 != 0 }), adding: new)

        chunkQuery = try db.prepare("select id, data from chunk where id <= ? order by id desc limit 1")
        kanjiQuery = try db.prepare("select yomi from kanji where c = ?")
        gradeQuery = try db.prepare("select c, grade, ord from kanji")
        for (n, novel) in novels.enumerated() {
            for (k, x) in novel.words.enumerated() { if let i = words.index[x.id] { inNovel[i, default: []].append((n, k)) } }
        }
    }

    // MARK: The stored form, see `squeeze` in ios/tools/pack.py

    /// 4 bytes with the length, then raw deflate.
    static func inflated(_ data: Data) throws -> [UInt8] {
        guard data.count > 4 else { return [] }
        let size = data.prefix(4).reversed().reduce(0) { $0 << 8 | Int($1) }
        guard size > 0 else { return [] }
        let out = [UInt8](unsafeUninitializedCapacity: size) { buffer, count in
            count = data.withUnsafeBytes { compression_decode_buffer(buffer.baseAddress!, size, $0.baseAddress!.assumingMemoryBound(to: UInt8.self) + 4, data.count - 4, nil, COMPRESSION_ZLIB) }
        }
        guard out.count == size else { throw SQLiteError(description: "pack.sqlite is damaged", code: 0) }
        return out
    }

    /// One number a line; an empty line is nan.
    static func numbers(_ bytes: [UInt8]) -> [Double] {
        guard !bytes.isEmpty else { return [] }
        var out: [Double] = []
        (bytes + [10, 0]).withUnsafeBytes { raw in
            let text = raw.baseAddress!.assumingMemoryBound(to: CChar.self)
            var at = 0
            while at <= bytes.count {
                if text[at] == 10 { out.append(.nan); at += 1; continue }
                var end: UnsafeMutablePointer<CChar>?
                out.append(strtod(text + at, &end))
                at = UnsafePointer(end!) - text + 1
            }
        }
        return out
    }

    /// The lines of a word's record: first its spelling, then D for definitions and S for sentences.
    private func record(_ word: Int) -> [Substring] {
        guard word < stored else { return [] }
        if let i = chunks.firstIndex(where: { word >= $0.first && word < $0.first + $0.starts.count }) {
            chunks.append(chunks.remove(at: i))
        } else {
            chunkQuery.bind(word)
            guard (try? chunkQuery.step()) == true, let bytes = try? Self.inflated(chunkQuery.data(1)) else { return [] }
            let starts = [0] + bytes.indices.filter { bytes[$0] == 0 }.map { $0 + 1 }
            guard word < chunkQuery.int(0) + starts.count else { return [] }
            if chunks.count == 4 { chunks.removeFirst() }
            chunks.append((chunkQuery.int(0), starts, bytes))
        }
        let c = chunks[chunks.count - 1], n = word - c.first
        let end = n + 1 < c.starts.count ? c.starts[n + 1] - 1 : c.bytes.count
        return String(decoding: c.bytes[c.starts[n]..<end], as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false)
    }

    private static func fields(_ line: Substring, _ separator: Character = "\t") -> [Substring] { line.split(separator: separator, omittingEmptySubsequences: false) }

    /// Each part ends with 01; its reading, if any, follows 02.
    private static func furi(_ text: Substring) -> [Furi] {
        text.split(separator: "\u{1}").map { part in
            let f = fields(part, "\u{2}")
            return Furi(String(f[0]), f.count > 1 ? String(f[1]) : "")
        }
    }

    /// The id of a sentence comes from its text, so that the log still means the same one after the bank is rebuilt.
    static func sentenceID(_ text: String) -> Int {
        Int(SHA256.hash(data: Data(text.utf8)).prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) } >> 11)
    }

    public func uses(of word: Int) -> [SentenceUse] {
        record(word).dropFirst().filter { $0.first == "S" }.map { line in
            let f = Self.fields(line), n = Self.fields(f[0].dropFirst(), ",").map { Double($0) ?? 0 }, furi = Self.furi(f[1])
            let text = furi.map(\.text).joined()
            var at = 0
            let tokens = f[2].split(separator: ";").compactMap { t -> Token? in
                let f = t.split(separator: ",")
                guard f.count >= 4, let gap = Int(f[0]), let n = Int(f[1]), let w = Int(f[2]), let k = Int(f[3]) else { return nil }
                defer { at += gap + n }
                return Token(start: at + gap, length: n, word: w < words.count ? w : -1, kind: k, b: f.count > 4 ? Double(f[4]) : nil)
            }
            return SentenceUse(
                word: word, sentence: Self.sentenceID(text), text: text, furi: furi, start: Int(n[0]), length: Int(n[1]), quality: n[2],
                revealing: Int(n[3]), chars: text.utf16.count, fragment: n[8] != 0, tokens: tokens, source: Int(n[7]),
                easyMeaning: Int(n[4]), standardMeaning: Int(n[5]), own: n[6] != 0)
        }
    }

    /// The sentences of novel n have the source -1 - n.
    static func isNovel(_ use: SentenceUse) -> Bool { use.source < 0 }

    /// The word in sentences of one novel, or of all. They count as its own examples, so they come before all others.
    public func novelUses(of word: Int, in only: Int? = nil) -> [SentenceUse] {
        (inNovel[word] ?? []).filter { only == nil || $0.novel == only }.flatMap { place in sentences(word, novels[place.novel].words[place.at], -1 - place.novel) }
    }

    private func sentences(_ word: Int, _ x: Novel.Word, _ source: Int) -> [SentenceUse] {
        x.s.map { s in
            let furi = s.f.map { Furi($0[0], $0[1]) }, text = furi.map(\.text).joined()
            let tokens = s.t.compactMap { t -> Token? in
                let f = t.split(separator: ",", maxSplits: 3, omittingEmptySubsequences: false)
                guard f.count == 4, let a = Int(f[0]), let n = Int(f[1]), let kind = Int(f[2]) else { return nil }
                return Token(start: a, length: n, word: words.index[String(f[3])] ?? -1, kind: kind, b: nil)
            }
            return SentenceUse(word: word, sentence: Self.sentenceID(text), text: text, furi: furi, start: s.a, length: s.n, quality: 0.9, revealing: 1,
                               chars: text.utf16.count, fragment: false, tokens: tokens, source: source, own: true)
        }
    }

    /// The meanings chosen for the word in the novel the sentence is from; for a spelling that only novels have, in the first of these.
    private func chosen(_ word: Int, _ use: SentenceUse?) -> [[String]]? {
        let places = inNovel[word] ?? []
        let place = use.flatMap { u in Self.isNovel(u) ? places.first { $0.novel == -1 - u.source } : nil } ?? (word >= stored ? places.first : nil)
        return place.flatMap { novels[$0.novel].words[$0.at].d }.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Where in its chapter each word first stands, from 0 to 1.
    func places(_ n: Int) -> [Int: Double] {
        Dictionary(novels[n].words.compactMap { x in words.index[x.id].map { ($0, Double(x.o ?? 0) / 1000) } }) { a, _ in a }
    }

    /// How often each word of a novel comes in each chapter.
    func counts(_ n: Int) -> [(word: Int, chapter: Int, count: Int)] {
        novels[n].words.flatMap { x -> [(word: Int, chapter: Int, count: Int)] in
            guard let i = words.index[x.id] else { return [] }
            return (x.k ?? []).filter { $0.count == 2 }.map { (i, $0[0], $0[1]) }
        }
    }

    /// What the novel's words are, in the order they are taught, and the words of each chapter.
    func plan(_ n: Int) -> (plan: Plan, chapters: [[Int]]) {
        let novel = novels[n]
        var parts = [[Int]](repeating: [], count: novel.chapters.count), plan = Plan()
        for x in novel.words { if let i = words.index[x.id], parts.indices.contains(x.c) { parts[x.c].append(i) } }
        plan.words = parts.flatMap { $0 }
        plan.always = Set(novel.new.lazy.filter { $0.ask == 1 }.compactMap { self.words.index[$0.id] })
        return (plan, parts)
    }

    /// One meaning of each dictionary: the one the word has in the sentence, or the first. For a sentence of the novel the one chosen for it.
    public func definitions(of word: Int, in use: SentenceUse? = nil) -> [Definition] {
        if let d = chosen(word, use) {
            return [Definition(easy: false, source: d[0][1], furi: [Furi(d[0][0])])]
        }
        return record(word).dropFirst().filter { $0.first == "D" }.compactMap { line in
            let f = Self.fields(line), n = Self.fields(f[0].dropFirst(), ",").map { Int($0) ?? 0 }, easy = n[0] != 0
            guard n[2] == (easy ? use?.easyMeaning : use?.standardMeaning) ?? 0 else { return nil }
            return Definition(easy: easy, source: sources[n[1]]?.label ?? "", furi: Self.furi(f[1]))
        }
    }

    /// The rest of the entry: what else the word means in the dictionary its first definition is from.
    public func more(of word: Int, in use: SentenceUse? = nil) -> [String] {
        if let d = chosen(word, use) { return d.dropFirst().map { $0[0] } }
        let shown = use?.standardMeaning ?? 0
        return record(word).dropFirst().filter { $0.first == "D" }.compactMap { line -> String? in
            let f = Self.fields(line), n = Self.fields(f[0].dropFirst(), ",").map { Int($0) ?? 0 }
            return n[0] == 0 && n[2] != shown ? Self.furi(f[1]).map(\.text).joined() : nil
        }
    }

    /// School year of each kanji (1 to 6, 7 for those of the later school years, 8 for the rest) and its place in the official list of that year.
    func grades() -> [String: (year: Int, place: Int)] {
        var out: [String: (year: Int, place: Int)] = [:]
        let s = gradeQuery
        s.bind()
        while (try? s.step()) == true { out[s.text(0)] = (s.int(1), s.int(2)) }
        return out
    }

    public func kanji(in text: String) -> [Kanji] {
        var out: [Kanji] = []
        for c in text where !out.contains(where: { $0.character == String(c) }) {
            kanjiQuery.bind(String(c))
            guard (try? kanjiQuery.step()) == true else { continue }
            let yomi = kanjiQuery.text(0).split(separator: "\n", omittingEmptySubsequences: false)
            out.append(Kanji(character: String(c), on: yomi.first.map(String.init) ?? "", kun: yomi.count > 1 ? String(yomi[1]) : ""))
        }
        return out
    }

    /// Spelling split over its kanji, other readings and part of speech of a word.
    public func detail(of word: Int) -> (furi: [Furi], otherReadings: [String], pos: String) {
        guard let f = record(word).first.map({ Self.fields($0) }), f.count == 3 else { return ([Furi(words.w[word], words.r[word])], [], "") }
        return (Self.furi(f[0]).map { $0.text == $0.reading ? Furi($0.text) : $0 }, f[1].split(separator: "\u{1}").map(String.init), String(f[2]))
    }

    /// Author and book, or the name of the dictionary or collection.
    public func credit(for use: SentenceUse) -> (label: String, isBook: Bool) {
        if Self.isNovel(use) { return (novels[-1 - use.source].source, true) }
        let s = sources[use.source]
        return (s?.label ?? "", s?.kind == "book")
    }
}
