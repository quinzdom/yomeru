import Foundation
import Synchronization

// The estimator: a port of engine/candidates/main.js (the model is described there). The arithmetic, its order and the use
// of the random generator are the same, so that both make the same choices and numbers. Change the two together.

public struct MainEstimator: EstimatorModel {
    public static let version = "main-1"

    /// DEFAULTS of main.js.
    public struct Options: Sendable {
        public struct Kind: Sendable, Hashable { var name: Column, mid: Double, sd: Double }
        public struct Trait: Sendable, Hashable { var name: Column, sd: Double }
        public enum Column: Sendable, Hashable { case z, kg, kana, loan, kango }

        var steep: [Double] = [0.35, 0.6, 0.9, 1.3, 1.9, 2.8], steepMid = 1.33, steepSd = 0.53
        var guess: [Double] = [0.15, 0.8, 2.2], guessW: [Double] = [0.35, 0.4, 0.25], slip: [Double] = [0.015], slipW: [Double] = [1]
        var classGuess: [Double] = [0.02, 0.05, 0.15], anyGuess = 0.05
        var levelMid = -0.3, levelSd = 2.2
        var kinds = [Kind(name: .loan, mid: 1.2, sd: 1.2), Kind(name: .kana, mid: 0.3, sd: 0.7)]
        var traits = [Trait(name: .z, sd: 0.3), Trait(name: .kg, sd: 0.15)]
        var bs = 1.6
        var doubt = 0.3
        var drift = 0.03
        var draws = 120.0, tries = 100, covShare = 0.5, aim = 0.6, aimWidth = 0.25, easy = 0.5
    }
    private static let knots = 4

    struct Entry: Codable, Sendable, Equatable {
        var i: Int, known: Bool, cls: Int, day: Double
    }
    public struct Fit: Codable, Sendable, Equatable { var n0: Int, m0: [Double] }
    public struct Saved: Codable, Sendable {
        var today: Double, log: [Entry], last: [Entry], fit: [Fit]
    }

    /// One point of the grid.
    private struct Point: Sendable {
        let s: Double, a: Int, g: Double, e: Double, lp: Double
        var m: [Double], m0: [Double], n0 = 0, l: [Double] = [], lz = 0.0, w = 0.0, at = -1
    }

    private let o: Options
    private let t: Tables
    private var dim: Int
    private var days: [Double]?
    private var log: [Entry] = []
    /// Word to its latest answer, and the words in the order they were first answered.
    private var last: [Int: Entry] = [:]
    private var order: [Int] = []
    private var off: [Double] = [], yes: [Bool] = [], gs: [Double] = [], rows: [Double] = []
    private var today = 0.0
    private var points: [Point] = []
    /// Made once after each answer, when first needed.
    private var cache = Cache()

    private final class Cache: Sendable {
        let mix = Mutex<[Mix]?>(nil)
        let draws = Mutex<[Draw]?>(nil)
    }
    private struct Mix: Sendable { var s: Double, w: Double, m: [Double], c: [Double] }
    private struct Draw: Sendable { var s: Double, e: Double, g: Double, w: Double, v: [Double], x: Double, k = 0.0, c = 0.0 }

    public init(words: WordTable) { self.init(words: words, options: Options()) }

    init(words: WordTable, options: Options) {
        self.init(blank: words, options: options)
        refit(force: true)
    }

    public init(saved: Saved, words: WordTable) {
        self.init(blank: words, options: Options())
        log = saved.log
        today = saved.today
        if !log.isEmpty {
            relayout()
            for l in log { push(l) }
        }
        for l in saved.last { remember(l) }
        // A state that does not fit this grid is fitted anew.
        guard saved.fit.count == points.count else {
            refit(force: true)
            return
        }
        for k in points.indices {
            var m = [Double](repeating: 0, count: dim)
            for d in 0..<min(dim, saved.fit[k].m0.count) { m[d] = saved.fit[k].m0[d] }
            points[k].m0 = m
            points[k].m = m
            points[k].n0 = saved.fit[k].n0
            var g = [Double](repeating: 0, count: dim)
            _ = shape(k, points[k].n0, gradient: &g)
            while points[k].at < log.count { step(k, points[k].at) }
        }
        weigh()
    }

