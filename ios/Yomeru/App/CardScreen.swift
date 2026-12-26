import Engine
import SwiftUI
import UniformTypeIdentifiers

/// The whole app: a sentence and its answer, one colour a card, swiped as in TikTok.
struct CardScreen: View {
    @Bindable var app: AppModel
    @State private var isImporting = false
    @State private var showsCredits = false
    @State private var showsStats = false
    @State private var asksReset = false
    @State private var showsKanji = false
    @State private var showsWords = false
    @State private var showsBook = false
    @State private var width: CGFloat = 0
    @State private var height: CGFloat = 0
    /// The card fills the screen, and its text keeps clear of these.
    @State private var insets = EdgeInsets()
    @State private var showsGoal = false
    /// The person's own text size, on top of the phone's setting.
    @AppStorage("textScale") private var scale = 1.0
    @AppStorage("showsSources") private var showsSources = false
    @AppStorage("vibrates") private var vibrates = true
    @AppStorage("chimes") private var chimes = true
    @AppStorage(Accent.key) private var accent = Accent.blue
    @State private var chime = Chime()
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var drag = CGSize.zero
    /// The end of the text is on the screen; before that a swipe up scrolls.
    @State private var atEnd = true
    /// The start of the text is on the screen; before that a swipe down scrolls.
    @State private var atStart = true
    /// How the touch began. Text that is being selected keeps the card still.
    @State private var began: (atEnd: Bool, atStart: Bool, selecting: Bool)?
    /// One card as it is drawn. The one being left keeps its look while it glides out with the next one right behind it.
    private struct Page { let card: ShownCard, isOpen: Bool, waits: String? }
    @State private var old: Page?
    /// Where the old card goes: one whole screen up, left, or down for 戻る.
    @State private var turn = CGSize.zero
    @State private var landed = false
    private static let scales = [0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2]

