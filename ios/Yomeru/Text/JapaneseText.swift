import CoreText
import Engine
import SwiftUI
import UIKit

/// Hiragino Sans keeps kanji in their Japanese forms whatever the language of the phone.
enum JapaneseFont {
    static func font(_ size: CGFloat, bold: Bool = false) -> UIFont {
        UIFont(name: bold ? "HiraginoSans-W6" : "HiraginoSans-W3", size: size) ?? .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
    }
}

typealias Piece = SentenceChooser.Piece

/// Draws Japanese with furigana. One bitmap per card, so dragging only moves layers; the reading of the marked word lies in
/// a view of its own that fades in without moving anything.
final class JapaneseTextView: UIView {
    struct Style: Equatable {
        var size: CGFloat
        /// Smaller sizes to try until the text fits its view. nil: keep the size and grow downwards.
        var smallest: CGFloat?
        var bold = false
        var color = UIColor.label
        var targetColor = UIColor.label
        var lineLimit = 0
        var balanced = false
        var centered = false
        /// A filled box behind the marked word.
        var box: UIColor?
    }

    private struct Line { var range: Range<Int>, width: Double }
    private struct Flow { var size: CGFloat, atoms: [TextFlow.Atom], lines: [Line], hasRuby: Bool, cut: Bool }

    private(set) var pieces: [Piece] = []
    private(set) var style = Style(size: 17)
    private var flow: Flow?
    private let answer = Overlay()
    private var content: NSString = ""
    weak var inputDelegate: UITextInputDelegate?
    private(set) lazy var tokenizer: UITextInputTokenizer = Tokenizer(textInput: self)
    private var selected: NSRange?
    private var touched = 0.0
    /// A plain tap on the text, with its place across the window: the selection would swallow it otherwise.
    var onTap: TapAction?

    /// Draws the hidden readings of the marked word.
    private final class Overlay: UIView {
        weak var owner: JapaneseTextView?
        override func draw(_ rect: CGRect) { owner?.drawText(answer: true) }
    }