    private init(blank words: WordTable, options: Options) {
        o = options
        t = Tables.of(words, options)
        dim = t.d
        let pr = options.steep.map { s -> Double in
            let z = (s - options.steepMid) / options.steepSd
            return s * exp(-0.5 * (z * z))
        }
        let zero = [Double](repeating: 0, count: dim)
        for (a, s) in o.steep.enumerated() {
            for (b, g) in o.guess.enumerated() {
                for (c, e) in o.slip.enumerated() {
                    points.append(Point(s: s, a: a, g: g, e: e, lp: Foundation.log(pr[a] * o.guessW[b] * o.slipW[c]), m: zero, m0: zero))
                }
            }
        }
    }

    public var saved: Saved {
        Saved(today: today, log: log, last: order.map { last[$0]! }, fit: points.map { Fit(n0: $0.n0, m0: $0.m0) })
    }

    public static func == (a: Self, b: Self) -> Bool {
        a.today == b.today && a.log == b.log && a.order == b.order && a.last == b.last
            && a.points.elementsEqual(b.points) { $0.n0 == $1.n0 && $0.m0 == $1.m0 }
    }

    private mutating func remember(_ l: Entry) {
        if last.updateValue(l, forKey: l.i) == nil { order.append(l.i) }
    }

    // MARK: Fitting

    /// Features of the next answer.
    private mutating func row(_ i: Int, _ day: Double) {
        let d0 = t.d
        off.append(Double(t.off[i]))
        for d in 0..<d0 { rows.append(Double(t.x[i * d0 + d])) }
        if days != nil {
            let v = path(today - day)
            for d in 0..<Self.knots { rows.append((Double(t.x[i * d0]) / o.levelSd) * v[d]) }
        }
    }

    private mutating func push(_ l: Entry) {
        yes.append(l.known)
        gs.append(l.cls < 0 ? o.anyGuess : o.classGuess[l.cls])
    }

    /// Level `age` days ago minus level now: random walk, linear between the knots.
    private func path(_ age: Double) -> [Double] {
        var v = [Double](repeating: 0, count: Self.knots), from = 0.0
        for d in 0..<Self.knots {
            let to = days![d]
            if to > from { v[d] = (o.drift * (to - from).squareRoot() * clamp(age - from, 0, to - from)) / (to - from) }
            from = to
        }
        return v
    }

    /// New day: ages change, and with them all rows.
    private mutating func relayout() {
        let ages = Set(log.map { today - $0.day }.filter { $0 > 0 }).sorted(), had = dim
        days = ages.isEmpty ? nil : (0..<Self.knots).map { k in
            ages[min(ages.count - 1, Int((Double((k + 1) * ages.count) / Double(Self.knots) - 1e-9).rounded(.down)))]
        }
        dim = t.d + (days != nil ? Self.knots : 0)
        off.removeAll(keepingCapacity: true)
        rows.removeAll(keepingCapacity: true)
        for l in log { row(l.i, l.day) }
        if dim != had {
            for k in points.indices {
                var m = [Double](repeating: 0, count: dim)
                for d in 0..<min(dim, had) { m[d] = points[k].m[d] }
                points[k].m = m
                points[k].m0 = [Double](repeating: 0, count: dim)
            }
        }
    }

    private func objective(_ h: Point, _ m: [Double]) -> Double {
        let dim = dim, n = log.count
        var s = 0.0
        for d in 0..<dim { s -= 0.5 * m[d] * m[d] }
        rows.withUnsafeBufferPointer { rw in
            m.withUnsafeBufferPointer { m in
                var r = 0
                for k in 0..<n {
                    var f = off[k]
                    for d in 0..<dim { f += rw[r] * m[d]; r += 1 }
                    let g = min(0.6, h.g * gs[k]), q = g + (1 - h.e - g) * sig(h.s * f)
                    s += Foundation.log(yes[k] ? q : 1 - q)
                }
            }
        }
        return s
    }

    /// Slope and curvature of a point at its centre, from the first `upto` answers. Leaves the factored curvature in `l`.
    private mutating func shape(_ index: Int, _ upto: Int, gradient: inout [Double]) -> Double {
        let dim = dim, s = points[index].s, e = points[index].e, hg = points[index].g
        var a = [Double](repeating: 0, count: dim * dim)
        var val = 0.0
        points[index].m.withUnsafeBufferPointer { m in
            a.withUnsafeMutableBufferPointer { A in
                gradient.withUnsafeMutableBufferPointer { g in
                    rows.withUnsafeBufferPointer { R in
                        for d in 0..<dim { A[d * dim + d] = 1; g[d] = -m[d]; val -= 0.5 * m[d] * m[d] }
                        for k in 0..<upto {
                            let r = k * dim
                            var f = off[k]
                            for d in 0..<dim { f += R[r + d] * m[d] }
                            let gu = min(0.6, hg * gs[k]), p = sig(s * f), q = gu + (1 - e - gu) * p, dq = (1 - e - gu) * p * (1 - p) * s
                            let v = max(1e-9, q * (1 - q)), y: Double = yes[k] ? 1 : 0
                            let slope = (dq * (y - q)) / v, w = (dq * dq) / v
                            val += Foundation.log(yes[k] ? q : 1 - q)
                            for d in 0..<dim {
                                let x = R[r + d], wx = w * x
                                g[d] += slope * x
                                for c in 0...d { A[d * dim + c] += wx * R[r + c] }
                            }
                        }
                    }
                }
            }
        }
        points[index].lz = val - 0.5 * cholesky(&a, dim)
        points[index].l = a
        points[index].at = upto
        return val
    }

