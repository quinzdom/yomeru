import SwiftUI
import UIKit

/// The sheets: black, white and one blue, with a quiet green for reviews; thin type, square corners and 5-point gaps after dcdnt.xyz.
/// The card is one full colour with black type.
enum Look {
    static let ink = rgb(0xFFFFFF), muted = rgb(0x8E8E93), soft = rgb(0xB4B4B9), line = rgb(0x262628), green = rgb(0x2E8B57), red = rgb(0xC0504D)
    /// The person's own colour.
    static var accent: UIColor { Accent.now.color }
    static let gap = 5.0
    /// The ground of a review, and of the page for the day's goal. A new word stands on `accent`, a measuring card on `sun`,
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

/// メインの色: new words, and charts, maps and links in the sheets. Green stays for reviews.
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