    var body: some View {
        VStack(spacing: 0) {
            Group {
                if let failure = app.failure {
                    ContentUnavailableView("開けませんでした", systemImage: "exclamationmark.triangle", description: Text(failure))
                } else if let card = app.card {
                    ZStack {
                        if let old { page(old).allowsHitTesting(false).accessibilityHidden(true) }
                        if old?.card.id != card.id {
                            page(Page(card: card, isOpen: app.isOpen, waits: waits))
                                .scrollBounceBehavior(.basedOnSize)
                                .onScrollGeometryChange(for: Bool.self) { $0.visibleRect.maxY >= $0.contentSize.height + $0.contentInsets.bottom - 2 } action: { atEnd = $1 }
                                .onScrollGeometryChange(for: Bool.self) { $0.visibleRect.minY <= 2 - $0.contentInsets.top } action: { atStart = $1 }
                                .onTapGesture { tap(at: $0.x) }
                                .environment(\.onTextTap, TapAction { tap(at: $0) })
                                .simultaneousGesture(swipe) // up or right is 読めた, left is 読めなかった, down is 戻る
                                .offset(old == nil ? .zero : CGSize(width: -turn.width, height: -turn.height))
                        }
                    }
                    .geometryGroup() // a card that arrives in mid-glide joins the glide
                    .offset(drag)
                    .onGeometryChange(for: CGSize.self) { $0.size } action: { (width, height) = ($0.width, $0.height) }
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .ignoresSafeArea()
            .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { insets = $0 }
            .overlay(alignment: .bottomTrailing) { if app.card != nil { rail } }
            .overlay(alignment: .bottom) { if app.card != nil { if voiceOver { buttons } else { hints } } }
            .overlay(alignment: .bottom) { AnswerSign(given: app.given).frame(height: 40) }
            .overlay(alignment: .bottom) { GainSign(gain: app.gain).padding(.bottom, 48) }
            .overlay { if showsGoal { GoalPage(app: app, leave: leaveGoal).transition(.move(edge: .bottom)) } }
            .onChange(of: app.card?.id) { if old != nil, landed { finish() } }
            .onChange(of: app.message) { if app.message != nil { finish() } }
        }
        .background(app.card.map(ground) ?? .black)
        .tint(.primary)
        .preferredColorScheme(app.card == nil || showsGoal ? .dark : .light)
        .task { await chime.prepare() }
        .sensoryFeedback(.impact(weight: .light), trigger: app.given) { _, given in vibrates && given != nil }
        .sensoryFeedback(.success, trigger: app.goalTurn) { _, _ in vibrates }
        .onChange(of: app.goalTurn) {
            sound(.goal)
            app.left() // the page is no thinking time
            withAnimation(.easeOut(duration: 0.35)) { showsGoal = true }
        }
        .fileImporter(isPresented: $isImporting, allowedContentTypes: [.json]) { if case .success(let url) = $0 { Task { await app.importFile(url) } } }
        .sheet(isPresented: $showsCredits) { Credits().sheetLook() }
        .alert("最初からやり直しますか。", isPresented: $asksReset) {
            Button("記録を消して、やり直す", role: .destructive) { app.reset() }
            Button("やめる", role: .cancel) {}
        } message: {
            Text("今までの記録がすべて消えます。元にはもどせません。残したいときは、先に「記録を書き出す」を使ってください。")
        }
        .sheet(isPresented: $showsWords) { WordSheet(app: app).sheetLook() }
        .sheet(isPresented: $showsBook) { BookSheet(app: app).sheetLook() }
        .sheet(isPresented: $showsKanji) { KanjiSheet(app: app).sheetLook() }
        .sheet(isPresented: $showsStats) { StatsSheet(app: app).sheetLook().presentationDetents([.fraction(0.66), .large]) }
        .alert(app.message ?? "", isPresented: Binding(get: { app.message != nil }, set: { if !$0 { app.message = nil } })) { Button("OK") {} }
    }

    /// A tap opens the answer; then the left half of the screen is 読めなかった and the right half 読めた, as the signs at the bottom say.
    private func tap(at x: CGFloat) {
        if TextSelection.end() { return } // this tap only lets go of the selected text
        if !app.isOpen { app.reveal() } else if app.isMissed { leave(false) } else { leave(x >= width / 2) }
    }

    private func leaveGoal() {
        app.cameBack()
        withAnimation(.easeOut(duration: 0.3)) { showsGoal = false } completion: {}
    }

    private func ground(_ card: ShownCard) -> Color { Color(card.isMeasure ? Look.sun : card.isNew ? accent.color : Look.leaf) }

    private func page(_ p: Page) -> some View {
        ScrollView {
            CardText(card: p.card, isOpen: p.isOpen, helpsReading: app.helpsReading, showsSources: showsSources, scale: scale, height: max(0, height - insets.top - insets.bottom - 48), waits: p.waits)
                .padding(24)
        }
        .safeAreaPadding(insets)
        .background(ground(p.card))
        .id(p.card.id)
        .transition(.identity)
        .contentShape(.rect)
    }

    private var swipe: some Gesture {
        DragGesture(minimumDistance: 12, coordinateSpace: .global) // the card itself moves with the finger
            .onChanged { g in
                if old != nil { finish() } // the next touch never waits for the glide
                let start = began ?? (atEnd, atStart, false), t = g.translation
                began = (start.atEnd, start.atStart, start.selecting || TextSelection.isActive)
                if began?.selecting == true { drag = .zero; return }
                if abs(t.width) > abs(t.height) { drag = CGSize(width: t.width, height: 0) }
                else if t.height < 0 ? start.atEnd : start.atStart && app.canGoBack { drag = CGSize(width: 0, height: t.height) }
                else { drag = .zero }
            }
            .onEnded { g in
                let t = g.translation, end = g.predictedEndTranslation, start = began ?? (atEnd, atStart, TextSelection.isActive)
                began = nil
                if start.selecting { return settle() }
                if -t.width > abs(t.height), -t.width > 60 || -end.width > 200 { leave(false, to: CGSize(width: -width, height: 0), speed: -g.velocity.width) }
                else if t.width > abs(t.height), t.width > 60 || end.width > 200 { leave(true, to: CGSize(width: width, height: 0), speed: g.velocity.width) }
                else if -t.height > abs(t.width), start.atEnd, -t.height > 60 || -end.height > 200 { leave(true, to: CGSize(width: 0, height: -height), speed: -g.velocity.height) }
                else if t.height > abs(t.width), start.atStart, app.canGoBack, t.height > 60 || end.height > 200 { goBack(speed: g.velocity.height) }
                else { settle() }
            }
    }

    /// Only a swipe glides: after a tap (`end` is nil) the next card is simply there.
    private func leave(_ known: Bool, to end: CGSize? = nil, speed: CGFloat = 0) {
        guard let card = app.card else { return }
        let page = Page(card: card, isOpen: app.isOpen, waits: waits), wasMissed = app.isMissed
        guard app.swipe(known, tapped: end == nil) else {
            if app.isMissed, !page.isOpen { sound(.missed) } // opened to be read: this was the answer
            return settle()
        }
        if !(page.isOpen && wasMissed) { sound(known ? .known : .missed) }
        if let end { glide(page, to: end, speed: speed) }
    }

    /// Both cards move as one strip, on from the speed of the finger. Also with Reduce Motion: the person chose to swipe.
    private func glide(_ page: Page, to end: CGSize, speed: CGFloat = 0) {
        (old, turn, landed) = (page, end, false)
        let way = max(1, abs(end.width - drag.width) + abs(end.height - drag.height)), id = page.card.id
        withAnimation(.interpolatingSpring(duration: 0.35, bounce: 0, initialVelocity: min(30, max(0, speed / way)))) { drag = end } completion: {
            guard old?.card.id == id else { return }
            if app.card?.id != id { return finish() }
            landed = true // the next card is not there yet
            Task { try? await Task.sleep(for: .seconds(1)); if old?.card.id == id { finish() } }
        }
    }

    private func finish() {
        var now = Transaction()
        now.disablesAnimations = true
        withTransaction(now) { (old, drag, turn, landed) = (nil, .zero, .zero, false) }
    }

    private func sound(_ s: Chime.Sound) { if chimes { Task { [chime] in await chime.play(s) } } }

    /// 戻る: a swipe down as in TikTok, which glides, or the button for VoiceOver.
    private func goBack(speed: CGFloat? = nil) {
        guard let card = app.card else { return }
        sound(.back)
        if let speed { glide(Page(card: card, isOpen: app.isOpen, waits: waits), to: CGSize(width: 0, height: height), speed: speed) }
        app.goBack()
    }

    private func settle() { withAnimation(.easeOut(duration: 0.15)) { drag = .zero } }

    /// The whole area takes the touch, not only the drawn icon: the frame has to be inside the label of the button.
    private func icon(_ title: String, _ image: String) -> some View {
        Label(title, systemImage: image).labelStyle(.iconOnly).frame(width: 64, height: 56).contentShape(.rect)
    }

    /// Today's ring and the menu, at the right as in TikTok.
    private var rail: some View {
        VStack(spacing: 4) {
            ReviewRing(app: app)
            menu
        }
        .font(.system(size: 24, weight: .bold))
        .foregroundStyle(.black)
        .padding(.trailing, 4).padding(.bottom, 40)
    }

    private var hints: some View {
        HStack {
            if app.isMissed {
                Spacer(); Text("スワイプで次へ"); Spacer()
            } else {
                Text("← 読めなかった")
                Spacer()
                MiddleHint(given: app.given).opacity(app.isOpen ? 0 : 1)
                Spacer()
                Text("↑→ 読めた")
            }
        }
        .look(14).foregroundStyle(.black).lineLimit(1)
        .padding(.horizontal, 24).padding(.bottom, 12)
        .allowsHitTesting(false).accessibilityHidden(true)
    }

    /// VoiceOver keeps the swipes for itself.
    private var buttons: some View {
        HStack {
            if app.canGoBack { Button("戻る") { goBack() } }
            Spacer()
            if app.isMissed { Button("次へ") { leave(false) } }
            else if app.isOpen { Button("読めなかった") { leave(false) }; Button("読めた") { leave(true) } }
            else { Button("答えを見る") { app.reveal() } }
        }
        .buttonStyle(.plain).look(16, bold: true).foregroundStyle(.black).lineLimit(1)
        .padding(.horizontal, 24).padding(.bottom, 12)
    }

    /// When the word comes back after each swipe.
    private var waits: String? {
        guard showsSources, app.isOpen, let w = app.waits else { return nil }
        return app.isMissed ? w.missed : "← \(w.missed)　　↑ \(w.known)"
    }

    /// The next size is looked up at the tap: the open menu may still show the state before the last one.
    private func sizeButton(_ title: String, _ image: String, _ next: @escaping (Double) -> Double?) -> some View {
        Button(title, systemImage: image) { if let n = next(scale) { scale = n } }.disabled(next(scale) == nil)
    }

    private var menu: some View {
        Menu {
            Section(app.estimate + (app.estimateRange.isEmpty ? "" : "（\(app.estimateRange)）")) {
                ControlGroup {
                    Button("統計", systemImage: "chart.bar") { showsStats = true }
                    Button("言葉", systemImage: "square.grid.3x3") { showsWords = true }
                    Button("漢字", systemImage: "character.book.closed") { showsKanji = true }
                }
                Button("読みたい本", systemImage: "book") { showsBook = true }
                Button("20枚で測り直す", systemImage: "gauge.with.needle") { app.measure() }
            }
            Section("このカード") {
                Button("言葉を聞く", systemImage: "speaker.wave.2") { app.speak() }
                Button("言葉を出さない", systemImage: "eye.slash") { app.hideWord() }
                Button("文を出さない", systemImage: "text.badge.xmark") { app.reportSentence() }.disabled(app.card?.sentence == nil)
            }
            Section {
                Menu("設定", systemImage: "gearshape") {
                    ControlGroup {
                        sizeButton("文字を小さく", "textformat.size.smaller", { now in Self.scales.last { $0 < now } })
                        sizeButton("文字を大きく", "textformat.size.larger", { now in Self.scales.first { $0 > now } })
                    }
                    .menuActionDismissBehavior(.disabled) // stays open, to tap more than once
                    GoalPicker(app: app).pickerStyle(.menu)
                    Picker(selection: $accent) {
                        ForEach(Accent.allCases, id: \.self) { a in Label { Text(a.rawValue) } icon: { a.swatch }.tag(a) }
                    } label: { Label("メインの色", systemImage: "paintpalette") }
                    .pickerStyle(.menu)
                    Toggle("スワイプの音", systemImage: "speaker.wave.1", isOn: $chimes)
                    Toggle("振動", systemImage: "iphone.radiowaves.left.and.right", isOn: $vibrates)
                    Toggle("詳しい情報", systemImage: "info.circle", isOn: $showsSources)
                }
                Menu("データ", systemImage: "tray") {
                    ShareLink("記録を書き出す", item: ProgressFile(app: app), preview: SharePreview("Yomeruの記録"))
                    Button("記録を読みこむ", systemImage: "square.and.arrow.down") { isImporting = true }
                    Button("最初からやり直す", systemImage: "arrow.counterclockwise", role: .destructive) { asksReset = true }
                    Divider()
                    Button("辞書と文の出典", systemImage: "text.quote") { showsCredits = true }
                }
            }
        } label: {
            icon("その他", "ellipsis")
        }
    }
}

/// A missed word was read on a later day: how many of these there are today, for a moment. It never holds up the next card.
private extension ShownCard {
    /// What is written over a card. A review has nothing (the user, 2026-12-24); the blank line keeps its sentence in place.
    var isMeasure: Bool { proposal.purpose == .level }
    var label: String? { measuring.map { "測定　あと\($0)枚" } ?? (isMeasure ? "測定" : isNew ? "新しい言葉" + (chapter.map { "　\($0.index + 1)章 あと\($0.left.formatted())語" } ?? "") : nil) }
}

private struct GainSign: View {
    let gain: AppModel.Gain?
    @State private var strength = 0.0

    var body: some View {
        Text("覚えた　今日\(gain?.today ?? 0)語").look(14).monospacedDigit().foregroundStyle(Color(Look.leaf))
            .padding(.horizontal, 12).padding(.vertical, 6).background(.black)
            .opacity(strength)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .onChange(of: gain) {
                strength = 1
                withAnimation(.easeIn(duration: 0.4).delay(1.2)) { strength = 0 }
            }
    }
}

/// What was answered: half of the bar at the bottom fills up, the right half green for 読めた, the left half red for 読めなかった, gone after 0.8 seconds. It never holds up the next card.
private struct AnswerSign: View {
    let given: AppModel.Given?
    @State private var strength = 0.0

    var body: some View {
        let isKnown = given?.known == true
        HStack(spacing: 0) {
            if isKnown { Color.clear }
            Color.clear
                .overlay(alignment: isKnown ? .trailing : .leading) {
                    // it covers the hints, so it says them again
                    Text(isKnown ? "↑→ 読めた" : "← 読めなかった").look(14, bold: true).foregroundStyle(.white).lineLimit(1).padding(.horizontal, 24)
                }
                .background(isKnown ? Color(Look.forest) : .missed, ignoresSafeAreaEdges: .bottom)
            if !isKnown { Color.clear }
        }
        .opacity(strength)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: given) {
            guard given != nil else { return }
            strength = 1
            withAnimation(.easeIn(duration: 0.35).delay(0.45)) { strength = 0 }
        }
    }
}

/// Away while `AnswerSign` would cover half of it.
private struct MiddleHint: View {
    let given: AppModel.Given?
    @State private var strength = 1.0

