import Engine
import SwiftUI

/// 統計: today, what the person can read, the last seven days, the next seven, and the calendar. Nothing to set or choose, and no explanations.
struct StatsSheet: View {
    let app: AppModel
    @State private var diary: Brain.Diary?
    @State private var progress: Brain.Progress?
    @State private var forecast: [Double] = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 44) {
                if let diary {
                    today(diary)
                    level(diary)
                    part("答えたカード") {
                        columns((diary.today - 6...diary.today).map { ($0 == diary.today ? "今日" : Self.weekday($0), diary.days[$0]?.cards ?? 0) }, bright: 6, .brand)
                    }
                    part("これからの復習の予想") {
                        let n = forecast.map { Int($0.rounded()) }
                        columns(n.indices.map { ($0 == 0 ? "明日" : Self.weekday(diary.today + 1 + $0), n[$0]) }, times: n.map { Double($0) * diary.pace }, bright: 0, .review)
                    }
                    part("カレンダー") { calendar(diary) }
                }
            }
            .monospacedDigit()
            .padding(24)
            .padding(.vertical, 16)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task { let ahead = await app.forecast(); (diary, progress, forecast) = (await app.diary(), await app.progress(), ahead) }
    }

    // MARK: Today

    private func today(_ d: Brain.Diary) -> some View {
        let left = d.due[0], done = d.now.kept + d.now.forgotten
        return VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 12) {
                if left == 0 { Check(progress: 1, width: 7).frame(width: 64, height: 64) } else { 
                    HStack(alignment: .firstTextBaseline) {
                        Text(left.formatted()).look(64, bold: true)
                        Spacer()
                        Text("約" + AppModel.time(d.secondsLeft)).look(28, bold: true)
                    }
                    .lineLimit(1).minimumScaleFactor(0.6)
                }
                bar(left == 0 ? 1 : Double(done) / Double(done + left), .review)
                HStack { Text(left == 0 ? "今日の復習は終わり" : "今日の復習の残り"); Spacer(); Text("\(done.formatted())枚すんだ") }.foregroundStyle(Color.muted)
            }
            .accessibilityElement(children: .combine)
            if app.goal > 0 { way("今日の目標", "\(d.now.cards.formatted()) / \(app.goal.formatted())枚", Double(d.now.cards) / Double(app.goal), app.reached.contains(d.today) ? .review : .brand) }
        }
    }

    // MARK: Level

    /// School years by the number of 常用漢字, as 漢検 counts them for its levels (kanken.or.jp, 2026-12-24).
    /// The last is 2,136 there; an estimate made of chances never gets quite that far.
    private static let years: [(name: String, kanji: Double)] = [
        ("小学1年", 80), ("小学2年", 240), ("小学3年", 440), ("小学4年", 642), ("小学5年", 835), ("小学6年", 1026),
        ("中学在学", 1339), ("中学卒業", 1623), ("高校在学", 1951), ("高校卒業", 2100)]

    private func level(_ d: Brain.Diary) -> some View {
        part("レベル") {
            if let p = progress {
                if app.isEarly {
                    line("漢字", "測定中")
                } else {
                    let next = Self.years.firstIndex { p.kanji < $0.kanji } ?? Self.years.count
                    line("漢字", next > 0 ? "\(Self.years[next - 1].name)くらい" : "小学1年より下")
                    if next < Self.years.count {
                        let from = next > 0 ? Self.years[next - 1].kanji : 0, to = Self.years[next].kanji, left = max(10, Int(((to - p.kanji) / 10).rounded()) * 10)
                        VStack(spacing: 8) {
                            bar((p.kanji - from) / (to - from), .brand)
                            HStack { Spacer(); Text("\(Self.years[next].name)まで約\(left.formatted())字").look(13).foregroundStyle(Color.muted) }
                        }
                    }
                }
            }
            line("読める言葉", app.estimate)
            if let p = progress { line("覚えた言葉", (p.today > 0 ? "今日 +\(p.today.formatted())　" : "") + "\(p.total.formatted())語") }
            let week = d.last(7)
            if week.kept + week.forgotten > 0 { line("復習で読めた割合", "\(Int((100 * Double(week.kept) / Double(week.kept + week.forgotten)).rounded()))%") }
        }
    }

    // MARK: Calendar

    /// One column a week, the present week last; the more cards, the brighter. Days that reached the goal are green.
    private func calendar(_ d: Brain.Diary) -> some View {
        let weeks = 18, first = d.today - (d.today + 4) % 7 - (weeks - 1) * 7 // day 0 was a Thursday; Sunday is 0
        return HStack(spacing: 3) {
            ForEach(0..<weeks, id: \.self) { w in
                VStack(spacing: 3) {
                    ForEach(0..<7, id: \.self) { r in
                        let day = first + w * 7 + r
                        (day > d.today ? Color.clear : shade(d.days[day]?.cards ?? 0, day)).aspectRatio(1, contentMode: .fit)
                            .overlay { if day == d.today { Rectangle().strokeBorder(Color.ink, lineWidth: 1) } }
                    }
                }
            }
        }
        .accessibilityElement().accessibilityLabel("答えた日、\(d.days.values.count { $0.cards > 0 })日")
    }

    private func shade(_ n: Int, _ day: Int) -> Color {
        if app.reached.contains(day) { return .review }
        if n == 0 { return Color(white: 0.13) }
        let full = Double(app.goal > 0 ? app.goal : 100)
        return .brand.mix(with: .black, by: [0.5, 0.35, 0.18, 0][min(3, Int(Double(n) / full * 4))])
    }

    // MARK: Pieces

    private func part(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 16) { Text(title).mark().accessibilityAddTraits(.isHeader); content() }
    }

    /// Seven days side by side, each with its number, and for days to come about how long they will take; one stands out.
    private func columns(_ days: [(name: String, n: Int)], times: [Double]? = nil, bright: Int, _ color: Color) -> some View {
        let most = Double(max(1, days.map(\.n).max() ?? 1))
        return HStack(alignment: .bottom, spacing: Look.gap) {
            ForEach(days.indices, id: \.self) { i in
                VStack(spacing: 6) {
                    Text(days[i].n.formatted()).look(13).lineLimit(1).minimumScaleFactor(0.6)
                    (i == bright ? color : color.mix(with: .black, by: 0.45)).frame(height: max(2, 80 * Double(days[i].n) / most))
                    Text(days[i].name).look(13)
                    if let times { Text(days[i].n > 0 ? AppModel.time(times[i]) : "なし").look(13).lineLimit(1).minimumScaleFactor(0.6) }
                }
                .foregroundStyle(i == bright ? Color.ink : .muted)
                .frame(maxWidth: .infinity)
                .accessibilityElement().accessibilityLabel("\(days[i].name)、\(days[i].n)枚" + (times.map { days[i].n > 0 ? "、約" + AppModel.time($0[i]) : "" } ?? ""))
            }
        }
    }

    private func line(_ title: String, _ value: String) -> some View {
        HStack { Text(title).foregroundStyle(Color.muted); Spacer(); Text(value) }.accessibilityElement(children: .combine)
    }

    private func bar(_ share: Double, _ color: Color) -> some View {
        Color.line.frame(height: 6).overlay(alignment: .leading) { color.scaleEffect(x: min(1, max(0, share)), anchor: .leading) }.accessibilityHidden(true)
    }

    private func way(_ title: String, _ value: String, _ share: Double, _ color: Color) -> some View {
        VStack(spacing: 8) { line(title, value); bar(share, color) }
    }

    private static func weekday(_ day: Int) -> String { ["日", "月", "火", "水", "木", "金", "土"][((day + 4) % 7 + 7) % 7] }
}

