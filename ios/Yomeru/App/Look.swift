import SwiftUI
import UIKit

/// The sheets: black, white and one blue, with a quiet green for reviews; thin type, square corners and 5-point gaps after dcdnt.xyz.
/// The card has two looks of its own: `Based`, after Anki, and brain rot, one full colour a card.
enum Look {
    static let ink = rgb(0xFFFFFF), muted = rgb(0x8E8E93), soft = rgb(0xB4B4B9), line = rgb(0x262628), green = rgb(0x2E8B57), red = rgb(0xC0504D)
    /// The person's own colour.
    static var accent: UIColor { Accent.now.color }
    static let gap = 5.0
    /// Brain rot: the ground of a review, and of the page for the day's goal. A new word stands on `accent`, a measuring card on `sun`,
    /// which is none of the colours a person can choose.
    static let leaf = rgb(0x4DB37E), sun = rgb(0xF2BE22), forest = rgb(0x1F6B42)

    static func rgb(_ c: Int) -> UIColor {
        UIColor(red: Double(c >> 16) / 255, green: Double(c >> 8 & 255) / 255, blue: Double(c & 255) / 255, alpha: 1)
    }

    /// Founders Grotesk, with Hiragino Sans for Japanese.
    static func font(_ size: Double, bold: Bool = false) -> Font {
        let japanese = UIFontDescriptor(name: bold ? "HiraginoSans-W6" : "HiraginoSans-W3", size: size)
        let d = UIFontDescriptor(fontAttributes: [.name: bold ? "FoundersGrotesk-Bold" : "FoundersGrotesk-Light", .cascadeList: [japanese]])
        return Font(UIFont(descriptor: d, size: size))
    }
}

extension Color {
    static let ink = Color(Look.ink), muted = Color(Look.muted), line = Color(Look.line), review = Color(Look.green), missed = Color(Look.red)
    static var brand: Color { Color(Look.accent) }
}

/// メインの色: new words in brain rot mode, and charts, maps and links in the sheets. Green stays for reviews.
/// Black type reads on every one of them (6.5:1 or more).
enum Accent: String, CaseIterable {
    case blue = "青", purple = "紫", pink = "ピンク", red = "赤", orange = "オレンジ", grey = "グレー"

    static let key = "accent"
    static var now: Accent { UserDefaults.standard.string(forKey: key).flatMap(Accent.init) ?? .blue }

    private var code: Int {
        switch self {
        case .blue: 0x0091FF
        case .purple: 0x9B7BFF
        case .pink: 0xFF5C93
        case .red: 0xFF5A4F
        case .orange: 0xF57C1F
        case .grey: 0x9A9AA0
        }
    }
    var color: UIColor { Look.rgb(code) }
    var swatch: Image { Image(uiImage: UIImage(systemName: "circle.fill")!.withTintColor(color, renderingMode: .alwaysOriginal)) }

    /// Ten steps of 10% from "cannot read" to "can read": dark through the colour to white, lighter at every step.
    var ramp: [Color] { Self.ramps[self]! }
    private static let ramps = Dictionary(uniqueKeysWithValues: allCases.map { a in
        (a, a == .blue ? [0x0B1F4B, 0x0E3373, 0x10499D, 0x1262C6, 0x0A7FE8, 0x0091FF, 0x3FB0FF, 0x7CCBFF, 0xB5E2FF, 0xF2FAFF].map { Color(Look.rgb($0)) }
            : [0.26, 0.38, 0.52, 0.67, 0.84, 1, 1.25, 1.49, 1.71, 1.95].map { shade in
                Color(Look.rgb([16, 8, 0].reduce(0) { sum, at in
                    let c = Double(a.code >> at & 255)
                    return sum | Int(shade <= 1 ? c * shade : c + (255 - c) * (shade - 1)) << at
                }))
            })
    })
}

/// Text of the frame around the card: follows the phone's text size, but only a little, so that everything keeps its place.
private struct Label: ViewModifier {
    @ScaledMetric private var scale = 1.0
    let size: Double, bold: Bool
    func body(content: Content) -> some View { content.font(Look.font(size * min(1.3, scale), bold: bold)) }
}

extension View {
    func look(_ size: Double = 17, bold: Bool = false) -> some View { modifier(Label(size: size, bold: bold)) }
    /// A small heading.
    func mark() -> some View { look(16, bold: true).tracking(0.6).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader) }
    func sheetLook() -> some View {
        look().foregroundStyle(Color.ink)
            .overlay(alignment: .top) { Color.line.frame(height: 1) }
            .tint(.ink)
            .environment(\.colorScheme, .dark).preferredColorScheme(.dark)
            .presentationBackground(.black)
            .presentationCornerRadius(0)
            .presentationDragIndicator(.visible)
    }
}

/// Based mode, after Anki 26.9: black on white or white on black as the phone is set, one plain face, a bar with round buttons.
enum Based {
    private static func pair(_ light: Int, _ dark: Int) -> UIColor {
        let (day, night) = (Look.rgb(light), Look.rgb(dark))
        return UIColor { @Sendable in $0.userInterfaceStyle == .dark ? night : day } // asked for on any thread
    }
    static let ink = pair(0x000000, 0xFFFFFF), paper = Color(pair(0xFFFFFF, 0x000000)), bar = Color(pair(0xF5F5F5, 0x161616))
    static let button = Color(pair(0xFFFFFF, 0x454545)), edge = Color(pair(0xC4C4C4, 0x454545)), line = Color(pair(0xC4C4C4, 0x333333)), rule = Color(pair(0x808080, 0x808080))
    static let soft = Color(pair(0x5C5C5C, 0xA8A8A8))
    /// Anki's own colours for new cards and reviews.
    static let new = Color(pair(0x1D4ED8, 0x60A5FA)), review = Color(pair(0x15803D, 0x4ADE80)), measure = Color(pair(0x8A5A00, 0xFBBF24))

    /// Helvetica, with Hiragino Sans for Japanese.
    static func font(_ size: Double, bold: Bool = false) -> Font {
        let d = UIFontDescriptor(fontAttributes: [.name: bold ? "Helvetica-Bold" : "Helvetica", .cascadeList: [UIFontDescriptor(name: bold ? "HiraginoSans-W6" : "HiraginoSans-W3", size: size)]])
        return Font(UIFont(descriptor: d, size: size))
    }
}

/// Anki's round button; the area around it takes the touch too.
struct RoundButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Based.font(16)).foregroundStyle(Color(Based.ink)).lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, minHeight: 38)
            .background(Based.button, in: .capsule).overlay { Capsule().strokeBorder(Based.edge) }
            .opacity(configuration.isPressed ? 0.5 : 1)
            .padding(.vertical, 5)
            .contentShape(.rect)
    }
}
