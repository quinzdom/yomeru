// Renders one trailer from trailers.html, frame by frame, with headless Chrome, and joins it with its sound.
// node render.mjs brainrot|tasteful|best [width=886] [--at 1.5,4,9 out.png]   (--at: a contact sheet of single frames)
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, extname, normalize } from 'node:path'
const here = import.meta.dirname, [name, ...rest] = process.argv.slice(2), at = rest.indexOf('--at')
const width = at === 0 ? (name === "algorithms" ? 1080 : 886) : +(rest[0] ?? 886), height = 1920, fps = 30
const type = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.otf': 'font/otf' }
const server = createServer((q, r) => {
  try { const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)); r.setHeader('content-type', type[extname(p)] ?? 'application/octet-stream'); r.end(readFileSync(join(here, p))) } catch { r.statusCode = 404; r.end() }
}).listen(0, '127.0.0.1')
await new Promise(r => server.once('listening', r))
const profile = mkdtempSync(join(tmpdir(), 'trailer-'))
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const base = await new Promise(r => { let s = ''; chrome.stderr.on('data', d => { s += d; const m = s.match(/ws:\/\/([^/]+)\//); if (m) r(m[1]) }) })
const page = (await (await fetch(`http://${base}/json/list`)).json()).find(p => p.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r })
let id = 0; const waiting = new Map()
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { waiting.get(m.id)(m); waiting.delete(m.id) } }
const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const js = async expression => { const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (m.result.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 900)); return m.result.result.value }
let failed
try {
  await send('Page.enable'); await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/trailers.html` })
  for (let i = 0; i < 100 && !await js('typeof ready !== "undefined"'); i++) await new Promise(r => setTimeout(r, 100))
  const total = await js(`ready(${JSON.stringify(name)}, ${width}, ${height})`)
  const frame = async t => Buffer.from(await js(`frame(${t})`), 'base64')
  if (at >= 0) {
    const ts = rest[at + 1].split(',').map(Number), dir = mkdtempSync(join(tmpdir(), 'sheet-'))
    for (const [i, t] of ts.entries()) writeFileSync(join(dir, `${String(i).padStart(3, '0')}.jpg`), await frame(t))
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dir, '%03d.jpg'), '-vf', `scale=250:-1,tile=8x${Math.ceil(ts.length / 8)}:padding=4`, '-frames:v', '1', rest[at + 2]]); rmSync(dir, { recursive: true })
  } else {
    const out = join(here, '..', 'trailers', `${name}-${width}x${height}.mp4`)
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-', '-i', join(here, `${name}.wav`), '-vf', 'scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.0', '-preset', 'medium', '-crf', '17', '-maxrate', '12M', '-bufsize', '20M', '-c:a', 'aac', '-b:a', '256k', '-ar', '44100', '-t', String(total), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] })
    const done = new Promise(r => ff.on('close', r))
    for (let i = 0; i < Math.round(total * fps); i++) if (!ff.stdin.write(await frame(i / fps))) await new Promise(r => ff.stdin.once('drain', r))
    ff.stdin.end(); if (await done) throw new Error('ffmpeg failed'); console.log(out)
  }
} catch (e) { failed = e } finally { ws.close(); const gone = new Promise(r => chrome.once('exit', r)); chrome.kill(); await gone; server.close(); try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) } catch {} }
if (failed) { console.error(failed); process.exit(1) }