/// Cards a day, or none. In 設定.
struct GoalPicker: View {
    @Bindable var app: AppModel
    var body: some View {
        Picker(selection: $app.goal) {
            Text("なし").tag(0)
            ForEach([10, 20, 30, 50, 75, 100, 150, 200, 300, 500], id: \.self) { Text("\($0)枚").tag($0) }
        } label: { Label("1日の目標", systemImage: "target") }
    }
}

/// A green check that draws itself.
struct Check: View, Animatable {
    var progress: Double, width: Double
    var animatableData: Double { get { progress } set { progress = newValue } }

    var body: some View {
        GeometryReader { g in
            let s = min(g.size.width, g.size.height)
            Circle().fill(Color.review).scaleEffect(min(1, progress * 2))
            Path { p in
                p.move(to: CGPoint(x: s * 0.28, y: s * 0.52))
                p.addLine(to: CGPoint(x: s * 0.44, y: s * 0.68))
                p.addLine(to: CGPoint(x: s * 0.73, y: s * 0.35))
            }
            .trim(from: 0, to: max(0, progress * 2 - 1))
            .stroke(Color.ink, style: StrokeStyle(lineWidth: width, lineCap: .square, lineJoin: .miter))
        }
    }
}

/// The reward for the day's goal: the check, once, over the next card. It takes no touch, so nobody has to wait for it.
struct GoalSign: View {
    let app: AppModel
    @State private var drawn = 0.0
    @State private var strength = 0.0