    init() {
        super.init(frame: .zero)
        for v in [self, answer] {
            v.backgroundColor = .clear
            v.isOpaque = false
            v.contentMode = .redraw
        }
        answer.isUserInteractionEnabled = false
        tintColor = Look.accent
        let selecting = UITextInteraction(for: .nonEditable)
        selecting.textInput = self
        addInteraction(selecting)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        tap.delegate = self
        addGestureRecognizer(tap)
        answer.owner = self
        answer.alpha = 0
        addSubview(answer)
        isAccessibilityElement = true
        accessibilityTraits = .staticText
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: JapaneseTextView, _) in view.redraw() }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func set(_ pieces: [Piece], _ style: Style) {
        guard pieces != self.pieces || style != self.style else { return }
        selectedTextRange = nil
        (self.pieces, self.style, flow) = (pieces, style, nil)
        tintColor = style.box ?? Look.accent // the selection, seen on every ground
        content = pieces.map(\.text).joined() as NSString
        accessibilityLabel = content as String
        invalidateIntrinsicContentSize()
        redraw()
    }

    func showAnswer(_ on: Bool, animated: Bool) {
        let alpha: CGFloat = on ? 1 : 0
        guard answer.alpha != alpha else { return }
        if animated { UIView.animate(withDuration: 0.2) { self.answer.alpha = alpha } } else { answer.alpha = alpha }
    }

    private func redraw() { setNeedsDisplay(); answer.setNeedsDisplay() }

    override func layoutSubviews() {
        super.layoutSubviews()
        if answer.frame != bounds { answer.frame = bounds; flow = nil; redraw() }
    }

    // MARK: Layout

    private static let widths = NSCache<NSString, NSNumber>()

    private static func measure(_ text: String, _ font: UIFont) -> Double {
        let key = "\(font.pointSize)|\(font.fontName)|\(text)" as NSString
        if let w = widths.object(forKey: key) { return w.doubleValue }
        let w = CTLineGetTypographicBounds(line(text, font, .label), nil, nil, nil)
        widths.setObject(w as NSNumber, forKey: key)
        return w
    }

    private static func line(_ text: String, _ font: UIFont, _ color: UIColor) -> CTLine {
        CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
    }

    private func rubySize(_ size: CGFloat) -> CGFloat { max(size * 0.46, 8) }
    private func lineHeight(_ size: CGFloat, _ ruby: Bool) -> CGFloat { ruby ? size * 1.3 + rubySize(size) * 1.05 : size * 1.5 }

    private func height(_ f: Flow) -> CGFloat { CGFloat(f.lines.count) * lineHeight(f.size, f.hasRuby) }

    private func makeFlow(width: CGFloat, height: CGFloat?) -> Flow {
        var size = style.size
        while true {
            var f = makeFlow(width: width, size: size)
            guard let smallest = style.smallest, let height, size > smallest, self.height(f) > height else {
                if style.lineLimit > 0, f.lines.count > style.lineLimit { f.lines = Array(f.lines.prefix(style.lineLimit)); f.cut = true }
                return f
            }
            size = max(smallest, size - (size > 40 ? 2 : 1))
        }
    }

    private func makeFlow(width: CGFloat, size: CGFloat) -> Flow {
        let base = JapaneseFont.font(size, bold: style.bold), marked = JapaneseFont.font(size, bold: true), ruby = JapaneseFont.font(rubySize(size))
        var atoms = TextFlow.measured(TextFlow.atoms(pieces), rubySize: rubySize(size)) { text, isRuby, target in
            Self.measure(text, isRuby ? ruby : target ? marked : base)
        }
        if style.box != nil, let a = atoms.firstIndex(where: \.isTarget), let b = atoms.lastIndex(where: \.isTarget) { // room inside the box
            for i in [a, b] { atoms[i].width += size * Self.room }
        }
        let lines = TextFlow.lines(atoms, width: max(size, width), balanced: style.balanced).map { r in Line(range: r, width: atoms[r].reduce(0) { $0 + $1.width }) }
        return Flow(size: size, atoms: atoms, lines: lines, hasRuby: atoms.contains { !$0.ruby.isEmpty }, cut: false)
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let width = size.width.isFinite && size.width > 0 ? size.width : 10_000
        let f = makeFlow(width: width, height: size.height.isFinite && size.height > 0 ? size.height : nil)
        return CGSize(width: min(width, ceil((f.lines.map(\.width).max() ?? 0) + 1)), height: ceil(height(f)))
    }

    private func currentFlow() -> Flow? {
        guard bounds.width > 0 else { return nil }
        if flow == nil { flow = makeFlow(width: bounds.width, height: style.smallest == nil ? nil : bounds.height) }
        return flow
    }

    /// A headline sits in the middle of its room; running text starts at the top.
    private func top(_ f: Flow) -> CGFloat { style.smallest == nil ? 0 : max(0, (bounds.height - height(f)) / 2) }

    /// Room between the edge of the box and the word, in letters.
    private static let room = 0.12
    private func start(_ l: Line) -> Double { style.centered ? max(0, (bounds.width - l.width) / 2) : 0 }

    // MARK: Drawing

    override func draw(_ rect: CGRect) { drawText(answer: false) }

    private func drawText(answer: Bool) {
        guard let context = UIGraphicsGetCurrentContext(), let f = currentFlow() else { return }
        context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        let color = style.color.resolvedColor(with: traitCollection), targetColor = style.targetColor.resolvedColor(with: traitCollection)
        let base = JapaneseFont.font(f.size, bold: style.bold), marked = JapaneseFont.font(f.size, bold: true), ruby = JapaneseFont.font(rubySize(f.size))
        let step = lineHeight(f.size, f.hasRuby)
        if !answer, let box = style.box, let marked = self.marked {
            context.setFillColor(box.resolvedColor(with: traitCollection).cgColor)
            for r in boxes(marked) { context.fill(CGRect(x: r.minX, y: r.maxY - f.size * (f.hasRuby ? 0.3 : 0.42) - f.size, width: r.width, height: f.size * 1.26)) }
        }
        let first = style.box == nil ? nil : f.atoms.firstIndex(where: \.isTarget), last = style.box == nil ? nil : f.atoms.lastIndex(where: \.isTarget)
        var top = top(f)
        for (n, l) in f.lines.enumerated() {
            let baseline = top + step - f.size * (f.hasRuby ? 0.3 : 0.42)
            var x = start(l)
            for (i, atom) in zip(l.range, f.atoms[l.range]) {
                // The room lies only outside: the first and last letters stay with the rest of the word.
                let lean = first == last ? 0 : i == first ? 1.0 : i == last ? -1 : 0
                let middle = x + atom.width / 2 + lean * f.size * Self.room / 2, ink = atom.isTarget ? targetColor : color
                if !answer {
                    context.textPosition = CGPoint(x: middle - atom.baseWidth / 2, y: baseline)
                    CTLineDraw(Self.line(atom.text, atom.isTarget ? marked : base, ink), context)
                }
                if !atom.ruby.isEmpty, atom.isAnswer == answer {
                    // Leaning is only allowed where a neighbour exists, so a reading never leaves the view.
                    let from = min(max(0, middle - atom.rubyWidth / 2), max(0, bounds.width - atom.rubyWidth))
                    context.textPosition = CGPoint(x: from, y: baseline - f.size * 0.95)
                    CTLineDraw(Self.line(atom.ruby, ruby, atom.isTarget ? ink : ink.withAlphaComponent(0.72)), context)
                }
                x += atom.width
                if f.cut, !answer, n == f.lines.count - 1, i == l.range.upperBound - 1 {
                    context.textPosition = CGPoint(x: min(x, bounds.width - f.size), y: baseline)
                    if x > bounds.width - f.size { context.clear(CGRect(x: bounds.width - f.size, y: top, width: f.size, height: step)) }
                    CTLineDraw(Self.line("…", base, color), context)
                }
            }
            top += step
        }
    }
}