    /// Fisher scoring with step halving, from the last centre; ends with the shape at the point reached.
    private mutating func fit(_ index: Int, _ steps: Int) {
        let dim = dim, n = log.count
        var g = [Double](repeating: 0, count: dim), mb = g
        var val = shape(index, n, gradient: &g)
        for _ in 0..<steps {
            forward(points[index].l, &g, dim)
            var gain = 0.0, big = 0.0, step = 1.0, found = false
            for x in g { gain += x * x }
            if gain < 1e-5 { break } // what a full step could still add to the log posterior, times two
            backward(points[index].l, &g, dim)
            for x in g { big = max(big, abs(x)) }
            if big > 3 { step = 3 / big }
            var c = 0
            while c < 8 && !found {
                for d in 0..<dim { mb[d] = points[index].m[d] + step * g[d] }
                found = objective(points[index], mb) > val
                c += 1
                step /= 2
            }
            if !found { break }
            points[index].m = mb
            val = shape(index, n, gradient: &g)
        }
        points[index].m0 = points[index].m
        points[index].n0 = n
    }

    /// One more answer without refitting: a single step from the current centre. Used between refits of a long history.
    private mutating func step(_ index: Int, _ k: Int) {
        let dim = dim, s = points[index].s, e = points[index].e, r = k * dim
        let x = Array(rows[r..<(r + dim)])
        var f = off[k], c = 0.0
        for d in 0..<dim { f += x[d] * points[index].m[d] }
        let gu = min(0.6, points[index].g * gs[k]), p = sig(s * f), q = gu + (1 - e - gu) * p, dq = (1 - e - gu) * p * (1 - p) * s
        let v = max(1e-9, q * (1 - q)), w = (dq * dq) / v
        var z = x
        forward(points[index].l, &z, dim)
        for d in 0..<dim { c += z[d] * z[d] }
        points[index].lz += Foundation.log(yes[k] ? q : 1 - q) - 0.5 * Foundation.log(1 + w * c)
        let a = (dq * ((yes[k] ? 1 : 0) - q)) / v / (1 + w * c), sw = w.squareRoot()
        var y = [Double](repeating: 0, count: dim)
        backward(points[index].l, &z, dim)
        for d in 0..<dim { points[index].m[d] += a * z[d]; y[d] = x[d] * sw }
        points[index].l.withUnsafeMutableBufferPointer { L in
            for i in 0..<dim { // rank-one update of the factor
                let l = L[i * dim + i], t = hypotJS(l, y[i]), cs = t / l, sn = y[i] / l
                L[i * dim + i] = t
                for j in stride(from: i + 1, to: dim, by: 1) {
                    L[j * dim + i] = (L[j * dim + i] + sn * y[j]) / cs
                    y[j] = cs * y[j] - sn * L[j * dim + i]
                }
            }
        }
        points[index].at = k + 1
    }

    /// Grid points that matter are fitted again after every answer (later: after every 4% more answers); the others are
    /// carried along by single steps and fitted again every tenth answer, so that none is lost for good.
    private mutating func refit(force: Bool) {
        cache = Cache()
        let n = Double(log.count)
        for k in points.indices {
            let wait = points[k].w > 1e-5 ? n / 25 - 8 : max(10, n / 12)
            if force || n - Double(points[k].n0) >= wait {
                fit(k, 12)
            } else {
                while points[k].at < log.count { step(k, points[k].at) }
            }
        }
        weigh()
    }

    private mutating func weigh() {
        var top = -Double.infinity, sum = 0.0
        for h in points { top = max(top, h.lp + h.lz) }
        for k in points.indices {
            points[k].w = exp(points[k].lp + points[k].lz - top)
            sum += points[k].w
        }
        for k in points.indices { points[k].w /= sum }
    }

