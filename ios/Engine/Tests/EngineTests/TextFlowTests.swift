import Foundation
import Testing
@testable import Engine

struct TextFlowTests {
    /// Every sentence of 300 words, at several widths: the rules of Japanese line breaking hold and nothing is lost.
    @Test func realSentences() throws {
        let content = try Pack(path: packPath)
        var n = 0, badStart = 0, split = 0, tooWide = 0
        for word in stride(from: 0, to: content.words.count, by: max(1, content.words.count / 300)) {
            for use in content.uses(of: word) {
                let pieces = SentenceChooser.layout(use) { w, _ in w % 3 == 0 ? 0.9 : 0.3 }
                #expect(pieces.map(\.text).joined() == use.text)
                for (size, width) in [(40.0, 354.0), (31, 354), (26, 354), (17, 280)] {
                    let atoms = TextFlow.measured(TextFlow.atoms(pieces), rubySize: size / 2) { text, ruby, _ in
                        Double(text.count) * (ruby ? size / 2 : size)
                    }
                    let lines = TextFlow.lines(atoms, width: width, balanced: size > 20)
                    #expect(lines.flatMap { $0.map { atoms[$0].text } }.joined() == use.text)
                    n += 1
                    for l in lines {
                        if l.lowerBound > 0, TextFlow.noStart.contains(atoms[l.lowerBound].text.first!) { badStart += 1 }
                        if l.count > 1, atoms[l].reduce(0, { $0 + $1.width }) > width + 0.02 { tooWide += 1 }
                        if l.upperBound < atoms.count, atoms[l.upperBound - 1].isTarget, atoms[l.upperBound].isTarget { split += 1 }
                    }
                }
            }
        }
        print("LINES \(n) layouts: \(badStart) forbidden starts, \(split) split words, \(tooWide) too wide")
        #expect(n > 1000 && badStart == 0 && tooWide == 0 && Double(split) < 0.01 * Double(n))
    }
}