// MARK: - Selecting

/// The text that is selected now, if any. A tap elsewhere only lets go of it, and the card does not move with the finger meanwhile.
enum TextSelection {
    fileprivate(set) static weak var view: JapaneseTextView?
    /// UIKit may let go of the selection just before the card hears of the same tap.
    fileprivate static var ended = 0.0
    static var isActive: Bool { view != nil }

    static func end() -> Bool {
        if let view { view.selectedTextRange = nil; _ = view.resignFirstResponder(); return true }
        return CACurrentMediaTime() - ended < 0.35
    }
}

/// Read-only: the system draws the selection, its handles and the menu (copy, look up, translate). Furigana is never part of the text.
extension JapaneseTextView: UITextInput {
    final class Place: UITextPosition {
        nonisolated let at: Int
        init(_ at: Int) { self.at = at }
        nonisolated override func isEqual(_ other: Any?) -> Bool { (other as? Place)?.at == at }
        nonisolated override var hash: Int { at }
    }
    final class Span: UITextRange {
        nonisolated let range: NSRange
        init(_ range: NSRange) { self.range = range }
        override var start: UITextPosition { Place(range.location) }
        override var end: UITextPosition { Place(NSMaxRange(range)) }
        override var isEmpty: Bool { range.length == 0 }
        nonisolated override func isEqual(_ other: Any?) -> Bool { (other as? Span)?.range == range }
        nonisolated override var hash: Int { range.hashValue }
    }
    private final class Box: UITextSelectionRect {
        let box: CGRect, first: Bool, last: Bool
        init(_ box: CGRect, first: Bool, last: Bool) { (self.box, self.first, self.last) = (box, first, last) }
        override var rect: CGRect { box }
        override var writingDirection: NSWritingDirection { .leftToRight }
        override var containsStart: Bool { first }
        override var containsEnd: Bool { last }
        override var isVertical: Bool { false }
    }
    /// A long press on the marked word takes all of it.
    private final class Tokenizer: UITextInputStringTokenizer {
        weak var view: JapaneseTextView?
        override init(textInput: UIResponder & UITextInput) { view = textInput as? JapaneseTextView; super.init(textInput: textInput) }
        override func rangeEnclosingPosition(_ position: UITextPosition, with granularity: UITextGranularity, inDirection direction: UITextDirection) -> UITextRange? {
            if granularity == .word, let at = (position as? Place)?.at, let r = view?.marked, NSLocationInRange(at, r) { return Span(r) }
            return super.rangeEnclosingPosition(position, with: granularity, inDirection: direction)
        }
    }

    private var marked: NSRange? {
        guard let a = pieces.firstIndex(where: \.target), let b = pieces.lastIndex(where: \.target) else { return nil }
        func length(_ p: ArraySlice<Piece>) -> Int { p.reduce(0) { $0 + $1.text.utf16.count } }
        return NSRange(location: length(pieces[..<a]), length: length(pieces[a...b]))
    }