    var body: some View {
        Text("タップで答え").opacity(strength).onChange(of: given) {
            guard given != nil else { return }
            strength = 0
            withAnimation(.easeIn(duration: 0.2).delay(0.75)) { strength = 1 }
        }
    }
}

private struct CardText: View {
    let card: ShownCard, isOpen: Bool, helpsReading: Bool, showsSources: Bool, scale: Double
    /// The height to fill.
    let height: CGFloat, waits: String?
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .footnote) private var creditSize = 13.0

    /// One colour, black type, the word in a black box that turns white with the answer.
    var body: some View {
        VStack(spacing: 48) {
            Text(card.label ?? " ").accessibilityHidden(card.label == nil).font(Look.font((creditSize + 2) * scale, bold: true))
            sentence(JapaneseText(card.pieces, size: 32 * scale, relativeTo: .title1, bold: true, color: .black, targetColor: isOpen ? .black : .white, centered: true, box: isOpen ? .white : .black, typeSize: typeSize))
            if isOpen {
                VStack(spacing: 32) {
                    answer(JapaneseText(spelled, size: 24 * scale, relativeTo: .title2, bold: true, color: .black, centered: true, typeSize: typeSize))
                    if let meaning { JapaneseText(meaning, size: 19.5 * scale, color: .black, centered: true, typeSize: typeSize) }
                    others.padding(.top, -12)
                }
                if showsSources { details }
                if let waits { Text(waits).font(Look.font((creditSize + 1) * scale)).monospacedDigit() }
            }
        }
        .foregroundStyle(.black)
        .padding(.top, height * 0.1).padding(.bottom, 150) // clear of the ring and the hints
        .frame(maxWidth: .infinity, minHeight: height, alignment: .top)
    }

