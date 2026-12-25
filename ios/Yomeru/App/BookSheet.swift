import Engine
import SwiftUI

/// The novel the person is getting ready for: chapter by chapter, how many of its words they have seen or know, and how many are still to come.
struct BookSheet: View {
    @Bindable var app: AppModel
    @State private var title = ""
    @State private var chapters: [Brain.Chapter] = []
    @State private var chosen: Brain.Chapter?
    @State private var readable = 0.0
    @State private var marks: [Brain.Mark] = []

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                Text(title).mark()
                if let chosen {
                    Button { self.chosen = nil } label: {
                        HStack(spacing: 6) { Image(systemName: "chevron.left"); Text(chosen.title).lineLimit(1) }.frame(minHeight: 32).contentShape(.rect)
                    }
                    .buttonStyle(.plain).look(15)
                } else {
                    Toggle("この本の言葉を先に出す", isOn: $app.follows).tint(.brand).look(15)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
            if let chosen {
                WordList(app: app, block: chosen.block).id(chosen.id)
            } else if chapters.isEmpty {
                ProgressView().frame(maxHeight: .infinity)
            } else {
                ScrollView {
                    VStack(spacing: 24) {
                        reading.padding(.bottom, 8)
                        progress("本全体", chapters.reduce(0) { $0 + $1.block.words.count }, chapters.reduce(0) { $0 + $1.left }).accessibilityElement(children: .combine).padding(.bottom, 16)
                        ForEach(chapters) { row($0) }
                    }
                    .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 32)
                }
            }
        }
        .monospacedDigit()
        .padding(.top, 12)
        .task { if let n = await app.novel() { (title, chapters, readable, marks) = (n.title, n.chapters, n.readable, n.marks) } }
    }

    private func row(_ c: Brain.Chapter) -> some View {
        Button { chosen = c } label: { progress(c.title, c.block.words.count, c.left, c.readable).contentShape(.rect) }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
    }

    /// How much of the running text the person can read now, and how many words it takes to the next marks, as on jpdb.io.
    private var reading: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(Self.percent(readable)).look(48, bold: true)
                Text("いま読める割合").foregroundStyle(Color.muted)
            }
            .accessibilityElement(children: .combine)
            ForEach(marks, id: \.share) { m in
                HStack {
                    Text("\(Int((m.share * 100).rounded()))%").foregroundStyle(m.words == 0 ? Color.review : .ink)
                    Spacer()
                    if m.words == 0 { Image(systemName: "checkmark").foregroundStyle(Color.review).accessibilityLabel("読める") }
                    else { Text("あと約\(Self.about(m.words).formatted())語").foregroundStyle(Color.muted) }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// Never rounded up to a share that is not reached.
    private static func percent(_ x: Double) -> String { ((x * 1000).rounded(.down) / 10).formatted(.number.precision(.fractionLength(1))) + "%" }
    private static func about(_ n: Int) -> Int { n < 20 ? n : Int((Double(n) / 10).rounded()) * 10 }

    /// Words shown, or surely known before, of all the words written with kanji. Full when none is left to show.
    private func progress(_ title: String, _ n: Int, _ left: Int, _ readable: Double? = nil) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text(title).lineLimit(1)
                Spacer()
                if let readable { Text(Self.percent(readable)) }
            }
            Color.line.frame(height: 6).overlay(alignment: .leading) { (left == 0 ? Color.review : .brand).scaleEffect(x: Double(n - left) / Double(max(1, n)), anchor: .leading) }
            HStack {
                Text("\((n - left).formatted()) / \(n.formatted())語")
                Spacer()
                Text(left == 0 ? "全部見た" : "あと\(left.formatted())語")
            }
            .look(13).foregroundStyle(Color.muted)
        }
    }
}
