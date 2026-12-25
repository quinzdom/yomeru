import Engine
import SwiftUI

/// Every kanji of the word list in school order, shaded by how well the person reads the words it is in.
struct KanjiSheet: View {
    let app: AppModel
    @State private var years: [(grade: Int, kanji: [Brain.Kanji])] = []
    @State private var chosen: Brain.Kanji?

    static var ramp: [Color] { Accent.now.ramp }

    var body: some View {
        VStack(spacing: 0) {
            header.padding(20)
            if years.isEmpty {
                ProgressView().frame(maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 34), spacing: 3)], alignment: .leading, spacing: 3) {
                        ForEach(years, id: \.grade) { year in
                            Section { ForEach(year.kanji) { cell($0) } } header: { title(year.grade, year.kanji.count) }
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 32)
                }
            }
        }
        .padding(.top, 12)
        .task { years = Dictionary(grouping: await app.kanji(), by: \.grade).sorted { $0.key < $1.key }.map { ($0.key, $0.value) } }
    }

    /// The legend, and under it the kanji that was tapped.
    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("漢字").mark()
                Spacer()
                Text("読めない")
                HStack(spacing: 0) { ForEach(0..<Self.ramp.count, id: \.self) { Self.ramp[$0].frame(width: 11, height: 14) } }
                Text("読める")
            }
            .look(13)
            .foregroundStyle(Color.muted)
            .accessibilityElement(children: .combine)
            Text(chosen.map { "\($0.id)　\(percent($0))　\($0.words.joined(separator: "・"))" }
                ?? (app.isEarly ? "まだ大まかな推定です。答えるほど正確になります。" : "漢字にさわると、言葉が出ます。"))
                .look(15)
                .foregroundStyle(chosen == nil ? Color.muted : .ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .accessibilityIdentifier("chosen")
        }
    }

    private func title(_ grade: Int, _ count: Int) -> some View {
        HStack {
            Text(grade <= 6 ? "小学\(grade)年" : grade == 7 ? "中学・高校" : "学校で習わない漢字")
            Spacer()
            Text(count.formatted())
        }
        .look(13)
        .foregroundStyle(Color.muted)
        .padding(.top, 14)
        .padding(.bottom, 4)
        .accessibilityAddTraits(.isHeader)
    }

    private func cell(_ k: Brain.Kanji) -> some View {
        let step = min(Self.ramp.count - 1, Int(k.chance * Double(Self.ramp.count)))
        return Button { chosen = k } label: {
            Text(k.id)
                .font(Font(JapaneseFont.font(19)))
                .foregroundStyle(step >= 4 ? .black : .ink)
                .frame(maxWidth: .infinity, minHeight: 34)
                .background(Self.ramp[step])
                .overlay { if chosen?.id == k.id { Rectangle().strokeBorder(Color.ink, lineWidth: 2) } }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(k.id)
        .accessibilityValue(percent(k))
    }

    private func percent(_ k: Brain.Kanji) -> String { "\(Int((k.chance * 100).rounded()))%" }
}
