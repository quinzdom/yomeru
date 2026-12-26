import Foundation

/// One thing that happened. The log of these is the only truth about a person; everything else is computed from it.
public struct Event: Equatable, Sendable, Codable {
    public enum Kind: String, Codable, Sendable {
        case answer, undo
        case hide, unhide // もう出さない
        case save, unsave
        case report // a bad sentence
        case measure // the next cards measure the level
    }
    public enum Via: String, Codable, Sendable { case flick, button, voiceover }

    /// Every field under "Record from the first card" in DESIGN.md. Words are named by id, so the log outlives the word list.
    public struct Payload: Equatable, Sendable, Codable {
        /// One showing of a card. An answer to the same showing is stored only once.
        public var card: String?
        public var known: Bool?
        public var via: Via?
        /// Whether the answer had been revealed when 読めなかった was given.
        public var revealed: Bool?
        public var tz: Double?
        public var sentence: Int?, sentenceClass: Int?, seenBefore: Bool?
        /// The clear sentence shown with the answer after a miss.
        public var example: Int?
        /// When the card was shown, and milliseconds from there to the reveal and to the answer.
        public var shownAt: Double?, revealMs: Double?, gradeMs: Double?
        public var purpose: Purpose?, p: Double?
        public var candidates: [Candidate]?
        public var rule: String?
        /// How many measuring cards were asked for.
        public var cards: Int?
        public var seed: Int?
        public var feed: String?, words: String?, app: String?
        public init() {}
    }
    public struct Candidate: Equatable, Sendable, Codable {
        public var id: String, score: Double
        public init(id: String, score: Double) { (self.id, self.score) = (id, score) }
    }

    public var ts: Double
    public var type: Kind
    public var word: String?
    public var payload: Payload
    public init(ts: Double, type: Kind, word: String?, payload: Payload) { (self.ts, self.type, self.word, self.payload) = (ts, type, word, payload) }

    fileprivate static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return e
    }()
}

/// Append-only log in its own SQLite file, plus one snapshot that only makes launching faster.
public final class EventLog {
    private let db: SQLiteDatabase
    private let insert: SQLiteStatement
    /// Seeds every random choice for this person; part of the export.
    public private(set) var seed: Int

    public init(path: String) throws {
        let db = try SQLiteDatabase(writablePath: path)
        self.db = db
        try db.transaction {
            try db.run("create table if not exists events(id integer primary key autoincrement, ts real not null, type text not null, word_id text, payload text not null)")
            // A double tap cannot be stored twice, whatever the app does.
            try db.run("create unique index if not exists one_answer on events(json_extract(payload, '$.card')) where type = 'answer'")
            try db.run("create unique index if not exists one_undo on events(json_extract(payload, '$.card')) where type = 'undo'")
            try db.run("create index if not exists answers_of_word on events(word_id) where type = 'answer'")
            try db.run("create table if not exists setting(key text primary key, value text not null)")
            try db.run("create table if not exists snapshot(id integer primary key check (id = 1), event_id integer not null, version text not null, state blob not null)")
            try db.run("insert or ignore into setting values('seed', ?)", String(Int.random(in: 1..<1 << 31)))
        }
        let s = try db.prepare("select value from setting where key = 'seed'")
        _ = try s.step()
        seed = Int(s.text(0)) ?? 1
        insert = try db.prepare("insert or ignore into events(ts, type, word_id, payload) values(?, ?, ?, ?)")
    }

    /// Stores the event and returns its number, or nil when this card has already been answered. On disk when this returns.
    @discardableResult
    public func append(_ e: Event) throws -> Int? {
        let before = try db.scalar("select total_changes()")
        insert.bind(e.ts, e.type.rawValue, e.word, String(decoding: try Event.encoder.encode(e.payload), as: UTF8.self))
        _ = try insert.step()
        guard try db.scalar("select total_changes()") > before else { return nil }
        return try db.scalar("select last_insert_rowid()")
    }

    public var lastID: Int { (try? db.scalar("select coalesce(max(id), 0) from events")) ?? 0 }

    /// Events after a number, in order. A row that cannot be read is skipped and counted, never deleted.
    public func events(after id: Int = 0) throws -> (events: [(id: Int, event: Event)], unreadable: Int) {
        let s = try db.prepare("select id, ts, type, word_id, payload from events where id > ? order by id"), decoder = JSONDecoder()
        s.bind(id)
        var out: [(id: Int, event: Event)] = [], bad = 0
        while try s.step() {
            guard let type = Event.Kind(rawValue: s.text(2)), let p = try? decoder.decode(Event.Payload.self, from: Data(s.text(4).utf8)) else { bad += 1; continue }
            out.append((s.int(0), Event(ts: s.double(1), type: type, word: s.isNull(3) ? nil : s.text(3), payload: p)))
        }
        return (out, bad)
    }