    public mutating func answer(_ i: Int, known: Bool, info: AnswerInfo = .init()) {
        let day = info.day.flatMap { $0.isFinite ? $0 : nil } ?? today
        let cls = info.sentenceClass.flatMap { (0...2).contains($0) ? $0 : nil } ?? -1
        let l = Entry(i: i, known: known, cls: cls, day: day), again = last[i] != nil
        remember(l)
        if again { // a second answer is about memory, not about the level
            let fresh = Cache(), mix = cache.mix.withLock { $0 }
            fresh.mix.withLock { $0 = mix }
            cache = fresh
            return
        }
        log.append(l)
        // True if the days changed, so that everything must be fitted again.
        let moved = l.day != today && (l.day > today || days == nil)
        if moved {
            today = max(today, l.day)
            relayout()
        } else {
            row(l.i, l.day)
        }
        push(l)
        refit(force: moved)
    }

    // MARK: Using the fit

    /// One bell curve per steepness (moments of its grid points), with C C' = covariance.
    private func moments() -> [Mix] {
        cache.mix.withLock { made in
            if let made { return made }
            var mix: [Mix] = []
            let d0 = t.d
            for a in o.steep.indices {
                let hs = points.filter { $0.a == a && $0.w > 1e-5 }
                var w = 0.0
                for h in hs { w += h.w }
                if w < 0.004 { continue }
                var m = [Double](repeating: 0, count: d0), S = [Double](repeating: 0, count: d0 * d0)
                for h in hs { for d in 0..<d0 { m[d] += (h.w / w) * h.m[d] } }
                for h in hs {
                    for d in 0..<d0 {
                        var v = [Double](repeating: 0, count: dim)
                        v[d] = 1
                        forward(h.l, &v, dim)
                        backward(h.l, &v, dim)
                        for c in 0..<d0 { S[d * d0 + c] += (h.w / w) * (v[c] + (h.m[d] - m[d]) * (h.m[c] - m[c])) }
                    }
                }
                let extra = o.doubt / o.levelSd
                S[0] += extra * extra
                _ = cholesky(&S, d0)
                mix.append(Mix(s: o.steep[a], w: w, m: m, c: S))
            }
            made = mix
            return mix
        }
    }

    private func prob(_ i: Int, _ mix: [Mix]) -> Double {
        let d0 = t.d, r = i * d0
        var p = 0.0, tot = 0.0
        t.x.withUnsafeBufferPointer { X in
            for q in mix {
                q.m.withUnsafeBufferPointer { m in
                    q.c.withUnsafeBufferPointer { C in
                        var f = Double(t.off[i]), v = 0.0
                        for d in 0..<d0 {
                            f += Double(X[r + d]) * m[d]
                            var s = 0.0
                            for c in d..<d0 { s += C[c * d0 + d] * Double(X[r + c]) }
                            v += s * s
                        }
                        p += q.w / (1 + exp((-q.s * f) / (1 + 0.3927 * q.s * q.s * v).squareRoot()))
                        tot += q.w
                    }
                }
            }
        }
        return p / tot
    }

    /// Average rates over the grid.
    private func rates() -> (e: Double, g: Double) {
        var e = 0.0, g = 0.0
        for h in points { e += h.w * h.e; g += h.w * h.g }
        return (e, g)
    }

    /// P(known) of a word after its own answer.
    private func after(_ p: Double, _ l: Entry, _ rates: (e: Double, g: Double)) -> Double {
        let gu = min(0.6, rates.g * (l.cls < 0 ? o.anyGuess : o.classGuess[l.cls])), e = rates.e
        return l.known ? (p * (1 - e)) / (p * (1 - e) + (1 - p) * gu) : (p * e) / (p * e + (1 - p) * (1 - gu))
    }

