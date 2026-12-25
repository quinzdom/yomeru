// The store icon in the colours of brain rot mode: the word in its black box.
import AppKit

let size = 1024
let output = CommandLine.arguments[1]
let context = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
let s = CGFloat(size)

// Background: deep blue-black, a little lighter at the top.


context.setFillColor(NSColor(srgbRed: 0, green: 0x91/255.0, blue: 1, alpha: 1).cgColor); context.fill(CGRect(x: 0, y: 0, width: size, height: size)); context.setFillColor(NSColor.black.cgColor); context.fill(CGRect(x: 172, y: 172, width: 680, height: 680))

func draw(_ text: String, _ fontSize: CGFloat, _ color: NSColor, centre: CGFloat) {
    let font = NSFont(name: "HiraginoSans-W6", size: fontSize)!
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
    let box = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
    context.textPosition = CGPoint(x: s / 2 - box.midX, y: centre - box.midY)
    CTLineDraw(line, context)
}
draw("読", 600, .white, centre: 512)


let image = NSBitmapImageRep(cgImage: context.makeImage()!)
try! image.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output))
