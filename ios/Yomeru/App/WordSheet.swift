import Engine
import SwiftUI

/// The word list from the most common words to the rarest, a square for every hundred, shaded by how many of them the person can read.
/// A dark square near the top is a gap worth filling. A tap opens its words, those least likely to be read first.
struct WordSheet: View {
    let app: AppModel
    @State private var blocks: [Brain.WordBlock] = []
    @State private var chosen: Brain.WordBlock?

    private static let bands = [0, 5_000, 10_000, 20_000, 30_000, 40_000, 60_000, 80_000, 120_000, 180_000, 300_000]

    var body: some View {
        VStack(spacing: 0) {
            header.padding(20)
            if let chosen {
                WordList(app: app, block: chosen).id(chosen.id)
            } else if blocks.isEmpty {
                ProgressView().frame(maxHeight: .infinity)
            } else {
                map
            }
        }
        .padding(.top, 12)
        .task { blocks = await app.wordMap() }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("言葉").mark()
                Spacer()
                Text("読めない")
                HStack(spacing: 0) { ForEach(0..<KanjiSheet.ramp.count, id: \.self) { KanjiSheet.ramp[$0].frame(width: 11, height: 14) } }
                Text("読める")
            }
            .look(13)
            .foregroundStyle(Color.muted)
            .accessibilityElement(children: .combine)
            if let chosen {
                Button { self.chosen = nil } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.left")
                        Text("\((chosen.id + 1).formatted())〜\((chosen.id + chosen.words.count).formatted())位　\(Int(chosen.known.rounded()))語くらい読める")
                    }
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .look(15)
            } else {
                Text(app.isEarly ? "まだ大まかな推定です。答えるほど正確になります。" : "1ます100語。数字は読める言葉の割合（%）。さわると言葉が出ます。")
                    .look(15)
                    .foregroundStyle(Color.muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .frame(minHeight: 32)
            }
        }
    }

    private var map: some View {
        ScrollView {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 10), alignment: .leading, spacing: 3) {
                ForEach(Array(zip(Self.bands, Self.bands.dropFirst())), id: \.0) { from, to in
                    let part = blocks.filter { $0.id >= from && $0.id < to }
                    Section { ForEach(part) { cell($0) } } header: { title(from, part) }
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
        }
    }

    private func title(_ from: Int, _ part: [Brain.WordBlock]) -> some View {
        let count = part.reduce(0) { $0 + $1.words.count }, unread = Double(count) - part.reduce(0) { $0 + $1.known }
        return HStack {
            Text(from == 0 ? "いちばんよく使う\(count.formatted())語" : "\((from + 1).formatted())〜\((from + count).formatted())位")
            Spacer()
            Text("読めない言葉 約\((Int((unread / 50).rounded()) * 50).formatted())")
        }
        .look(13)
        .foregroundStyle(Color.muted)
        .padding(.top, 14)
        .padding(.bottom, 4)
        .accessibilityAddTraits(.isHeader)
    }

    private func cell(_ b: Brain.WordBlock) -> some View {
        let share = b.known / Double(max(1, b.words.count)), step = min(KanjiSheet.ramp.count - 1, Int(share * Double(KanjiSheet.ramp.count)))
        return Button { chosen = b } label: {
            Text("\(Int((share * 100).rounded()))")
                .look(13)
                .foregroundStyle(step >= 4 ? .black : .ink)
                .frame(maxWidth: .infinity, minHeight: 32)
                .background(KanjiSheet.ramp[step])
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\((b.id + 1).formatted())位から")
        .accessibilityValue("\(Int((share * 100).rounded()))%")
    }
}

/// The words of one square. The reading stays hidden until the word is tapped, so that looking does not give the answers away.
struct WordList: View {
    let app: AppModel, block: Brain.WordBlock
    @State private var open: [Int: Entry] = [:]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(block.words.sorted { $0.chance < $1.chance }) { w in
                    Button {
                        if open[w.id] != nil { open[w.id] = nil } else { Task { open[w.id] = await app.entry(w.id) } }
                    } label: { row(w) }
                    .buttonStyle(.plain)
                    if let d = open[w.id]?.definitions.first {
                        JapaneseText([Piece(text: d.furi.map(\.text).joined(), ruby: "")], size: 15, color: Look.muted, typeSize: typeSize).padding(.bottom, 8)
                    }
                    Divider()
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
        }
    }

    private func row(_ w: Brain.MapWord) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 12) {
                KanjiSheet.ramp[min(KanjiSheet.ramp.count - 1, Int(w.chance * Double(KanjiSheet.ramp.count)))].frame(width: 14, height: 14)
                Text(w.spelling).look(19)
                if let e = open[w.id] { Text(e.reading).look(15).foregroundStyle(Color.muted) }
                Spacer()
                if let s = standing(w) { Text(s) }
                Text("\(Int((w.chance * 100).rounded()))%")
            }
            .look(13)
        }
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .contextMenu { Button("コピー", systemImage: "doc.on.doc") { UIPasteboard.general.string = w.spelling } }
    }

    private func standing(_ w: Brain.MapWord) -> String? {
        switch w.standing {
        case .learning, .learned: "復習中"
        case .missed: "読めなかった"
        case .known: "読めた"
        case .unseen: nil
        }
    }
}