    /// Draws of (steepness, rates, curve) from the mixture, with count and coverage for each.
    private func draws() -> [Draw] {
        cache.draws.withLock { made in
            if let made { return made }
            let hs = points.filter { $0.w > 0.003 }, d0 = t.d, width = dim + 1
            var out: [Draw] = []
            var tot = 0.0
            for h in hs { tot += h.w }
            let Z = fixedDraws(Int(o.draws) + 2 * points.count, width)
            var z = 0
            for h in hs {
                let k = 2 * max(1, Int(jsRound((o.draws * h.w) / tot / 2)))
                for _ in 0..<k {
                    var v = Array(Z[(z * width)..<(z * width + dim)])
                    backward(h.l, &v, dim)
                    for d in 0..<dim { v[d] += h.m[d] }
                    out.append(Draw(s: h.s, e: h.e, g: h.g, w: h.w / tot / Double(k), v: v, x: (Z[z * width + dim] * o.doubt) / o.levelSd))
                    z += 1
                }
            }
            t.cX.withUnsafeBufferPointer { cX in
                for j in out.indices {
                    let s = out[j].s, x = out[j].x
                    var K = 0.0, C = 0.0
                    out[j].v.withUnsafeMutableBufferPointer { v in
                        let v0 = v[0]
                        v[0] += x
                        var r = 0
                        for c in 0..<t.cells {
                            var f = t.cO[c]
                            for d in 0..<d0 { f += cX[r] * v[d]; r += 1 }
                            let p = sig(s * f)
                            K += t.cn[c] * p
                            C += t.cp[c] * p
                        }
                        v[0] = v0
                    }
                    out[j].k = K
                    out[j].c = C
                }
            }
            made = out
            return out
        }
    }

    /// 5%, 50% and 95% of the draws, linear between their weighted middles, each moved by `extra`.
    private func quantiles(_ values: [Double], _ weights: [Double], _ extra: Double) -> [Double] {
        let sorted = values.indices.sorted { values[$0] != values[$1] ? values[$0] < values[$1] : $0 < $1 }
        return [0.05, 0.5, 0.95].map { q -> Double in
            var c = 0.0, px = values[sorted[0]], pc = 0.0
            for j in sorted {
                let x = values[j], mid = c + weights[j] / 2
                if mid >= q { return px + (mid > pc ? ((q - pc) / (mid - pc)) * (x - px) : 0) + extra }
                px = x
                pc = mid
                c += weights[j]
            }
            return px + extra
        }
    }

    public func estimate() -> Estimate {
        var dk = 0.0, dc = 0.0
        let r = rates(), mix = moments()
        for i in order {
            let p = prob(i, mix), moved = after(p, last[i]!, r) - (t.far[i] ? 0 : p)
            dk += moved
            dc += moved * t.share[i]
        }
        let all = draws(), w = all.map(\.w), n = Double(t.n)
        let k = quantiles(all.map(\.k), w, dk).map { clamp($0, 0, n) }
        let c = quantiles(all.map(\.c), w, dc).map { clamp($0, 0, 1) }
        var band = 1
        while band < 6 && k[1] >= Double(t.bands[band - 1]) { band += 1 }
        return Estimate(known: k[1], lo: k[0], hi: k[2], coverage: c[1], covLo: c[0], covHi: c[2], level: clamp((9.9 * k[1]) / Double(max(1, t.common)), 0, 9.9), band: band)
    }

    public func predict(_ indices: [Int]) -> [Double] {
        let r = rates(), mix = moments()
        return indices.map { i in
            let p = prob(i, mix)
            return clamp(last[i].map { after(p, $0, r) } ?? p, 0, 1)
        }
    }

    public func prior(_ indices: [Int]) -> [Double] {
        let mix = moments()
        return indices.map { clamp(prob($0, mix), 0, 1) }
    }

    public func predictAll() -> [Double] { predict(Array(0..<t.n)) }

    // MARK: The next question

    /// Obscure words only when nothing else is left.
    private var untested: [Int] {
        let all = (0..<t.n).filter { last[$0] == nil }, common = all.filter { !t.far[$0] }
        return common.isEmpty ? all : common
    }

    /// A mix of easy, middling and hard words: up to tries/10 untested words from each tenth of the P(known) scale.
    private func candidates(_ free: Int, rng: inout Rng) -> [Int] {
        if free <= o.tries { return untested }
        let d0 = t.d, bins = 10, per = Int((Double(o.tries) / Double(bins)).rounded(.up))
        var v = [Double](repeating: 0, count: d0), lo = [Double](repeating: 0, count: bins - 1), out: [Int] = []
        var s = 0.0
        for q in moments() {
            s += q.w * q.s
            for d in 0..<d0 { v[d] += q.w * q.s * q.m[d] }
        }
        for k in 1..<bins { lo[k - 1] = Foundation.log(Double(k) / Double(bins - k)) }
        var bin = [[Int]](repeating: [], count: bins)
        t.x.withUnsafeBufferPointer { X in
            v.withUnsafeBufferPointer { v in
                var r = 0
                for i in 0..<t.n {
                    var f = s * Double(t.off[i])
                    for d in 0..<d0 { f += Double(X[r]) * v[d]; r += 1 }
                    var k = 0
                    while k < bins - 1 && f > lo[k] { k += 1 }
                    if !t.far[i] { bin[k].append(i) }
                }
            }
        }
        var want = 0
        for k in stride(from: bins - 1, through: 0, by: -1) { // easiest first; what a tenth cannot give is taken from the next one
            want += per
            var tried = 0
            while want > 0 && tried < 4 * per && !bin[k].isEmpty {
                let j = rng.int(bin[k].count), i = bin[k][j]
                bin[k][j] = bin[k][bin[k].count - 1]
                bin[k].removeLast()
                if last[i] == nil { out.append(i); want -= 1 }
                tried += 1
            }
        }
        return out.isEmpty ? untested : out
    }

