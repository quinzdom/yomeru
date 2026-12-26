import Engine
import Observation
import QuartzCore
import SwiftUI

/// The card on the screen and what the person does with it. Everything else is in `Brain`.
@Observable
final class AppModel {
    private(set) var card: ShownCard?
    private(set) var isOpen = false
    private(set) var canGoBack = false
    private(set) var overview: Overview?
    private(set) var failure: String?
    var message: String?

    @ObservationIgnored private let speaker = Speaker()
    @ObservationIgnored private var brain: Brain?
    /// The card on the screen has been answered or is being replaced, and the next one is not there yet.
    @ObservationIgnored private var isBusy = false
    /// The next card for either answer, made while this one is read, so that an answer shows it at once.
    @ObservationIgnored private var ahead: [Bool: ShownCard] = [:]
    @ObservationIgnored private var aheadAt = Date()
    /// Older than this it is chosen again: other reviews may have come due.
    private static let freshFor = 120.0
    /// Everything that changes the log, one after the other.
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var shownAt = Date()
    @ObservationIgnored private var shownTick = 0.0
    @ObservationIgnored private var revealTick: Double?
    @ObservationIgnored private var leftAt: Double?

    /// Test runs never write into the real log.
    static let isTest = CommandLine.arguments.contains("-YomeruTest")
    /// Answers before anything is said about the level: the feed's opening level cards.
    private static let enough = 40
    /// An answer this soon after the reveal is a double tap, not a judgement.
    private static let shortest = 0.2
    /// A swipe is never a double tap; only one that began on the card before is stopped.
    private static let shortestSwipe = 0.15

    #if DEBUG
    private static func argument(_ name: String) -> String? {
        guard isTest, let i = CommandLine.arguments.firstIndex(of: name), CommandLine.arguments.indices.contains(i + 1) else { return nil }
        return CommandLine.arguments[i + 1]
    }
    #endif

    var estimate: String {
        guard let o = overview else { return "" }
        let s = o.summary
        guard o.answers >= Self.enough else { return "測定中" }
        return s.ceiling ? "\(Self.rounded(s.lo))語以上" : "約\(Self.rounded(s.known))語"
    }
    /// Where the true number probably lies. Empty until there is an estimate, and when that only says "or more".
    var estimateRange: String {
        guard let o = overview, o.answers >= Self.enough, !o.summary.ceiling else { return "" }
        return "\(Self.rounded(o.summary.lo))〜\(Self.rounded(o.summary.hi))語"
    }
    /// No finer than the estimate is good for: it misses by about 1,700 words at card 200.
    private static func rounded(_ n: Double) -> String {
        let step = n < 1000 ? 100.0 : n < 10_000 ? 500 : 1000
        return Int((n / step).rounded() * step).formatted()
    }
    /// Furigana in definitions until the level is known, and while it is low.
    var helpsReading: Bool { overview.map { $0.answers < Self.enough || $0.summary.band <= 2 } ?? true }