    private var spelled: [Piece] { [Piece(text: card.spelling == card.reading ? card.reading : "\(card.spelling)　\(card.reading)", ruby: "")] }
    private var meaning: [Piece]? { card.definitions.first?.furi.map { Piece(text: $0.text, ruby: helpsReading ? $0.reading : "") } }

    /// The other meanings of the entry, each on its own.
    @ViewBuilder private var others: some View {
        if !card.more.isEmpty {
            VStack(spacing: 8) {
                ForEach(card.more, id: \.self) { JapaneseText([Piece(text: $0, ruby: "")], size: 16 * scale, color: .black, centered: true, typeSize: typeSize) }
            }
        }
    }

    private func sentence(_ text: JapaneseText) -> some View {
        text.accessibilityElement()
            .accessibilityLabel(card.pieces.map(\.text).joined())
            .accessibilityValue("しるしの言葉: \(card.pieces.filter(\.target).map(\.text).joined())")
            .accessibilityIdentifier("sentence")
    }
    private func answer(_ text: JapaneseText) -> some View { text.accessibilityIdentifier("reading") }

    /// 詳しい情報: about the word, about the person and the word, and where the texts are from.
    private var details: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 6) {
            ForEach(rows.filter { !$0.value.isEmpty }, id: \.name) { r in
                GridRow {
                    Text(r.name).fixedSize()
                    Text(r.value)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .font(Look.font(creditSize * scale)).monospacedDigit()
    }

    private var rows: [(name: String, value: String)] {
        let f = card.facts, chance = "\(Int((card.proposal.p * 100).rounded()))%", purpose = card.proposal.purpose
        let origin = ["wago": "和語", "kango": "漢語", "gairaigo": "外来語", "mixed": "混種語"][f.origin] ?? ""
        return [
            ("頻度", "\(Self.rank(f.rank))位、\(Self.once(f.share))"),
            ("種類", [origin, f.pos].filter { !$0.isEmpty }.joined(separator: "・")),
            ("予想", (purpose == .review ? "覚えている確率 " : "読める確率 ") + chance),
            ("記録", f.answers == 0 ? "はじめて" : "\(f.answers)回中\(f.right)回読めた" + (f.last.map { "、前回は\(Self.ago($0))" } ?? "")),
            ("理由", purpose == .level ? "語彙の測定" : purpose == .review ? "復習" : "よく使い、まだ知らないかもしれない"),
            ("文", card.credit),
            ("意味", card.definitions.first?.source ?? ""),
        ]
    }

    /// Exact among the common words; further down the counts behind it are too small for that.
    private static func rank(_ n: Int) -> String { n < 10_000 ? n.formatted() : "約" + (Int((Double(n) / 100).rounded()) * 100).formatted() }

    /// How often the word stands in ordinary text.
    private static func once(_ share: Double) -> String {
        guard share >= 1e-8 else { return "1億語に1回より少ない" }
        let n = 1 / share, digits = pow(10, (log10(n)).rounded(.down) - 1), m = (n / digits).rounded() * digits
        return "約" + (m < 10_000 ? Int(m).formatted() : (m / 10_000).formatted(.number.precision(.fractionLength(0...1))) + "万") + "語に1回"
    }

    private static func ago(_ ts: Double) -> String {
        let m = max(0, (Date().timeIntervalSince1970 * 1000 - ts) / 60_000)
        return m < 1 ? "さっき" : m < 60 ? "\(Int(m))分前" : m < 1440 ? "\(Int(m / 60))時間前" : "\(Int(m / 1440))日前"
    }
}

private struct ProgressFile: Transferable {
    let app: AppModel
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .json) { SentTransferredFile(try await $0.app.exportFile()) }
    }
}

