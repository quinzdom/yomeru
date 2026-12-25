import Foundation
import SQLite3

public struct SQLiteError: Error, CustomStringConvertible, Sendable {
    public let description: String
    public let code: Int32
}

/// A small SQLite connection. Not thread-safe: its owner serialises access.
public final class SQLiteDatabase {
    let handle: OpaquePointer

    /// The packed data: never written.
    public init(readOnlyPath path: String) throws {
        let encoded = path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? path
        handle = try Self.open("file:\(encoded)?immutable=1", SQLITE_OPEN_READONLY | SQLITE_OPEN_URI)
        sqlite3_exec(handle, "pragma cache_size = -8000; pragma mmap_size = 268435456", nil, nil, nil)
    }

    public init(writablePath path: String) throws {
        handle = try Self.open(path, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE)
        sqlite3_busy_timeout(handle, 3000)
        try run("pragma journal_mode = wal")
        try run("pragma synchronous = full")
    }

    deinit { sqlite3_close_v2(handle) }

    private static func open(_ name: String, _ flags: Int32) throws -> OpaquePointer {
        var db: OpaquePointer?
        let status = sqlite3_open_v2(name, &db, flags | SQLITE_OPEN_NOMUTEX, nil)
        guard status == SQLITE_OK, let db else {
            let message = db.map { String(cString: sqlite3_errmsg($0)) } ?? "status \(status)"
            sqlite3_close(db)
            throw SQLiteError(description: "Could not open \(name): \(message)", code: status)
        }
        return db
    }

    func error() -> SQLiteError { SQLiteError(description: String(cString: sqlite3_errmsg(handle)), code: sqlite3_extended_errcode(handle)) }

    public func prepare(_ sql: String) throws -> SQLiteStatement { try SQLiteStatement(self, sql) }

    public func run(_ sql: String, _ values: Any?...) throws {
        let s = try prepare(sql)
        s.bind(values)
        while try s.step() {}
    }

    public func scalar(_ sql: String) throws -> Int {
        let s = try prepare(sql)
        return try s.step() ? s.int(0) : 0
    }

    public func transaction<T>(_ body: () throws -> T) throws -> T {
        try run("begin immediate")
        do {
            let result = try body()
            try run("commit")
            return result
        } catch {
            try? run("rollback")
            throw error
        }
    }
}

public final class SQLiteStatement {
    private var statement: OpaquePointer?
    private let db: SQLiteDatabase
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    fileprivate init(_ db: SQLiteDatabase, _ sql: String) throws {
        self.db = db
        guard sqlite3_prepare_v3(db.handle, sql, -1, UInt32(SQLITE_PREPARE_PERSISTENT), &statement, nil) == SQLITE_OK else { throw db.error() }
    }

    deinit { sqlite3_finalize(statement) }

    public func bind(_ values: Any?...) { bind(values) }

    /// Resets the statement and binds the values from parameter 1 on.
    func bind(_ values: [Any?]) {
        sqlite3_reset(statement)
        sqlite3_clear_bindings(statement)
        for (offset, value) in values.enumerated() {
            let i = Int32(offset + 1)
            switch value {
            case let x as String: sqlite3_bind_text(statement, i, x, -1, Self.transient)
            case let x as Int: sqlite3_bind_int64(statement, i, Int64(x))
            case let x as Double: sqlite3_bind_double(statement, i, x)
            case let x as Data: _ = x.withUnsafeBytes { sqlite3_bind_blob64(statement, i, $0.baseAddress, UInt64(x.count), Self.transient) }
            default: sqlite3_bind_null(statement, i)
            }
        }
    }

    public func step() throws -> Bool {
        switch sqlite3_step(statement) {
        case SQLITE_ROW: return true
        case SQLITE_DONE: return false
        default:
            let error = db.error()
            sqlite3_reset(statement)
            throw error
        }
    }

    public func isNull(_ c: Int32) -> Bool { sqlite3_column_type(statement, c) == SQLITE_NULL }
    public func int(_ c: Int32) -> Int { Int(sqlite3_column_int64(statement, c)) }
    public func double(_ c: Int32) -> Double { sqlite3_column_double(statement, c) }
    public func text(_ c: Int32) -> String { sqlite3_column_text(statement, c).map { String(cString: $0) } ?? "" }
    public func data(_ c: Int32) -> Data {
        let n = Int(sqlite3_column_bytes(statement, c))
        return n > 0 ? sqlite3_column_blob(statement, c).map { Data(bytes: $0, count: n) } ?? Data() : Data()
    }
}