    func start() async {
        guard brain == nil else { return }
        do {
            let folder = URL.applicationSupportDirectory
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let log = folder.appending(path: Self.isTest ? "test.sqlite" : "log.sqlite").path
            if Self.isTest, !CommandLine.arguments.contains("-YomeruKeep") { for end in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: log + end) } }
            guard let pack = Bundle.main.path(forResource: "pack", ofType: "sqlite") else { throw CocoaError(.fileNoSuchFile) }
            let novels = Self.novels.compactMap { Bundle.main.url(forResource: "book-" + $0, withExtension: "json").flatMap { try? Data(contentsOf: $0) } }
            let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
            let b = try await Task.detached(priority: .userInitiated) { try Brain(pack: pack, novels: novels, log: log, app: version) }.value
            _ = await b.follow(follows)
            #if DEBUG
            if let n = Self.argument("-YomeruPlay").flatMap(Int.init) { try await b.rehearse(n, level: Self.argument("-YomeruLevel").flatMap(Double.init) ?? 0) }
            if let w = Self.argument("-YomeruStage") { _ = await b.stage(spelling: w, chars: 1, text: Self.argument("-YomeruText") ?? "") } // for pictures
            if let n = Self.argument("-YomeruMeasure").flatMap(Int.init) { _ = try await b.measure(n) }
            #endif
            brain = b
            if let d = try? await b.done() { (day, done, reviewed, toReview, secondsLeft) = d }
            markReached() // before the first card: no reward for what was done earlier
            let first = await b.start()
            put(first)
            queue { await $0.refresh(first.id) }
            #if DEBUG
            if CommandLine.arguments.contains("-YomeruOpen") { (isOpen, revealTick) = (true, CACurrentMediaTime()) } // for pictures
            #endif
        } catch { failure = "\(error)" }
    }

    /// Says once that every word of a chapter has been shown.
    private func tellChapter() async {
        guard let seen = await brain?.chaptersSeen(), seen.count > UserDefaults.standard.integer(forKey: toldKey) else { return }
        UserDefaults.standard.set(seen.count, forKey: toldKey)
        message = "この章の言葉を全部見ました！\n\n\(seen.title)\n\nもう読みはじめられます。"
    }

    private func queue(_ job: @escaping (AppModel) async -> Void) {
        let before = work
        work = Task { await before?.value; await job(self) }
    }

    private func put(_ next: ShownCard) {
        (card, isOpen, waits, isMissed) = (next, false, nil, false)
        (shownAt, shownTick) = (Date(), CACurrentMediaTime())
        (revealTick, ahead, isBusy) = (nil, [:], false)
    }

    /// What stands around the card, then the two cards that can follow. Stops where another card has taken its place.
    private func refresh(_ id: String) async {
        guard let brain else { return }
        await count()
        await tellChapter()
        guard card?.id == id else { return }
        canGoBack = await brain.canUndo
        let w = await brain.waits().map { (Self.text($0.known), Self.text($0.missed)) }
        if card?.id == id { waits = w }
        overview = await brain.overview()
        aheadAt = Date()
        for known in [true, false] {
            guard card?.id == id, !isBusy else { return }
            let next = await brain.nextCard(after: id, known: known)
            if card?.id == id, !isBusy { ahead[known] = next }
        }
    }

    /// Under the buttons: when the word comes back after each answer.
    private(set) var waits: (known: String, missed: String)?

    private static func text(_ w: Wait) -> String {
        switch w {
        case .never: "復習なし"
        case .minutes(let m): m < 60 ? "\(m)分後" : "\(Int((Double(m) / 60).rounded()))時間後"
        case .days(1): "明日"
        case .days(let d): d < 30 ? "\(d)日後" : d < 365 ? "\(Int((Double(d) / 30.4).rounded()))か月後" : "\((Double(d) / 365).formatted(.number.precision(.fractionLength(0...1))))年後"
        }
    }

    func reveal() {
        // The second tap of a double tap must not open the next card, which is there at once.
        guard card != nil, !isOpen, !isBusy, CACurrentMediaTime() - shownTick >= Self.shortestSwipe else { return }
        (isOpen, revealTick) = (true, CACurrentMediaTime())
    }

    /// The answer just given, for the short sign above the buttons.
    struct Given: Equatable { var known: Bool, turn: Int }
    private(set) var given: Given?
    /// The answer just given made a word a learned one: how many there are today.
    struct Gain: Equatable { var today: Int, turn: Int }
    private(set) var gain: Gain?

    // MARK: The day's goal

    /// Cards a day; 0 for none.
    var goal = UserDefaults.standard.object(forKey: "dailyGoal") as? Int ?? 50 {
        didSet { UserDefaults.standard.set(goal, forKey: "dailyGoal")
            if goal > done, reached.remove(day) != nil { UserDefaults.standard.set(reached.sorted(), forKey: "goalDays") } // raised today: to be earned again
            markReached()
        }
    }
    /// Cards answered today, and the number of that day.
    private(set) var done = 0
    /// Of the first reviews of the day, those done and those left. A word that comes back the same day does not count again.
    private(set) var reviewed = 0
    private(set) var toReview = 0
    private var secondsLeft = 0.0
    /// About how long the reviews left today will take; nil when none is left.
    var timeLeft: String? { toReview > 0 ? Self.time(secondsLeft) : nil }
    /// No finer than the estimate is good for: minutes up to ten, then steps of five, over an hour of ten.
    static func time(_ seconds: Double) -> String {
        let m = seconds / 60, step = m <= 10 ? 1.0 : m < 57.5 ? 5 : 10
        let n = m <= 10 ? max(1, Int(m.rounded(.up))) : Int((m / step).rounded() * step)
        return n < 60 ? "\(n)分" : n % 60 == 0 ? "\(n / 60)時間" : "\(n / 60)時間\(n % 60)分"
    }
    @ObservationIgnored private(set) var day = 0
    /// Days on which the goal of that time was reached. They stay, whatever the goal is later.
    private(set) var reached = Set(UserDefaults.standard.array(forKey: "goalDays") as? [Int] ?? [])
    /// Goes up at the moment the goal is reached.
    private(set) var goalTurn = 0

    private func count() async {
        guard let d = try? await brain?.done() else { return }
        (day, done, reviewed, toReview, secondsLeft) = d
        if markReached() { goalTurn += 1 }
    }

    /// Whether today has just become such a day.
    @discardableResult private func markReached() -> Bool {
        guard goal > 0, day > 0, done >= goal, reached.insert(day).inserted else { return false }
        UserDefaults.standard.set(reached.sorted(), forKey: "goalDays")
        return true
    }

    /// Swiped left while the answer was closed: it opens to be read, and whatever comes next goes on.
    private(set) var isMissed = false

    /// Swiping: up or right is 読めた, left is 読めなかった. Returns whether the card is answered and leaves.
    /// `tapped`: by a tap on that half, which must not be the second of a double tap.
    func swipe(_ known: Bool, tapped: Bool = false) -> Bool {
        if isMissed { return answer(false, .flick) }
        if isOpen || known { return answer(known, tapped ? .button : .flick) }
        guard card != nil, !isBusy, CACurrentMediaTime() - shownTick >= Self.shortestSwipe else { return false }
        reveal()
        isMissed = true
        return false
    }

    @discardableResult
    func answer(_ known: Bool, _ via: Event.Via = .button) -> Bool {
        // A closed card is answered only by a swipe up or right.
        guard let card, !isBusy, isOpen || (via == .flick && known), CACurrentMediaTime() - (via == .flick ? shownTick : revealTick ?? shownTick) >= (via == .flick ? Self.shortestSwipe : Self.shortest) else { return false }
        self.given = Given(known: known, turn: (self.given?.turn ?? 0) + 1)
        let given = Brain.Given(known: known, via: UIAccessibility.isVoiceOverRunning ? .voiceover : via, revealed: isOpen,
                                shownAt: (shownAt.timeIntervalSince1970 * 1000).rounded(),
                                revealMs: revealTick.map { (($0 - shownTick) * 1000).rounded() }, gradeMs: ((CACurrentMediaTime() - shownTick) * 1000).rounded())
        // The last measuring card has something to say first.
        if card.measuring != 1, let brain, let next = ahead[known], (0..<Self.freshFor).contains(Date().timeIntervalSince(aheadAt)) {
            speaker.stop()
            put(next)
            canGoBack = true
            queue { await $0.keep(card, given, next, brain) }
            return true
        }
        change(card.measuring == 1 ? { "測り終わりました。\n\($0.estimate)\n\($0.estimateRange)" } : nil) { [weak self] brain in
            let next = try await brain.answer(card.id, given, next: nil)
            if known, next != nil, let n = try? await brain.justLearned(card.wordID) { self?.gain = Gain(today: n, turn: (self?.gain?.turn ?? 0) + 1) }
            return next
        }
        return true
    }

    /// Stores an answer whose next card is already on the screen.
    private func keep(_ card: ShownCard, _ given: Brain.Given, _ next: ShownCard, _ brain: Brain) async {
        do {
            let real = try await brain.answer(card.id, given, next: next)
            if given.known, real != nil, let n = try? await brain.justLearned(card.wordID) { gain = Gain(today: n, turn: (gain?.turn ?? 0) + 1) }
            if real?.id == next.id { return await refresh(next.id) }
        } catch { message = "保存できませんでした。\n\(error)" }
        // Not stored, or another card follows: back to the one the log stands at.
        let current = await brain.start()
        put(current)
        await refresh(current.id)
    }

    func goBack() { change { try await $0.undo() } }

    /// The next 20 cards measure the level, whatever is due.
    func measure() { change { try await $0.measure(20) } }

    func reset() {
        change { [weak self] in
            let next = try await $0.reset()
            self?.forgetGoalDays()
            return next
        }
    }
    private func forgetGoalDays() { reached = []; for k in UserDefaults.standard.dictionaryRepresentation().keys where k.hasPrefix("chaptersTold") { UserDefaults.standard.removeObject(forKey: k) }; UserDefaults.standard.removeObject(forKey: "goalDays") }

    func hideWord() {
        guard let card else { return }
        change { try await $0.hide(card.id) }
    }

    func reportSentence() {
        guard let card, let sentence = card.sentence else { return }
        change { try await $0.report(sentence: sentence, word: card.word); return nil }
        message = "この文はもう出ません。"
    }

    func speak() {
        guard let card else { return }
        reveal()
        speaker.speak(card.reading)
    }

    /// One change of the log at a time; a tap during another one is ignored.
    /// `then`: what to say once it is done.
    private func change(_ then: ((AppModel) -> String)? = nil, _ body: @escaping (Brain) async throws -> ShownCard?) {
        guard let brain, !isBusy else { return }
        (isBusy, ahead) = (true, [:])
        speaker.stop()
        queue { app in
            var next: ShownCard?
            do { next = try await body(brain) } catch { app.message = "保存できませんでした。\n\(error)" }
            if let next { app.put(next) } else { app.isBusy = false }
            if let id = app.card?.id { await app.refresh(id) }
            if next != nil, let then { app.message = then(app) }
        }
    }

    /// Time away from the app does not count as thinking.
    func left() {
        leftAt = leftAt ?? CACurrentMediaTime()
        speaker.stop()
        queue { await $0.brain?.saveSnapshot() }
    }
    func cameBack() {
        guard let t = leftAt else { return }
        let away = CACurrentMediaTime() - t
        (shownTick, revealTick, leftAt) = (shownTick + away, revealTick.map { $0 + away }, nil)
        queue { await $0.count() } // a new day may have begun
    }

    func diary() async -> Brain.Diary? { try? await brain?.diary() }
    func forecast() async -> [Double] { await brain?.forecast() ?? [] }
    func intervals() async -> [Int] { await brain?.intervals() ?? [] }
    func progress() async -> Brain.Progress? { try? await brain?.progress() }

    /// Shown from the first card on; before any answer it is the guess for an average person.
    func kanji() async -> [Brain.Kanji] { await brain?.kanji() ?? [] }
    func books() async -> [Brain.Book] { await brain?.books() ?? [] }
    /// The novels in the app, in the order of the list: book-NAME.json.
    private static let novels = ["manen", "yojohan"]
    private static let firstNovel = "万延元年のフットボール"
    private var toldKey: String { "chaptersTold" + (follows == Self.firstNovel ? "" : "." + (follows ?? "")) }
    /// The title of the novel that new words come from first; nil for none.
    var follows: String? = UserDefaults.standard.string(forKey: "novel").map { $0.isEmpty ? nil : $0 } ?? (UserDefaults.standard.object(forKey: "followsNovel") as? Bool ?? true ? firstNovel : nil) {
        didSet {
            UserDefaults.standard.set(follows ?? "", forKey: "novel")
            let on = follows
            change { await $0.follow(on) }
        }
    }
    func wordMap() async -> [Brain.WordBlock] { await brain?.wordMap() ?? [] }
    func entry(_ word: Int) async -> Entry? { await brain?.entry(word) }
    var isEarly: Bool { (overview?.answers ?? 0) < Self.enough }

    func exportFile() async throws -> URL {
        guard let data = try await brain?.export() else { throw CocoaError(.fileNoSuchFile) }
        let url = FileManager.default.temporaryDirectory.appending(path: "yomeru-\(Date.now.formatted(.iso8601.year().month().day())).json")
        try data.write(to: url, options: .atomic)
        return url
    }

    func importFile(_ url: URL) async {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        guard let brain, !isBusy else { return }
        (isBusy, ahead) = (true, [:])
        await work?.value
        defer { isBusy = false }
        do {
            let (added, card) = try await brain.merge(Data(contentsOf: url))
            if added > 0 { put(card) }
            if let id = self.card?.id { queue { await $0.refresh(id) } }
            message = added > 0 ? "\(added)件読みこみました。" : "新しい記録はありませんでした。"
        } catch { message = "このファイルは読みこめません。" }
    }
}
