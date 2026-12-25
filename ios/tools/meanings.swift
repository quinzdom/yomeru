// Which meaning of its dictionary entry a word has in each sentence, chosen by the Mac's own language model; nothing leaves the Mac.
//   swiftc -O -parse-as-library ios/tools/meanings.swift -lsqlite3 -o meanings && ./meanings data/build/pack_plain.sqlite data/local/meanings.tsv
// Common words first. Adds to the file, so it can be stopped and started again; then run pack.py. One line per choice:
// word id, sentence id, 1 easy / 0 standard, text of the meaning.
import Foundation
import FoundationModels
import SQLite3

struct Job: Sendable { let id, w, r, sent: String, sid: Int, easy: Int, senses: [String] }

func rows(_ db: OpaquePointer?, _ sql: String, _ each: (OpaquePointer) -> Void) {
    var s: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &s, nil) == SQLITE_OK, let s else { fatalError(String(cString: sqlite3_errmsg(db))) }
    while sqlite3_step(s) == SQLITE_ROW { each(s) }
    sqlite3_finalize(s)
}
func text(_ s: OpaquePointer, _ i: Int32) -> String { String(cString: sqlite3_column_text(s, i)) }

func choose(_ j: Job, _ model: SystemLanguageModel) async -> Int? {
    let list = j.senses.enumerated().map { "\($0 + 1). \($1)" }.joined(separator: "\n")
    let session = LanguageModelSession(model: model, instructions: "あなたは国語辞典の編集者です。文脈をよく読み、【】の言葉に合う語義を一つ選びます。")
    let prompt = "文: \(j.sent)\n\n「\(j.w)」（\(j.r)）の語義:\n\(list)\n\n文の【】の言葉は、どの語義で使われていますか。番号だけ答えてください。"
    guard let answer = try? await session.respond(to: prompt, options: GenerationOptions(sampling: .greedy)).content,
          let n = Int(answer.filter(\.isNumber).prefix(1)), (1...j.senses.count).contains(n) else { return nil }
    return n - 1
}

@main struct Main {
    static func main() async throws {
        let args = CommandLine.arguments, out = args[2], limit = args.count > 3 ? Int(args[3])! : .max, lanes = args.count > 4 ? Int(args[4])! : 4
        var db: OpaquePointer?
        guard sqlite3_open_v2(args[1], &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { fatalError("no pack") }
        var senses: [Int: [Int: [String]]] = [:], jobs: [Job] = [], done = Set<String>()
        rows(db, "select word, easy, text from def order by word, easy, ord") { senses[Int(sqlite3_column_int64($0, 0)), default: [:]][Int(sqlite3_column_int($0, 1)), default: []].append(text($0, 2)) }
        for line in ((try? String(contentsOfFile: out, encoding: .utf8)) ?? "").split(separator: "\n") { done.insert(line.split(separator: "\t").prefix(3).joined(separator: "\t")) }
        rows(db, "select w.ix, w.id, w.w, w.r, s.text, u.start, u.len, u.sent from use u join word w on w.ix = u.word join sent s on s.id = u.sent order by w.z desc, w.ix, u.q desc") { s in
            let ix = Int(sqlite3_column_int64(s, 0)), sid = Int(sqlite3_column_int64(s, 7))
            for easy in [1, 0] {
                guard let list = senses[ix]?[easy], list.count > 1, !done.contains("\(text(s, 1))\t\(sid)\t\(easy)") else { continue }
                let t = text(s, 4) as NSString, r = NSRange(location: Int(sqlite3_column_int(s, 5)), length: Int(sqlite3_column_int(s, 6)))
                jobs.append(Job(id: text(s, 1), w: text(s, 2), r: text(s, 3), sent: t.replacingCharacters(in: r, with: "【\(t.substring(with: r))】"), sid: sid, easy: easy, senses: list))
            }
        }
        print(jobs.count, "to do"); fflush(stdout)
        jobs = Array(jobs.prefix(limit))
        let model = SystemLanguageModel(guardrails: .permissiveContentTransformations), began = Date()
        if !FileManager.default.fileExists(atPath: out) { FileManager.default.createFile(atPath: out, contents: nil) }
        let file = FileHandle(forWritingAtPath: out)!
        try file.seekToEnd()
        var next = 0, n = 0, failed = 0
        await withTaskGroup(of: (Int, Int?).self) { group in
            func add() { if next < jobs.count { let k = next, j = jobs[k]; next += 1; group.addTask { (k, await choose(j, model)) } } }
            for _ in 0..<lanes { add() }
            for await (k, pick) in group {
                let j = jobs[k]
                if let pick { file.write("\(j.id)\t\(j.sid)\t\(j.easy)\t\(j.senses[pick])\n".data(using: .utf8)!) } else { failed += 1 }
                n += 1
                if n % 500 == 0 || n == jobs.count { print(n, "done,", failed, "without an answer,", String(format: "%.3f s each", Date().timeIntervalSince(began) / Double(n))); fflush(stdout) }
                add()
            }
        }
    }
}
