import Charts
import Engine
import SwiftUI

/// 学習: every answer by its kind, day by day, with the running total behind it (after Anki's page).
struct StudyChart: View {
    let diary: Brain.Diary
    @State private var span = Span.month
    @State private var chosen: Int?

    enum Span: String, CaseIterable {
        case month = "1か月", quarter = "3か月", year = "1年", all = "全期間"
        var days: Int? { switch self { case .month: 30; case .quarter: 90; case .year: 365; case .all: nil } }
    }

    /// From the bottom of a bar to its top, in the colours the cards have.
    private static let kinds: [(name: String, color: Color, count: (EventLog.Day) -> Int)] = [
        ("復習", .review, { $0.kept + $0.forgotten }), ("その日のくり返し", Color(Look.rgb(0x7CCBA0)), \.again),
        ("新しい言葉", .brand, \.met), ("測定", Color(Look.sun), \.measured)]

    var body: some View {
        let today = diary.today, used = today - (diary.days.keys.min() ?? today) + 1
        let n = span.days ?? max(7, used), size = max(1, (n + 44) / 45), count = (n + size - 1) / size
        // The last bar ends today; the first may hold fewer days.
        let ranges = (0..<count).map { k in let to = today - (count - 1 - k) * size; return max(to - size + 1, today - n + 1)...to }
        let sums = ranges.map { r in r.reduce(EventLog.Day()) { $0 + (diary.days[$1] ?? .init()) } }
        let all = sums.reduce(EventLog.Day(), +), shown = chosen.map { sums[$0] } ?? all
        let active = diary.days.count { $0.key > today - n && $0.key <= today && $0.value.cards > 0 }, possible = min(n, used)
        VStack(alignment: .leading, spacing: 16) {
            Choice(options: Span.allCases, name: \.rawValue, value: Binding { span } set: { (span, chosen) = ($0, nil) }) // at once: the other span may have fewer bars
            Text(chosen.map { Self.date(ranges[$0]) } ?? "答えた枚数").look(13).foregroundStyle(Color.muted)
            Histogram(bars: sums.map { d in Self.kinds.map { $0.count(d) } }, colors: Self.kinds.map(\.color), names: ranges.map(Self.date), ticks: Self.ticks(n).map { ago in
                (Double(count) - (Double(ago) + 0.5) / Double(size), ago == 0 ? "今日" : "\(ago)日前")
            }, chosen: $chosen)
            VStack(spacing: 8) {
                ForEach(Self.kinds.indices, id: \.self) { i in
                    HStack(spacing: 10) {
                        Self.kinds[i].color.frame(width: 12, height: 12).offset(y: -3)
                        Text(Self.kinds[i].name).foregroundStyle(Color.muted)
                        Spacer()
                        Text("\(Self.kinds[i].count(shown).formatted())枚")
                    }
                    .accessibilityElement(children: .combine)
                }
                row("合計", "\(shown.cards.formatted())枚")
            }
            .look(15)
            VStack(spacing: 8) {
                row("学習した日", "\(possible.formatted())日のうち\(active.formatted())日（\(Int((100 * Double(active) / Double(max(1, possible))).rounded()))%）")
                row("期間全体での平均", "\(Self.mean(all.cards, possible).formatted())枚 / 日")
                row("学習した日での平均", "\(Self.mean(all.cards, active).formatted())枚 / 日")
            }
            .look(15)
        }
    }

    private static func mean(_ n: Int, _ days: Int) -> Int { Int((Double(n) / Double(max(1, days))).rounded()) }

    private static func ticks(_ n: Int) -> [Int] {
        let step = n <= 7 ? 3 : n <= 30 ? 10 : n <= 90 ? 30 : max(1, Histogram.step(Double(n) / 4))
        return Array(stride(from: 0, to: n, by: step))
    }

    /// Days are numbered from 1970.
    private static func date(_ r: ClosedRange<Int>) -> String {
        func name(_ day: Int) -> String {
            var c = Calendar(identifier: .gregorian)
            c.timeZone = .gmt
            let d = c.dateComponents([.month, .day], from: Date(timeIntervalSince1970: Double(day) * 86_400))
            return "\(d.month!)月\(d.day!)日"
        }
        return r.count == 1 ? name(r.lowerBound) : "\(name(r.lowerBound))〜\(name(r.upperBound))"
    }
}

/// 復習間隔: the words in review by the days from their last review to the next.
struct IntervalChart: View {
    /// The shortest first.
    let days: [Int]
    @State private var span = Span.month
    @State private var chosen: Int?

    enum Span: String, CaseIterable { case month = "1か月", all = "全期間" }

    var body: some View {
        let last = span == .month ? 31 : max(7, days.last ?? 0), size = last / 45 + 1, count = last / size + 1
        let bars = days.reduce(into: [Int](repeating: 0, count: count)) { if $1 <= last { $0[$1 / size] += 1 } }
        let names = (0..<count).map { Self.name($0 * size, min(last, $0 * size + size - 1)) }
        let step = span == .month ? 10 : Histogram.step(Double(last) / 4), middle = (days[(days.count - 1) / 2] + days[days.count / 2] + 1) / 2
        VStack(alignment: .leading, spacing: 16) {
            Choice(options: Span.allCases, name: \.rawValue, value: Binding { span } set: { (span, chosen) = ($0, nil) }) // at once: the other span may have fewer bars
            Text(chosen.map { names[$0] + "　\(bars[$0].formatted())枚" } ?? "次の復習までの日数と枚数").look(13).foregroundStyle(Color.muted)
            Histogram(bars: bars.map { [$0] }, colors: [.review], names: names, ticks: stride(from: 0, through: last, by: step).map { ((Double($0) + 0.5) / Double(size), $0 == 0 ? "0" : "\($0)日") }, chosen: $chosen)
            VStack(spacing: 8) {
                row("中央値", Self.name(middle, middle))
                row("復習している言葉", "\(days.count.formatted())語")
            }
            .look(15)
        }
    }