    override var canBecomeFirstResponder: Bool { true }
    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        if newWindow == nil { selectedTextRange = nil }
    }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(copy(_:)) { return (selected?.length ?? 0) > 0 }
        if action == #selector(selectAll(_:)) { return selected?.length != content.length }
        return super.canPerformAction(action, withSender: sender)
    }
    override func copy(_ sender: Any?) { if let selected, selected.length > 0 { UIPasteboard.general.string = content.substring(with: selected) } }
    override func selectAll(_ sender: Any?) { selectedTextRange = Span(NSRange(location: 0, length: content.length)) }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        // A press that selects is no tap. On the selected text the system shows its menu.
        guard CACurrentMediaTime() - touched < 0.35 else { return }
        if let selected, selected.length > 0, boxes(selected).contains(where: { $0.contains(g.location(in: self)) }) { return }
        onTap?.run(g.location(in: nil).x)
    }

    // Where the characters stand.

    /// The part of a line that a range covers, for every line it touches.
    private func boxes(_ range: NSRange) -> [CGRect] {
        guard let f = currentFlow() else { return [] }
        let step = lineHeight(f.size, f.hasRuby)
        var out: [CGRect] = [], top = top(f), at = 0
        for l in f.lines {
            var x = start(l), from: Double?, to = 0.0
            for atom in f.atoms[l.range] {
                let n = atom.text.utf16.count, a = max(range.location, at) - at, b = min(NSMaxRange(range), at + n) - at
                if a < b {
                    if from == nil { from = x + edge(atom, a, f.size) }
                    to = x + edge(atom, b, f.size)
                }
                x += atom.width
                at += n
            }
            if let from { out.append(CGRect(x: from, y: top, width: to - from, height: step)) }
            top += step
        }
        return out
    }

    /// Left edge of the character at `at` inside its atom. The atom's own edges include the room that a long reading needs.
    private func edge(_ atom: TextFlow.Atom, _ at: Int, _ size: CGFloat) -> Double {
        let n = atom.text.utf16.count
        if at <= 0 { return 0 }
        if at >= n { return atom.width }
        let line = Self.line(atom.text, JapaneseFont.font(size, bold: style.bold || atom.isTarget), .label)
        return (atom.width - atom.baseWidth) / 2 + CTLineGetOffsetForStringIndex(line, at, nil)
    }

    private func place(near p: CGPoint, inside: Bool) -> Int {
        guard let f = currentFlow(), !f.lines.isEmpty else { return 0 }
        let row = min(f.lines.count - 1, max(0, Int((p.y - top(f)) / lineHeight(f.size, f.hasRuby))))
        var at = f.atoms[..<f.lines[row].range.lowerBound].reduce(0) { $0 + $1.text.utf16.count }, x = start(f.lines[row])
        for atom in f.atoms[f.lines[row].range] {
            var i = 0
            for c in atom.text {
                let n = String(c).utf16.count, a = x + edge(atom, i, f.size), b = x + edge(atom, i + n, f.size)
                if p.x < (inside ? b : (a + b) / 2) { return at + i }
                i += n
            }
            x += atom.width
            at += i
        }
        return inside ? max(0, at - 1) : at
    }

    // UITextInput.

    var selectedTextRange: UITextRange? {
        get { selected.map(Span.init) }
        set {
            let range = (newValue as? Span)?.range
            guard range != selected else { return }
            inputDelegate?.selectionWillChange(self)
            selected = range
            inputDelegate?.selectionDidChange(self)
            if let range, range.length > 0 { TextSelection.view = self } else if TextSelection.view === self {
                TextSelection.view = nil
                TextSelection.ended = CACurrentMediaTime()
            }
        }
    }
    var hasText: Bool { content.length > 0 }
    var beginningOfDocument: UITextPosition { Place(0) }
    var endOfDocument: UITextPosition { Place(content.length) }
    private func at(_ p: UITextPosition) -> Int { (p as? Place)?.at ?? 0 }

    func text(in range: UITextRange) -> String? {
        guard let r = (range as? Span)?.range, NSMaxRange(r) <= content.length else { return nil }
        return content.substring(with: r)
    }
    func textRange(from: UITextPosition, to: UITextPosition) -> UITextRange? {
        let a = min(at(from), at(to)), b = max(at(from), at(to))
        return Span(NSRange(location: a, length: b - a))
    }
    func position(from p: UITextPosition, offset: Int) -> UITextPosition? {
        let n = at(p) + offset
        return n >= 0 && n <= content.length ? Place(n) : nil
    }
    func position(from p: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition? {
        switch direction {
        case .left: return position(from: p, offset: -offset)
        case .right: return position(from: p, offset: offset)
        default:
            guard let f = currentFlow() else { return nil }
            let c = caretRect(for: p), way = CGFloat(direction == .up ? -offset : offset) * lineHeight(f.size, f.hasRuby)
            return Place(place(near: CGPoint(x: c.midX, y: c.midY + way), inside: false))
        }
    }
    func compare(_ a: UITextPosition, to b: UITextPosition) -> ComparisonResult { at(a) < at(b) ? .orderedAscending : at(a) > at(b) ? .orderedDescending : .orderedSame }
    func offset(from a: UITextPosition, to b: UITextPosition) -> Int { at(b) - at(a) }
    func position(within range: UITextRange, farthestIn direction: UITextLayoutDirection) -> UITextPosition? { direction == .left || direction == .up ? range.start : range.end }
    func characterRange(byExtending p: UITextPosition, in direction: UITextLayoutDirection) -> UITextRange? {
        direction == .left || direction == .up ? textRange(from: beginningOfDocument, to: p) : textRange(from: p, to: endOfDocument)
    }
    func firstRect(for range: UITextRange) -> CGRect { (range as? Span).flatMap { boxes($0.range).first } ?? .null }
    func caretRect(for p: UITextPosition) -> CGRect {
        let n = at(p)
        if n < content.length, let r = boxes(NSRange(location: n, length: 1)).first { return CGRect(x: r.minX, y: r.minY, width: 2, height: r.height) }
        if n > 0, let r = boxes(NSRange(location: n - 1, length: 1)).last { return CGRect(x: r.maxX, y: r.minY, width: 2, height: r.height) }
        return .zero
    }
    func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
        guard let r = (range as? Span)?.range else { return [] }
        let all = boxes(r)
        return all.enumerated().map { Box($1, first: $0 == 0, last: $0 == all.count - 1) }
    }
    func closestPosition(to point: CGPoint) -> UITextPosition? { Place(place(near: point, inside: false)) }
    func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        Place(min(at(range.end), max(at(range.start), place(near: point, inside: false))))
    }
    func characterRange(at point: CGPoint) -> UITextRange? {
        guard content.length > 0 else { return nil }
        return Span(content.rangeOfComposedCharacterSequence(at: min(content.length - 1, place(near: point, inside: true))))
    }

    // Nothing is ever typed here.
    var markedTextRange: UITextRange? { nil }
    var markedTextStyle: [NSAttributedString.Key: Any]? { get { nil } set {} }
    func setMarkedText(_ markedText: String?, selectedRange: NSRange) {}
    func unmarkText() {}
    func insertText(_ text: String) {}
    func deleteBackward() {}
    func replace(_ range: UITextRange, withText text: String) {}
    func baseWritingDirection(for position: UITextPosition, in direction: UITextStorageDirection) -> NSWritingDirection { .leftToRight }
    func setBaseWritingDirection(_ writingDirection: NSWritingDirection, for range: UITextRange) {}
}

