import Engine
import SwiftUI

/// The novels the person is getting ready for: each with how much of it they can read, then its chapters, then the words of a chapter.
struct BookSheet: View {
    @Bindable var app: AppModel
    @State private var books: [Brain.Book] = []
    @State private var open: String?
    @State private var chosen: Brain.Chapter?

    private var book: Brain.Book? { books.first { $0.id == open } }

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                Text(book?.title ?? "読みたい本").mark()
                if let chosen { back(chosen.title) { self.chosen = nil } }
                else if let book {
                    back("本の一覧") { open = nil }
                    Toggle("この本の言葉を先に出す", isOn: Binding { app.follows == book.title } set: { app.follows = $0 ? book.title : nil }).tint(.brand).look(15)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
            if let chosen {
                WordList(app: app, block: chosen.block).id(chosen.id)
            } else if books.isEmpty {
                ProgressView().frame(maxHeight: .infinity)
            } else {
                ScrollView {
                    VStack(spacing: 24) { if let book { chapters(book) } else { ForEach(books) { shelf($0) } } }
                        .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 32)
                }
                .id(open)
            }
        }
        .monospacedDigit()
        .padding(.top, 12)
        .task { books = await app.books() }
    }

    private func back(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) { Image(systemName: "chevron.left"); Text(title).lineLimit(1) }.frame(minHeight: 32).contentShape(.rect)
        }
        .buttonStyle(.plain).look(15)
    }

    private static func size(_ b: Brain.Book) -> (all: Int, left: Int) { (b.chapters.reduce(0) { $0 + $1.block.words.count }, b.chapters.reduce(0) { $0 + $1.left }) }

    private func shelf(_ b: Brain.Book) -> some View {
        let (n, left) = Self.size(b), isOn = app.follows == b.title
        return Button { open = b.id } label: {
            VStack(alignment: .leading, spacing: 6) {
                progress(b.title, n, left, b.pace, b.readable)
                Text(b.author + (isOn ? "　この本の言葉を先に出しています" : "")).look(13).foregroundStyle(isOn ? Color.brand : .muted)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func chapters(_ b: Brain.Book) -> some View {
        let (n, left) = Self.size(b)
        reading(b).padding(.bottom, 8)
        VStack(alignment: .leading, spacing: 8) {
            progress("本全体", n, left, b.pace)
            if left > 0 { Text("時間は言葉を初めて見る日の分です。次の日からの復習は入っていません。").look(13).foregroundStyle(Color.muted) }
        }
        .accessibilityElement(children: .combine).padding(.bottom, 16)
        ForEach(b.chapters) { c in
            Button { chosen = c } label: { progress(c.title, c.block.words.count, c.left, b.pace, c.readable, c.reach).contentShape(.rect) }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
        }
    }

    /// How much of the running text the person can read now, and how many words it takes to the next marks, as on jpdb.io.
    private func reading(_ b: Brain.Book) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(Self.percent(b.readable)).look(48, bold: true)
                Text("いま読める割合").foregroundStyle(Color.muted)
            }
            .accessibilityElement(children: .combine)
            ForEach(b.marks, id: \.share) { m in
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
    /// `pace`: seconds for each word that is left.
    private func progress(_ title: String, _ n: Int, _ left: Int, _ pace: Double, _ readable: Double? = nil, _ reach: Double = 0) -> some View {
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
                Text(left == 0 ? "全部見た" : "あと\(left.formatted())語　約\(AppModel.time(Double(left) * pace))")
            }
            .look(13).foregroundStyle(Color.muted)
            if left > 0, reach >= 0.01 { Text("章の\(Int(reach * 100))%まで見た").look(13).foregroundStyle(Color.brand) }
        }
    }
}