    public func next(rng: inout Rng) -> Int {
        let free = t.n - last.count
        if free <= 0 { return 0 }
        var misses = 0
        var k = log.count - 1
        while k >= 0 && !log[k].known { misses += 1; k -= 1 }
        let seen = candidates(free, rng: &rng)
        let Q = draws()
        var mK = 0.0, mC = 0.0, vK = 0.0, vC = 0.0
        for q in Q { mK += q.w * q.k; mC += q.w * q.c }
        for q in Q { vK += q.w * ((q.k - mK) * (q.k - mK)); vC += q.w * ((q.c - mC) * (q.c - mC)) }
        let floor = misses > 0 ? min(0.9, o.easy + 0.15 * Double(misses - 1)) : 0 // after misses, something they probably know
        var best = -1, bestU = -Double.infinity
        let d0 = t.d
        // The draws side by side in one array.
        var V: [Double] = []
        V.reserveCapacity(Q.count * d0)
        for q in Q { V.append(contentsOf: q.v[0..<d0]) }
        t.x.withUnsafeBufferPointer { X in
            V.withUnsafeBufferPointer { V in
                for i in seen {
                    var y = 0.0, p = 0.0, cK = 0.0, cC = 0.0
                    let r = i * d0
                    for (j, q) in Q.enumerated() {
                        var f = Double(t.off[i])
                        for d in 0..<d0 { f += Double(X[r + d]) * V[j * d0 + d] }
                        let k = sig(q.s * f), g = min(0.6, q.g * o.anyGuess), a = g + (1 - q.e - g) * k
                        y += q.w * a
                        p += q.w * k
                        cK += q.w * a * (q.k - mK)
                        cC += q.w * a * (q.c - mC)
                    }
                    let vy = max(1e-6, y * (1 - y))
                    var U = (1 - o.covShare) * (cK * cK) / (vy * vK + 1e-12) + o.covShare * (cC * cC) / (vy * vC + 1e-15)
                    let away = (p - o.aim) / o.aimWidth
                    U *= exp(-0.5 * (away * away))
                    if p < floor { U = p - 10 } // too hard right now: of those, the easiest
                    if U > bestU { bestU = U; best = i }
                }
            }
        }
        return best
    }
}

// MARK: - Small dense algebra, row-major d x d

/// Lower factor in place; returns the log determinant of `a`.
private func cholesky(_ a: inout [Double], _ d: Int) -> Double {
    a.withUnsafeMutableBufferPointer { A in
        var ld = 0.0
        for i in 0..<d {
            for j in 0...i {
                var s = A[i * d + j]
                for k in 0..<j { s -= A[i * d + k] * A[j * d + k] }
                if i == j {
                    let root = max(s, 1e-12).squareRoot()
                    A[i * d + i] = root
                    ld += 2 * log(root)
                } else {
                    A[i * d + j] = s / A[j * d + j]
                }
            }
        }
        return ld
    }
}

private func forward(_ l: [Double], _ x: inout [Double], _ d: Int) {
    l.withUnsafeBufferPointer { L in
        x.withUnsafeMutableBufferPointer { x in
            for i in 0..<d {
                var s = x[i]
                for k in 0..<i { s -= L[i * d + k] * x[k] }
                x[i] = s / L[i * d + i]
            }
        }
    }
}

private func backward(_ l: [Double], _ x: inout [Double], _ d: Int) {
    l.withUnsafeBufferPointer { L in
        x.withUnsafeMutableBufferPointer { x in
            for i in stride(from: d - 1, through: 0, by: -1) {
                var s = x[i]
                for k in stride(from: i + 1, to: d, by: 1) { s -= L[k * d + i] * x[k] }
                x[i] = s / L[i * d + i]
            }
        }
    }
}

@inline(__always) private func sig(_ f: Double) -> Double { 1 / (1 + exp(-f)) }
@inline(__always) private func clamp(_ x: Double, _ a: Double, _ b: Double) -> Double { x < a ? a : x > b ? b : x }

