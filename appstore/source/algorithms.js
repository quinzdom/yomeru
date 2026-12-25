// The algorithms trailer. Curves, words and numbers come from algorithms.json (algorithms_data.mjs: the app's real engine).
const GREEN = '#4cb37e', L0 = 90
/** Text that shrinks to fit. */
function fitText(s, x, y, size, o = {}) { const max = o.max ?? W - 140; g.font = `${o.weight ?? 700} ${size}px ${o.font ?? SANS}`; const w = Math.max(...s.split('\n').map(l => g.measureText(l).width)); text(s, x, y, w > max ? size * max / w : size, o) }
function algorithms(t) {
  const S = TL.scenes, keys = Object.keys(S); let k = 0; while (k + 1 < keys.length && t >= S[keys[k + 1]]) k++
  const name = keys[k], s = S[name], end = S[keys[k + 1]] ?? TL.total
  const bg = { hook: BLUE, words: '#000', level: '#000', teach: BLUE, sentence: '#fff', memory: GREEN, feed: '#000', loop: '#000', end: BLUE }[name], ink = bg === '#000' ? '#fff' : '#000'
  rect(bg, 0, 0, W, H)
  const u = t - s, len = end - s // seconds into the scene
  const cap = (str, a, b, y = 1590, size = 66) => { const q = out(p(u, a, .4)); fitText(str, W / 2, y + 30 * (1 - q), size, { fill: ink, alpha: Math.min(q, 1 - p(u, b - .25, .25)) }) }
  const head = (n, str) => { const q = out(p(u, 0, .45)); g.save(); g.globalAlpha = q; g.translate(-60 * (1 - q), 0); rect(ink, L0, 150, 110, 110); text(n, L0 + 55, 209, 76, { fill: bg }); fitText(str, L0 + 145, 209, 78, { fill: ink, align: 'left', max: W - 2 * L0 - 145 }); g.restore() }
  const line = (pts, color, w = 6, dash = []) => { g.save(); g.strokeStyle = color; g.lineWidth = w; g.lineJoin = g.lineCap = 'round'; g.setLineDash(dash); g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); g.restore() }
  ;({ hook, words, level, teach, sentence, memory, feed, loop, end: finish })[name]()
  if (t < .4) rect(`rgba(0,0,0,${1 - p(t, 0, .4)})`, 0, 0, W, H)

  function hook() { screen('uutsu'); rect(BLUE, 0, 1100, W, 820); cap('One sentence. One tap.', .4, 3.4, 1290, 88); cap('Here is everything\nthat happens behind it.', 3.5, 7.2, 1290, 88) }

  function words() {
    head('1', 'Every word gets a difficulty')
    const [b0, b1] = D.bRange, xb = b => L0 + (W - 2 * L0) * clamp((b - b0) / (b1 - b0)), q = io(p(u, 2.2, 2.2)), show = p(u, .3, 1.2)
    D.cloud.forEach(([b, z], i) => { const a = p(show, rand(i) * .7, .3); if (!a) return; const x = lerp(L0 + (W - 2 * L0) * rand(i + .5), xb(b), q), r = rand(i + 7) + rand(i + 8) + rand(i + 9) - 1.5, y = lerp(420 + 640 * rand(i + 3), 740 + r * 330, q); g.globalAlpha = a * .75; rect(q > .5 ? `rgb(${lerp(255, 0, (x - L0) / (W - 2 * L0))},${lerp(255, 145, (x - L0) / (W - 2 * L0))},255)` : '#fff', x, y, 6, 6); g.globalAlpha = 1 })
    if (u > 4) { const a = p(u, 4, .5); text('easy', L0, 1290, 46, { align: 'left', weight: 300, alpha: a }); text('hard', W - L0, 1290, 46, { align: 'right', weight: 300, alpha: a }); g.globalAlpha = a; rect('#fff', L0, 1238, W - 2 * L0, 3); g.globalAlpha = 1
      D.examples.filter(e => ['時間', '挨拶', '憂鬱', '蜻蛉'].includes(e.w)).forEach((e, i) => { const r = out(p(u, 4.4 + i * .35, .4)), x = clamp(xb(e.b), L0 + 75, W - L0 - 75), y = [900, 780, 640, 520][i]; if (!r) return; g.save(); g.globalAlpha = r; rect('#fff', x - 1.5, y, 3, 1238 - y); rect('#000', x - 82, y - 52, 164, 104); g.strokeStyle = '#fff'; g.lineWidth = 4; g.strokeRect(x - 82, y - 52, 164, 104); text(e.w, x, y + 2, 66, { font: JP }); g.restore() }) }
    cap('More than 200,000 words.', .5, 2.9); cap('How common is it?\nHow hard are its kanji?', 3, 5.3); cap('How do teachers rank it?', 5.4, 7.3); cap('Which words did real learners miss?', 7.4, 9.5); cap('For rarer words: how many adults\nprobably know it?', 9.6, 12.2)
  }

  function level() {
    head('2', 'Finding out what you can read')
    const top = 470, base = 960, x = f => L0 + (W - 2 * L0) * f, y = v => base - (base - top) * v, [b0, b1] = D.bRange, A = TL.ask
    let n = 0; while (n < A.length && t >= A[n]) n++ // n: the question on screen
    const slow = n <= 6, since = n ? t - A[n - 1] : 0, hit = slow ? .75 : .15, q = n ? io(clamp((since - hit) / (slow ? .4 : .14))) : 0
    const a = D.steps[Math.max(0, n - 1)], b = D.steps[n], mix = key => lerp(a[key], b[key], q), done = n === A.length && since > .4
    g.globalAlpha = p(u, .3, .5); rect('#444', L0, base, W - 2 * L0, 3); rect('#444', L0, top, W - 2 * L0, 3); g.globalAlpha = 1
    text('100%', L0, top - 34, 36, { align: 'left', weight: 300, alpha: p(u, .3, .5) }); text('easy', L0, base + 44, 36, { align: 'left', weight: 300, alpha: p(u, .3, .5) }); text('hard', W - L0, base + 44, 36, { align: 'right', weight: 300, alpha: p(u, .3, .5) })
    const grow = p(u, .6, 1.6), pts = b.curve.map((v, i) => [x((i + .5) / b.curve.length), v === null ? null : y(lerp(a.curve[i], v, q))]).filter(z => z[1] !== null); line(pts.slice(0, Math.max(2, Math.ceil(pts.length * grow))), BLUE, 12)
    for (let i = 1; i <= n; i++) { const w = D.steps[i]; if (i === n && since < hit) continue; const px = x(clamp((w.b - b0) / (b1 - b0))), py = w.ok ? top : base; g.beginPath(); g.arc(px, py, 13, 0, 7); g.fillStyle = w.ok ? GREEN : '#000'; g.fill(); g.lineWidth = 5; g.strokeStyle = w.ok ? GREEN : '#ff5a4f'; g.stroke() }
    if (n && !done) { const px = clamp(x((b.b - b0) / (b1 - b0)), L0 + 130, W - L0 - 130), py = lerp(y(b.p), b.ok ? top : base, q), size = 62, w = b.w.length * size + 44; rect(since < hit ? '#fff' : b.ok ? GREEN : '#ff5a4f', px - w / 2, py - 52, w, 104); text(b.w, px, py + 3, size, { font: JP, fill: '#000' }) }
    if (u > 2.4) { // the count
      const al = p(u, 2.4, .5), X0 = v => L0 + (W - 2 * L0) * v / D.counted, yb = 1360; g.globalAlpha = al; rect('#333', L0, yb, W - 2 * L0, 26); rect(BLUE, X0(mix('lo')), yb, X0(mix('hi')) - X0(mix('lo')), 26); rect('#fff', X0(mix('known')) - 4, yb - 14, 8, 54); g.globalAlpha = 1
      const v = Math.round(mix('known') / 1000) * 1000; text(`${v.toLocaleString('en-US')} words`, W / 2, 1200, 110, { alpha: al }); text(n ? `${Math.min(n, 25)} answer${n > 1 ? 's' : ''}` : 'no answers yet', W / 2, 1290, 44, { alpha: al, weight: 300 })
      if (u > 19) { const r = p(u, 19, .5), xr = X0(D.real); g.globalAlpha = r; rect(GREEN, xr - 4, yb - 14, 8, 54); g.globalAlpha = 1; text(`the true number: ${D.real.toLocaleString('en-US')}`, clamp(xr, L0 + 230, W), yb + 80, 40, { fill: GREEN, alpha: r }) }
    }
    cap('For each word, the chance that you can read it.', .5, 4.7); cap('It asks the word whose answer\nnarrows the range most.', 4.8, 8.8); cap('Usually one you have\nabout a 60% chance of reading.', 8.9, 12); cap('Lucky guesses and slips\nare part of the maths.', 12.1, 14.2); cap('Rare words and hard kanji\ncount differently for each person.', 14.3, 16.7); cap('18 versions of you compete\nto explain your answers.', 16.8, 18.9); cap('An invented learner.\nThe truth is inside the range.', 19, 22.6); cap('94 real learners: off by about 5%\nof the word list after 40 questions.', 22.7, len)
  }

  function teach() {
    head('3', 'Choosing what to teach')
    const f = out(p(u, .4, .5)); g.save(); g.globalAlpha = f
    text('how common it is  ×  chance it’s new', W / 2, 420, 54, {fill: '#000'}); rect('#000', 170, 468, W - 340, 5); text('seconds it takes to learn', W / 2, 520, 54, { fill: '#000' }); g.restore()
    const best = D.teach[0].v, pick = [[...D.skip].find(r => r.w === '人'), D.rare[0], D.teach.find(r => r.w === '開催'), D.teach.find(r => r.w === '情報'), D.teach[0]]
    pick.forEach((r, i) => { const a = 2.2 + i * 1.5, q = out(p(u, a, .4)); if (!q) return; const y = 690 + i * 165, skip = r.p > .9, full = W - 2 * L0; g.save(); g.globalAlpha = q * (skip && u > a + .9 ? .4 : 1); g.translate(60 * (1 - q), 0)
      const win = i === 4 && u > a + .9; rect('#000', L0, y - 56, r.w.length * 76 + 24, 100); text(r.w, L0 + 12, y - 3, 76, { font: JP, align: 'left', fill: '#fff' })
      text(`${Math.round(r.p * 100)}% you know it  ·  ${r.per >= 10 ? Math.round(r.per).toLocaleString('en-US') : r.per} per million  ·  ${r.sec} s`, W - L0, y - 26, 36, { fill: '#000', weight: 300, align: 'right' })
      const b = (W - 2 * L0 - 200) * Math.max(.004, r.v / best) * out(p(u, a + .3, .6)); rect('rgba(0,0,0,.18)', L0 + 200, y + 10, full - 200, 30); if (!skip) rect(win ? '#fff' : '#000', L0 + 200, y + 10, b, 30); if (skip) text('over 90%: skipped', L0 + 212, y + 26, 30, { fill: '#000', align: 'left', alpha: p(u, a + .9, .3) })
      g.restore() })
    cap('Every new word has a price and a value.', .5, 3.6); cap('Too rare: worth little for now.', 3.8, 5.6); cap('Common, and probably new to you:\nthat one is next.', 8.8, 11.5); cap('Missed one that’s far too hard?\nIt waits at least 30 days.', 11.6, len)
  }

  function sentence() {
    head('4', 'Choosing the sentence'); const list = [D.sentences['躊躇'].at(-1), ...D.sentences['躊躇'].slice(0, 2)].sort((a, b) => b.unknown - a.unknown)
    list.forEach((r, i) => { const a = 1.2 + i * 1.3, q = out(p(u, a, .4)), win = i === 2 && u > 5.4, y = 560 + i * 290, size = Math.min(60, (W - 2 * L0 - 60) / r.text.length); if (!q) return; g.save(); g.globalAlpha = q * (u > 5.4 && !win ? .3 : 1); g.translate(0, 40 * (1 - q)); if (win) rect(BLUE, L0 - 30, y - 100, W - 2 * L0 + 60, 230)
      let x = W / 2 - r.text.length * size / 2; [...r.text].forEach((c, j) => { const on = j >= r.start && j < r.start + r.len; if (j === r.start) rect('#000', x + j * size - 2, y - size * .62, size * r.len + 4, size * 1.2); text(c, x + (j + .5) * size, y, size, { font: JP, fill: on ? '#fff' : '#000' }) })
      text(`unknown words around it: ${r.unknown.toFixed(1)}`, W / 2, y + 84, 40, { fill: '#000', weight: 300 }); g.restore() })
    cap('All written by people, never generated.', .5, 3.4); cap('Only the marked word should be new.', 3.5, 6.3); cap('Other hard words get their reading\non top.', 6.4, 9); cap('And next time, a different sentence.', 9.1, len)
  }

  function memory() {
    head('5', 'Remembering it'); const R = TL.review.map(r => r - s), top = 520, base = 1120, y = v => base - (base - top) * (v - .6) / .4, M = D.memory
    for (const [v, l] of [[1, '100%'], [.85, '85%'], [.75, '75%'], [.6, '60%']]) { line([[L0 + 110, y(v)], [W - L0, y(v)]], 'rgba(0,0,0,.45)', 3, v < 1 ? [12, 12] : []); text(l, L0, y(v), 40, { fill: '#000', align: 'left', weight: 300 }) }
    rect('#000', L0 + 110, base, W - 2 * L0 - 110, 4); text('time', W - L0, base + 40, 36, { fill: '#000', weight: 300, align: 'right' }); text('chance that you remember', L0 + 110, top - 60, 40, { fill: '#000', weight: 300, align: 'left' })
    // each stretch between two reviews gets a width that grows with the logarithm of its length
    const t0 = i => i ? R[i - 1] : .9, wide = M.slice(0, 8).map(m => 1 + Math.log10(1 + m.gap * 24) * .55), shown = i => wide.slice(0, i).reduce((a, b) => a + b, 0); let n = 0; while (n < 7 && u >= t0(n + 1)) n++
    const now = clamp((u - t0(n)) / ((R[n] ?? len) - t0(n))), span = Math.max(4.2, shown(n) + wide[n] * io(now)), x = v => L0 + 110 + (W - 2 * L0 - 120) * v / span
    if (u > .9) for (let i = 0; i <= n; i++) { const c = M[i].curve, e = i < n ? 1 : now, pts = c.map((v, j) => [x(shown(i) + wide[i] * j / 40), y(v)]).slice(0, Math.max(2, Math.ceil(41 * e))); line(pts, '#000', 9); if (i < n) { const px = x(shown(i + 1)); line([[px, y(c[40])], [px, y(1)]], '#fff', 6); g.beginPath(); g.arc(px, y(1), 13, 0, 7); g.fillStyle = '#fff'; g.fill() } }
    const m = M[Math.min(n, 7)], gap = m.gap < 1 / 24 ? `${Math.max(1, Math.round(m.gap * 1440))} minute` : m.gap < 1 ? `${Math.round(m.gap * 24)} hours` : m.gap < 1.5 ? '1 day' : `${Math.round(m.gap)} days`
    if (u > .9) { text(n ? 'read. Next time in' : 'missed. Next time in', W / 2, 1255, 46, { fill: '#000', weight: 300 }); text(gap, W / 2, 1365, 140, { fill: '#000', scale: 1 + .08 * (1 - out(p(u, t0(n), .3))) }) }
    cap('You miss a word. It fades fast.', .9, 3); cap('Just before it’s gone, it comes back.', 3.1, 6.6); cap('Read it, and it fades more slowly.', 6.7, 10); cap('Two memories in one:\na fast one and a slow one.', 10.1, 13.4); cap('Its 34 settings were fitted to words\nthat 120 real learners missed.', 13.5, 17.6); cap('The model is called FSRS-7.', 17.7, len)
  }

  function feed() {
    head('6', 'One feed'); const cols = 10, size = 82, gapx = 90, x0 = W / 2 - (cols * gapx - 8) / 2; const C = { level: '#fff', teach: BLUE, review: GREEN }
    D.stream.slice(0, 60).forEach(([, kind, w, , ok], i) => { const q = p(t, TL.tiles[i], .15); if (!q) return; const x = x0 + (i % cols) * gapx, y = 370 + Math.floor(i / cols) * gapx, z = back(q); g.save(); g.translate(x + size / 2, y + size / 2); g.scale(z, z); rect(C[kind], -size / 2, -size / 2, size, size); text(ok ? '✓' : '×', 0, 4, 50, { fill: '#000', font: '"Hiragino Sans"' }); g.restore() })
    ;[['#fff', 'Measuring'], [GREEN, 'Review'], [BLUE, 'New word']].forEach(([c, l], i) => { const a = p(u, .8, .4), x = L0 + 10 + i * 320; g.globalAlpha = a; rect(c, x, 960, 40, 40); g.globalAlpha = 1; text(l, x + 58, 982, 42, { align: 'left', weight: 300, alpha: a }) })
    ;['First, 25 cards to find your level', 'Reviews that are due, common words first', 'One late check of words you just got by', 'Then new words', 'Every 20th first meeting measures again'].forEach((l, i) => { const q = out(p(u, 1.6 + i * 1.5, .4)); text(String(i + 1), L0 + 20, 1110 + i * 82, 50, { alpha: q, fill: '#8a8a8a' }); fitText(l, L0 + 70 + 30 * (1 - q), 1110 + i * 82, 46, { align: 'left', alpha: q, max: W - 2 * L0 - 70 }) })
    cap('The first 60 cards of our learner.\nNo modes. Nothing to choose.', 3, len, 1620, 60)
  }

  function loop() {
    const a = out(p(u, .2, .5)), one = u < 5.2, f = one ? 1 : 1 - p(u, 5.2, .3)
    if (f > 0) { g.save(); g.globalAlpha = f; cap('While you read one card…', .2, 5.4, 260, 70); const q = out(p(u, 1.5, .6)); g.save(); g.globalAlpha = f * q; phone('uutsu2', W / 2 - 330, 900 + 200 * (1 - q), 330, '#444'); phone('kumo', W / 2 + 330, 900 + 200 * (1 - q), 330, '#444'); text('if you miss', W / 2 - 330, 1330, 42, { weight: 300 }); text('if you read it', W / 2 + 330, 1330, 42, { weight: 300 }); g.restore(); g.save(); g.globalAlpha = f * a; phone('uutsu', W / 2, 860, 400, '#fff'); g.restore(); cap('…both next cards are already chosen.', 1.7, 5.4); g.restore() }
    if (!one) { const q = out(p(u, 5.4, .5)); text('+33 to 43%', W / 2, 760, 185, { fill: BLUE, alpha: q, scale: lerp(.8, 1, back(p(u, 5.4, .4))) }); text('more words kept after 90 days', W / 2, 930, 66, { alpha: q }); text('than a level test followed by\na list of common words', W / 2, 1060, 50, { alpha: p(u, 6.2, .4), weight: 300 }); text('measured on simulated learners', W / 2, 1220, 40, { alpha: p(u, 6.8, .4), weight: 300, fill: '#9a9a9a' }) }
  }

  function finish() { const q = p(u, 0, .4); icon(W / 2, 640, 330 * back(q)); text('よめる', W / 2, 960, 170, { font: JP, fill: '#000', alpha: p(u, .3, .3) }); cap('All of that,\nso you only have to read.', .8, 30, 1220, 66); if (u < .25) rect(`rgba(255,255,255,${1 - p(u, 0, .25)})`, 0, 0, W, H); rect(`rgba(0,0,0,${p(t, TL.total - .8, .75)})`, 0, 0, W, H) }
}