    /// What was done since a moment. Answers that were taken back do not count.
    public struct Stats: Equatable, Sendable { public var words = 0, right = 0, wrong = 0, seconds = 0.0
        /// The share of answers that were 読めた.
        public var share: Double? { right + wrong > 0 ? Double(right) / Double(right + wrong) : nil }
    }

    /// Time runs from the card's appearance to the answer, at most a minute a card, so a phone left lying does not count.
    public func stats(since ts: Double = 0) throws -> Stats {
        let s = try db.prepare("""
            select count(distinct word_id), total(json_extract(payload, '$.known')), count(*), total(min(max(coalesce(json_extract(payload, '$.gradeMs'), 0), 0), 60000))
            from events a where type = 'answer' and ts >= ? and not exists
              (select 1 from events u where u.type = 'undo' and json_extract(u.payload, '$.card') = json_extract(a.payload, '$.card'))
            """)
        s.bind(ts)
        guard try s.step() else { return Stats() }
        let right = Int(s.double(1))
        return Stats(words: s.int(0), right: right, wrong: s.int(2) - right, seconds: s.double(3) / 1000)
    }

    /// The words learned on each day: missed once, and read on a later day for the first time. Each word counts once, for good.
    /// Days are numbered from 1970; `shift` moves their start. Answers that were taken back do not count.
    public func learned(shift: Double, word: String? = nil) throws -> [Int: Int] {
        let s = try db.prepare("""
            with a as materialized (select word_id, cast((ts + ?1) / 86400000 as integer) as day, json_extract(payload, '$.known') as known
              from events e where type = 'answer' and (?2 is null or word_id = ?2) and not exists
                (select 1 from events u where u.type = 'undo' and json_extract(u.payload, '$.card') = json_extract(e.payload, '$.card'))),
            m as (select word_id, min(day) as day from a where not known group by word_id),
            l as (select min(a.day) as day from a join m using (word_id) where a.known and a.day > m.day group by a.word_id)
            select day, count(*) from l group by day
            """)
        s.bind(shift, word)
        var out: [Int: Int] = [:]
        while try s.step() { out[s.int(0)] = s.int(1) }
        return out
    }

    /// The answers of one day that stand.
    public struct Day: Equatable, Sendable {
        public var right = 0, wrong = 0, seconds = 0.0
        /// Of these, words that were last answered on an earlier day: what stayed in memory.
        public var kept = 0, forgotten = 0
        /// The time those words took on this day, with every repeat after a miss.
        public var reviewing = 0.0
        /// Words taught on this day for the first time, and the time they took on it, with every repeat.
        public var met = 0, meeting = 0.0
        /// Level and measuring cards.
        public var measured = 0
        /// The other answers: a word again on the day it was already answered.
        public var again: Int { cards - met - measured - kept - forgotten }
        public var cards: Int { right + wrong }
        public init() {}
        public static func + (a: Day, b: Day) -> Day {
            var d = a
            (d.right, d.wrong, d.seconds, d.kept, d.forgotten, d.reviewing) = (a.right + b.right, a.wrong + b.wrong, a.seconds + b.seconds, a.kept + b.kept, a.forgotten + b.forgotten, a.reviewing + b.reviewing)
            (d.met, d.meeting, d.measured) = (a.met + b.met, a.meeting + b.meeting, a.measured + b.measured)
            return d
        }
    }

    /// Every day with an answer, numbered as in `learned`.
    public func days(shift: Double) throws -> [Int: Day] {
        let s = try db.prepare("""
            with a as (select word_id, cast((ts + ?) / 86400000 as integer) as day, json_extract(payload, '$.known') as known, ts, id,
                min(max(coalesce(json_extract(payload, '$.gradeMs'), 0), 0), 60000) as ms, json_extract(payload, '$.purpose') = 'review' as review, json_extract(payload, '$.purpose') = 'teach' as teach, json_extract(payload, '$.purpose') = 'level' as level
              from events e where type = 'answer' and not exists
                (select 1 from events u where u.type = 'undo' and json_extract(u.payload, '$.card') = json_extract(e.payload, '$.card'))),
            b as (select *, review and lag(day) over (partition by word_id order by ts, id) < day as later,
                teach and lag(day) over (partition by word_id order by ts, id) is null as first from a),
            c as (select *, max(later) over (partition by word_id, day) as due, max(first) over (partition by word_id, day) as new from b)
            select day, total(known), count(*), total(ms), total(later and known), total(later and not known), total(case when due then ms end),
              total(first), total(case when new then ms end), total(level) from c group by day
            """)
        s.bind(shift)
        var out: [Int: Day] = [:]
        while try s.step() {
            var d = Day()
            (d.right, d.seconds, d.kept, d.forgotten) = (Int(s.double(1)), s.double(3) / 1000, Int(s.double(4)), Int(s.double(5)))
            (d.wrong, d.reviewing) = (s.int(2) - d.right, s.double(6) / 1000)
            (d.met, d.meeting, d.measured) = (Int(s.double(7)), s.double(8) / 1000, Int(s.double(9)))
            out[s.int(0)] = d
        }
        return out
    }