/// Math.round: halves go up.
private func jsRound(_ x: Double) -> Double {
    let f = x.rounded(.down)
    return x - f >= 0.5 ? f + 1 : f
}

/// Math.hypot as V8 computes it.
private func hypotJS(_ a: Double, _ b: Double) -> Double {
    let top = max(abs(a), abs(b))
    if top == 0 { return 0 }
    var sum = 0.0, compensation = 0.0
    for x in [a, b] {
        let n = abs(x) / top, summand = n * n - compensation, preliminary = sum + summand
        compensation = (preliminary - sum) - summand
        sum = preliminary
    }
    return sum.squareRoot() * top
}

// MARK: - What is fixed for a word list

private final class Tables: Sendable {
    let n: Int, d: Int, x: [Float], off: [Float]
    let cells: Int, cX: [Double], cO: [Double], cn: [Double], cp: [Double]
    let share: [Double], bands: [Int]
    /// Band 7: obscure words. Hardly anyone knows them, so they count only once they have been answered.
    let far: [Bool], common: Int

    private struct Key: Hashable {
        var words: ObjectIdentifier, traits: [MainEstimator.Options.Trait], kinds: [MainEstimator.Options.Kind]
        var levelMid: Double, levelSd: Double, bs: Double
    }
    private struct Made { weak var words: WordTable?; let tables: Tables }
    private static let made = Mutex<[Key: Made]>([:])

    static func of(_ words: WordTable, _ o: MainEstimator.Options) -> Tables {
        let key = Key(words: ObjectIdentifier(words), traits: o.traits, kinds: o.kinds, levelMid: o.levelMid, levelSd: o.levelSd, bs: o.bs)
        return made.withLock { made in
            if let m = made[key], m.words === words { return m.tables }
            made = made.filter { $0.value.words != nil }
            let tables = Tables(words, o)
            made[key] = Made(words: words, tables: tables)
            return tables
        }
    }

    /// The kanji test of main.js, on UTF-16 units as its regular expression works (its second range starts at U+8C48).
    private static func hasKanji(_ w: String) -> Bool { w.utf16.contains { ($0 >= 0x3400 && $0 <= 0xFAFF) || $0 == 0x3005 } }

    private init(_ words: WordTable, _ o: MainEstimator.Options) {
        let N = words.count, u = words.b.map { $0 / 2 }
        let kanji = words.w.map(Self.hasKanji)
        // Ratings are kept as Float; the shortest text of one gives back the number that was written.
        let rating = words.ratings.map { $0.kg.isNaN ? 0 : Double("\($0.kg)")! }
        var kgMean = 0.0, nk = 0
        for i in 0..<N where kanji[i] { nk += 1; kgMean += rating[i] }
        kgMean /= Double(max(1, nk))
        func column(_ c: MainEstimator.Options.Column) -> [Double] { // raw ratings; higher = harder or "is one"
            switch c {
            case .z: words.zipf.map { (3.6 - $0) / 0.62 }
            case .kg: (0..<N).map { kanji[$0] ? rating[$0] - kgMean : 0 }
            case .kana: (0..<N).map { kanji[$0] || words.origin[$0] == "gairaigo" ? 0 : 1 }
            case .loan: words.origin.map { $0 == "gairaigo" ? 1 : 0 }
            case .kango: words.origin.map { $0 == "kango" ? 1 : 0 }
            }
        }
        var feats: [[Double]] = []
        for trait in o.traits where trait.sd > 0 {
            if let v = Self.beyond(column(trait.name), u) { feats.append(v.map { -$0 * trait.sd }) }
        }
        var easier = [Double](repeating: 0, count: N)
        for kind in o.kinds {
            let v = column(kind.name)
            feats.append(v.map { $0 * kind.sd })
            for i in 0..<N { easier[i] += v[i] * kind.mid }
        }
        let D = 1 + feats.count, h = 0.2 * o.bs * o.bs
        var X = [Float](repeating: 0, count: N * D), off = [Float](repeating: 0, count: N)
        for i in 0..<N {
            let r = ((1 + 1.17 * h) / (1 + h * (words.bs[i] * words.bs[i]))).squareRoot()
            off[i] = Float(r * (o.levelMid - u[i] + easier[i]))
            X[i * D] = Float(r * o.levelSd)
            for d in 1..<D { X[i * D + d] = Float(r * feats[d - 1][i]) }
        }
        // cells of similar words, for totals
        var sp = 0.0
        for p in words.p { sp += p }
        let kana = column(.kana), loan = column(.loan), kango = column(.kango), kg = column(.kg)
        struct Cell: Hashable { var kind: Double, kg: Bool, u: Double, z: Double }
        var at: [Cell: Int] = [:], cn: [Double] = [], cp: [Double] = [], cellOf = [Int](repeating: -1, count: N)
        let far = words.band.map { $0 > 6 }
        for i in 0..<N where !far[i] {
            let key = Cell(kind: kana[i] + 2 * loan[i] + 4 * kango[i], kg: kg[i] > 0.5, u: jsRound(u[i] * 4), z: jsRound(min(words.zipf[i], 6) * 2.5))
            let c: Int
            if let had = at[key] {
                c = had
            } else {
                c = at.count
                at[key] = c
                cn.append(0)
                cp.append(0)
            }
            cn[c] += 1
            cp[c] += words.p[i] / sp
            cellOf[i] = c
        }
        let M = at.count
        var cX = [Double](repeating: 0, count: M * D), cO = [Double](repeating: 0, count: M)
        for i in 0..<N where !far[i] {
            let c = cellOf[i]
            cO[c] += Double(off[i]) / cn[c]
            for d in 0..<D { cX[c * D + d] += Double(X[i * D + d]) / cn[c] }
        }
        var bands = [0, 0, 0, 0, 0, 0]
        for level in words.band where level <= 6 { bands[min(max(level - 1, 0), 5)] += 1 }
        for k in 1..<6 { bands[k] += bands[k - 1] }
        (n, d, x, self.off, cells, self.cX, self.cO, self.cn, self.cp) = (N, D, X, off, M, cX, cO, cn, cp)
        share = words.p.map { $0 / sp }
        self.bands = bands
        self.far = far
        common = far.count { !$0 }
    }