    var body: some View {
        VStack(spacing: 20) {
            Check(progress: drawn, width: 9).frame(width: 112, height: 112)
            Text("今日の\(app.goal)枚、達成！").look(20, bold: true)
        }
        .padding(36).background(.black.opacity(0.85))
        .opacity(strength)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: app.goalTurn) {
            (drawn, strength) = (0, 1)
            withAnimation(.easeOut(duration: 0.6)) { drawn = 1 }
            withAnimation(.easeIn(duration: 0.4).delay(1.8)) { strength = 0 }
            AccessibilityNotification.Announcement("今日の目標を達成しました").post()
        }
    }
}

/// Brain rot: the reviews left today, in a ring that closes when none is.
struct ReviewRing: View {
    let app: AppModel
    var body: some View {
        let share = app.toReview == 0 ? 1 : Double(app.reviewed) / Double(app.reviewed + app.toReview)
        ZStack {
            Circle().stroke(.black.opacity(0.22), lineWidth: 5)
            Circle().trim(from: 0, to: share).stroke(.black, lineWidth: 5).rotationEffect(.degrees(-90)).animation(.easeOut(duration: 0.35), value: share)
            Text("\(app.toReview)").font(Look.font(17, bold: true)).monospacedDigit().offset(y: 2).minimumScaleFactor(0.5).padding(7)
        }
        .lineLimit(1).frame(width: 50, height: 50).padding(7)
        .overlay(alignment: .bottom) { if let t = app.timeLeft { Text(t).font(Look.font(13, bold: true)).monospacedDigit().fixedSize().offset(y: 14) } }
        .padding(.bottom, app.timeLeft == nil ? 0 : 14).contentShape(.rect)
        .accessibilityElement().accessibilityLabel("今日の復習、残り\(app.toReview)枚" + (app.timeLeft.map { "、\($0)" } ?? ""))
    }
}

/// Brain rot: the day's goal is a page of the feed. A swipe up or a tap goes on.
struct GoalPage: View {
    let app: AppModel, leave: () -> Void
    @State private var drawn = 0.0
    @State private var drag = 0.0

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            ZStack {
                Circle().fill(.white)
                Tick().trim(from: 0, to: drawn).stroke(Color(Look.forest), style: StrokeStyle(lineWidth: 13, lineCap: .square, lineJoin: .miter))
            }
            .frame(width: 150, height: 150)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(app.goal)").look(96, bold: true)
                Text("枚").look(26, bold: true)
            }
            .lineLimit(1).minimumScaleFactor(0.6)
            Text("今日の目標、達成！").look(22, bold: true)
            HStack(spacing: Look.gap) {
                ForEach(app.day - 6...app.day, id: \.self) { d in
                    VStack(spacing: 8) {
                        Rectangle().fill(app.reached.contains(d) ? .white : .clear).overlay { Rectangle().strokeBorder(.white) }.frame(height: 40)
                        Text(d == app.day ? "今日" : String(Array("日月火水木金土")[(d + 4) % 7])).look(13) // day 0 was a Thursday
                    }
                }
            }
            Text("上にスワイプで、つづける").look(16)
        }
        .foregroundStyle(.white)
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(Color(Look.forest))
        .contentShape(.rect)
        .offset(y: drag)
        .onTapGesture { leave() }
        .gesture(DragGesture(minimumDistance: 12, coordinateSpace: .global)
            .onChanged { drag = min(0, $0.translation.height) }
            .onEnded { g in
                if -g.translation.height > 60 || -g.predictedEndTranslation.height > 200 { leave() } else { withAnimation(.easeOut(duration: 0.15)) { drag = 0 } }
            })
        .onAppear { withAnimation(.easeOut(duration: 0.4).delay(0.3)) { drawn = 1 } }
    }

    private nonisolated struct Tick: Shape {
        func path(in r: CGRect) -> Path {
            Path { p in
                p.move(to: CGPoint(x: r.width * 0.28, y: r.height * 0.52))
                p.addLine(to: CGPoint(x: r.width * 0.44, y: r.height * 0.68))
                p.addLine(to: CGPoint(x: r.width * 0.73, y: r.height * 0.35))
            }
        }
    }
}