    /// The answers to one word that stand.
    public func history(of word: String, since ts: Double = 0) throws -> (answers: Int, right: Int, last: Double?) {
        let s = try db.prepare("""
            select count(*), total(json_extract(payload, '$.known')), max(ts) from events a where type = 'answer' and word_id = ? and ts >= ? and not exists
              (select 1 from events u where u.type = 'undo' and json_extract(u.payload, '$.card') = json_extract(a.payload, '$.card'))
            """)
        s.bind(word, ts)
        guard try s.step(), s.int(0) > 0 else { return (0, 0, nil) }
        return (s.int(0), Int(s.double(1)), s.double(2))
    }

    // MARK: Snapshot

    public func saveSnapshot(_ state: Data, after event: Int, version: String) throws {
        try db.run("insert or replace into snapshot values(1, ?, ?, ?)", event, version, state)
    }

    public func snapshot(version: String) -> (event: Int, state: Data)? {
        guard let s = try? db.prepare("select event_id, state from snapshot where version = ?") else { return nil }
        s.bind(version)
        guard (try? s.step()) == true, s.int(0) <= lastID else { return nil }
        return (s.int(0), s.data(1))
    }

    public func deleteSnapshot() { try? db.run("delete from snapshot") }

    /// Deletes every event for good, with a new seed, so the next start is another person's.
    public func erase() throws {
        let new = Int.random(in: 1..<1 << 31)
        try db.transaction {
            try db.run("delete from events")
            try db.run("delete from snapshot")
            try db.run("update setting set value = ? where key = 'seed'", String(new))
        }
        seed = new
    }

    // MARK: Export and import

    struct File: Codable {
        var app = "yomeru", format = 1
        var seed: Int
        var events: [Event]
    }

    public func export() throws -> Data {
        try Event.encoder.encode(File(seed: seed, events: try events().events.map(\.event)))
    }

    /// Adds the events of a file that are not here yet; the result is in order of time. Returns how many were new.
    public func merge(_ data: Data) throws -> Int {
        let file = try JSONDecoder().decode(File.self, from: data)
        guard file.app == "yomeru", file.format == 1, file.events.allSatisfy({ $0.ts.isFinite && $0.payload.isUsable(for: $0.type) }) else {
            throw SQLiteError(description: "not a file from this app", code: 0)
        }
        let (mine, unreadable) = try events()
        guard unreadable == 0 else { throw SQLiteError(description: "the log has rows this version cannot read", code: 0) }
        func key(_ e: Event) -> String { "\(e.type.rawValue)|\(e.payload.card ?? "\(e.ts)|\(e.word ?? "")")" }
        var have = Set(mine.map { key($0.event) })
        let new = file.events.filter { have.insert(key($0)).inserted }
        guard !new.isEmpty else { return 0 }
        // Stable: events of one file keep their order when the clock says the same or went backwards inside it.
        let all = Self.merged(mine.map(\.event), new)
        try db.transaction {
            if mine.isEmpty { try db.run("update setting set value = ? where key = 'seed'", String(file.seed)) }
            try db.run("delete from events")
            try db.run("delete from snapshot")
            for e in all { try append(e) }
        }
        if mine.isEmpty { seed = file.seed }
        return new.count
    }

    private static func merged(_ a: [Event], _ b: [Event]) -> [Event] {
        var out: [Event] = [], i = 0, j = 0
        out.reserveCapacity(a.count + b.count)
        while i < a.count || j < b.count {
            if j == b.count || (i < a.count && a[i].ts <= b[j].ts) { out.append(a[i]); i += 1 } else { out.append(b[j]); j += 1 }
        }
        return out
    }
}

private extension Event.Payload {
    func isUsable(for type: Event.Kind) -> Bool {
        switch type {
        case .answer: card != nil && known != nil && (tz.map { abs($0) <= 14 * 60 } ?? false)
        case .undo, .hide: card != nil
        case .save, .unsave, .unhide: true
        case .report: sentence != nil
        case .measure: cards.map { (1...100).contains($0) } ?? false
        }
    }
}