    private static func name(_ a: Int, _ b: Int) -> String { b == 0 ? "その日のうち" : a == b ? "\(a)日" : "\(a)〜\(b)日" }
}

/// Stacked bars with the running total as a pale area behind them and a thin line over them. Left: cards a bar. Right: cards up to there.
struct Histogram: View {
    /// For each bar its parts, from the bottom.
    let bars: [[Int]], colors: [Color]
    /// Of each bar, for VoiceOver.
    let names: [String]
    /// Under the bars, where the first bar goes from 0 to 1.
    let ticks: [(at: Double, name: String)]
    @Binding var chosen: Int?

    private struct Piece: Identifiable { var id: Int, bar: Int, from: Int, to: Int, color: Color }

    var body: some View {
        let sums = bars.map { $0.reduce(0, +) }, total = sums.reduce(0, +)
        let left = Self.scale(sums.max() ?? 0), right = Self.scale(total), top = Double(left.last!), shrink = top / Double(right.last!)
        let run = sums.reduce(into: [0]) { $0.append($0.last! + $1) }
        let pieces = bars.enumerated().flatMap { b, parts in
            var from = 0
            return parts.enumerated().compactMap { i, n -> Piece? in
                defer { from += n }
                return n > 0 ? Piece(id: b * parts.count + i, bar: b, from: from, to: from + n, color: colors[i]) : nil
            }
        }
        Chart {
            ForEach(run.indices, id: \.self) { i in
                AreaMark(x: .value("", Double(i)), y: .value("これまでの合計", Double(run[i]) * shrink)).foregroundStyle(Color.ink.opacity(0.13)).accessibilityHidden(true)
            }
            ForEach(pieces) { p in
                RectangleMark(xStart: .value("", Double(p.bar) + 0.1), xEnd: .value("", Double(p.bar) + 0.9), yStart: .value("", Double(p.from)), yEnd: .value("枚数", Double(p.to)))
                    .foregroundStyle(p.color).opacity(chosen == nil || chosen == p.bar ? 1 : 0.4)
                    .accessibilityLabel(names[p.bar]).accessibilityValue("\(p.to - p.from)枚")
            }
            // Its edge over the bars, or tall bars would hide it.
            ForEach(run.indices, id: \.self) { i in
                LineMark(x: .value("", Double(i)), y: .value("これまでの合計", Double(run[i]) * shrink)).foregroundStyle(Color.ink.opacity(0.55)).lineStyle(StrokeStyle(lineWidth: 1)).accessibilityHidden(true)
            }
        }
        .chartXScale(domain: 0...Double(bars.count))
        .chartYScale(domain: 0...top)
        .chartXAxis(.hidden)
        .chartYAxis {
            AxisMarks(position: .leading, values: left.map(Double.init)) { v in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 1)).foregroundStyle(Color.line)
                AxisValueLabel { Text(left[v.index].formatted()).font(Look.font(12)).foregroundStyle(Color.muted) }
            }
            AxisMarks(position: .trailing, values: right.map { Double($0) * shrink }) { v in
                AxisValueLabel { Text(right[v.index].formatted()).font(Look.font(12)).foregroundStyle(Color.muted) }
            }
        }
        .chartOverlay { chart in
            GeometryReader { g in
                Color.clear.contentShape(.rect).onTapGesture { p in
                    guard let plot = chart.plotFrame, let x = chart.value(atX: p.x - g[plot].minX, as: Double.self), x >= 0, Int(x) < bars.count else { return }
                    chosen = chosen == Int(x) ? nil : Int(x)
                }
                // Each under the middle of its bar. The axis marks of Charts start there, and leave out the last one.
                if let plot = chart.plotFrame.map({ g[$0] }) {
                    ForEach(ticks.indices, id: \.self) { i in
                        Text(ticks[i].name).font(Look.font(12)).foregroundStyle(Color.muted).fixedSize()
                            .position(x: plot.minX + plot.width * ticks[i].at / Double(bars.count), y: plot.maxY + 14)
                    }
                    .accessibilityHidden(true)
                }
            }
        }
        .frame(height: 170)
        .padding(.bottom, 20)
    }

    /// The next of 1, 2, 5, 10, 20 and so on.
    static func step(_ x: Double) -> Int {
        var unit = 1
        while true {
            for k in [1, 2, 5] where Double(k * unit) >= x { return k * unit }
            unit *= 10
        }
    }
    /// Round numbers from 0 to at least `most`.
    private static func scale(_ most: Int) -> [Int] {
        let s = step(Double(max(1, most)) / 4)
        return Array(stride(from: 0, through: (max(1, most) + s - 1) / s * s, by: s))
    }
}

/// One of a few, side by side.
private struct Choice<T: Hashable>: View {
    let options: [T], name: (T) -> String
    @Binding var value: T
    var body: some View {
        HStack(spacing: Look.gap) {
            ForEach(options, id: \.self) { o in
                Button { value = o } label: {
                    Text(name(o)).look(14).lineLimit(1).minimumScaleFactor(0.7).foregroundStyle(o == value ? .black : Color.ink)
                        .frame(maxWidth: .infinity, minHeight: 36).background(o == value ? Color.brand : .line).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(o == value ? .isSelected : [])
            }
        }
    }
}

private func row(_ title: String, _ value: String) -> some View {
    HStack { Text(title).foregroundStyle(Color.muted); Spacer(); Text(value) }.accessibilityElement(children: .combine)
}
