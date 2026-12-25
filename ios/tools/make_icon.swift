// Renders Yomeru's 1024×1024 app icon (opaque): 読 with its furigana.
import AppKit

let size = 1024
let output = CommandLine.arguments[1]
let context = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
let s = CGFloat(size)

// Background: deep blue-black, a little lighter at the top.
let colors = [NSColor(srgbRed: 0.13, green: 0.14, blue: 0.2, alpha: 1).cgColor, NSColor(srgbRed: 0.04, green: 0.04, blue: 0.07, alpha: 1).cgColor]
let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors as CFArray, locations: [0, 1])!
context.drawLinearGradient(gradient, start: CGPoint(x: s / 2, y: s), end: CGPoint(x: s / 2, y: 0), options: [])

func draw(_ text: String, _ fontSize: CGFloat, _ color: NSColor, centre: CGFloat) {
    let font = NSFont(name: "HiraginoSans-W6", size: fontSize)!
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
    let box = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
    context.textPosition = CGPoint(x: s / 2 - box.midX, y: centre - box.midY)
    CTLineDraw(line, context)
}
draw("読", 560, NSColor(srgbRed: 1, green: 0.76, blue: 0.33, alpha: 1), centre: 430)
draw("よ", 170, NSColor(white: 0.96, alpha: 1), centre: 810)

let image = NSBitmapImageRep(cgImage: context.makeImage()!)
try! image.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output))