private struct Credits: View {
    var body: some View {
        ScrollView {
            Text("""
            JMdict / KANJIDIC2: Electronic Dictionary Research and Development Group (EDRDG), CC BY-SA 4.0, edrdg.org/edrdg/licence.html

            wordfreq: Robyn Speer, CC BY-SA 4.0, github.com/rspeer/wordfreq

            日本語ワードネット: Japanese Wordnet © 2009–2011 NICT, 2012–2015 Francis Bond and 2016–2024 Francis Bond, Takayuki Kuribayashi, bond-lab.github.io/wnja

            ウィクショナリー日本語版: CC BY-SA 4.0, ja.wiktionary.org

            Tatoeba: CC BY 2.0 FR, tatoeba.org

            OpenSubtitles、TED2020: OPUS, opus.nlpl.eu

            Wikipedia日本語版: CC BY-SA 4.0, ja.wikipedia.org

            FineWeb2 Edu Japanese: huggingface.co/datasets/hotchpotch/fineweb-2-edu-japanese

            FSRS: Open Spaced Repetition

            辞書: 例解学習国語辞典 第十二版、三省堂国語辞典 第八版、新明解国語辞典 第八版、明鏡国語辞典 第二版、大辞林 第四版

            言葉のむずかしさ: 日本語教育語彙表

            本とカード: 文の下に名前があります。Kaishi 1.5k、eggrolls JLPT10k

            このアプリは自分だけで使うためのものです。
            """)
            .look(14)
            .foregroundStyle(Color.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
        }
    }
}