    /// What a rating says beyond b: residual of a regression on b and b^2, scaled to sd 1. nil if nothing is left.
    private static func beyond(_ values: [Double], _ u: [Double]) -> [Double]? {
        var v = values
        let N = v.count
        var q = [[Double](repeating: 1, count: N), u, u.map { $0 * $0 }]
        for a in 0..<3 {
            for c in 0..<a {
                var s = 0.0
                for i in 0..<N { s += q[a][i] * q[c][i] }
                for i in 0..<N { q[a][i] = q[a][i] - s * q[c][i] }
            }
            var n = 0.0
            for x in q[a] { n += x * x }
            n = n.squareRoot()
            q[a] = q[a].map { n > 1e-9 ? $0 / n : 0 }
            var s = 0.0
            for i in 0..<N { s += v[i] * q[a][i] }
            for i in 0..<N { v[i] = v[i] - s * q[a][i] }
        }
        var n = 0.0
        for x in v { n += x * x }
        n = (n / Double(N)).squareRoot()
        return n > 1e-3 ? v.map { clamp($0 / n, -4, 4) } : nil
    }
}

// MARK: - Draws

/// Fixed bell-shaped draws in +/- pairs: the same for everybody, so the numbers shown do not jitter by themselves.
private let drawsMade = Mutex<[[Int]: [Double]]>([:])

private func fixedDraws(_ n: Int, _ D: Int) -> [Double] {
    drawsMade.withLock { made in
        if let z = made[[n, D]] { return z }
        let primes: [Double] = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53]
        var Z = [Double](repeating: 0, count: n * D)
        for d in 0..<D {
            let a = (primes[d % 16] + Double(d >> 4)).squareRoot().truncatingRemainder(dividingBy: 1)
            for i in stride(from: 0, to: n, by: 2) {
                let v = probit((Double(i / 2 + 1) * a + 0.5 * a).truncatingRemainder(dividingBy: 1))
                Z[i * D + d] = v
                if i + 1 < n { Z[(i + 1) * D + d] = -v }
            }
        }
        made[[n, D]] = Z
        return Z
    }
}

/// Acklam's inverse normal, good to 1e-9 relative in the middle, 1e-4 far out.
private func probit(_ value: Double) -> Double {
    let p = clamp(value, 1e-6, 1 - 1e-6)
    if p > 0.5 { return -probit(1 - p) }
    if p < 0.02425 {
        let q = (-2 * log(p)).squareRoot()
        let top = ((((-7.784894002430293e-3 * q - 0.3223964580411365) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783
        return top / ((((7.784695709041462e-3 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1)
    }
    let q = p - 0.5, r = q * q
    let top = (((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r + 138.357751867269) * r - 30.66479806614716) * r + 2.506628277459239) * q
    return top / (((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r + 66.80131188771972) * r - 13.28068155288572) * r + 1)
}