extension JapaneseTextView: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { touched = CACurrentMediaTime(); return true }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

/// What a plain tap on Japanese text does. Always the same to SwiftUI, so that passing it down redraws nothing.
struct TapAction: Equatable {
    let run: (CGFloat) -> Void
    static func == (a: Self, b: Self) -> Bool { true }
}
extension EnvironmentValues { @Entry var onTextTap: TapAction? }

/// SwiftUI face of the text view.
struct JapaneseText: UIViewRepresentable {
    var pieces: [Piece]
    var style: JapaneseTextView.Style
    var showsAnswer = false

    /// Grows with Dynamic Type.
    init(_ pieces: [Piece], size: CGFloat, relativeTo textStyle: UIFont.TextStyle = .body, bold: Bool = false, color: UIColor = .label, targetColor: UIColor? = nil,
         lineLimit: Int = 0, centered: Bool = false, box: UIColor? = nil, typeSize: DynamicTypeSize) {
        self.pieces = pieces
        style = .init(size: Self.scaled(size, textStyle, typeSize), bold: bold, color: color, targetColor: targetColor ?? color, lineLimit: lineLimit, centered: centered, box: box)
    }

    init(_ pieces: [Piece], style: JapaneseTextView.Style, showsAnswer: Bool) { (self.pieces, self.style, self.showsAnswer) = (pieces, style, showsAnswer) }

    static func scaled(_ size: CGFloat, _ style: UIFont.TextStyle, _ type: DynamicTypeSize) -> CGFloat {
        UIFontMetrics(forTextStyle: style).scaledValue(for: size, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(type)))
    }

    func makeUIView(context: Context) -> JapaneseTextView {
        let v = JapaneseTextView()
        v.setContentHuggingPriority(.required, for: .vertical)
        return v
    }

    func updateUIView(_ v: JapaneseTextView, context: Context) {
        let same = v.pieces == pieces
        v.onTap = context.environment.onTextTap
        v.set(pieces, style)
        v.showAnswer(showsAnswer, animated: same)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: JapaneseTextView, context: Context) -> CGSize? {
        if style.smallest != nil { return proposal.replacingUnspecifiedDimensions(by: CGSize(width: 300, height: 200)) }
        return uiView.sizeThatFits(CGSize(width: proposal.width ?? .infinity, height: .infinity))
    }
}

extension Piece {
    init(text: String, ruby: String, target: Bool = false) { self.init(text: text, ruby: ruby, target: target, answer: "") }
}
