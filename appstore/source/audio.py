"""Makes the soundtracks of the three trailers (all synthesised here) and timeline.json, which trailers.html follows.
Run: python3 audio.py     Needs numpy, ffmpeg and macOS `say`."""
import json, os, subprocess, wave
import numpy as np
os.chdir(os.path.dirname(os.path.abspath(__file__)))
R = 44100
rng = np.random.default_rng(7)

def read(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '1', '-ar', str(R), '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).astype(float)
def voice(name, text, who='Samantha', rate=215):
    path = 'vo/%s.aiff' % name
    subprocess.run(['say', '-v', who, '-r', str(rate), '-o', path, text], check=True)
    x = read(path)
    loud = np.flatnonzero(abs(x) > 0.01)
    x = x[loud[0]:loud[-1] + 1]
    return x / abs(x).max()

class Mix:
    def __init__(s, seconds): s.x = np.zeros((int(seconds * R), 2)); s.n = len(s.x)
    def add(s, t, y, gain=1.0, pan=0.0):
        i = int(t * R)
        if i >= s.n: return
        y = y[:s.n - i]
        s.x[i:i + len(y), 0] += y * gain * min(1, 1 - pan); s.x[i:i + len(y), 1] += y * gain * min(1, 1 + pan)
def T(d): return np.arange(int(d * R)) / R
def midi(n): return 440 * 2 ** ((n - 69) / 12)
def kick(d=0.35, top=170): t = T(d); return np.tanh(2.2 * np.sin(2 * np.pi * (48 * t + (top - 48) / 30 * (1 - np.exp(-30 * t)))) * np.exp(-9 * t))
def bass(n, d, drive=3.0): t = T(d); f = midi(n); return np.tanh(drive * np.sin(2 * np.pi * f * t)) * np.exp(-1.6 * t) * np.minimum(1, (d - t) / 0.02)
def noise(d, decay): t = T(d); return rng.normal(size=len(t)) * np.exp(-decay * t)
def high(y): return np.diff(y, prepend=0) * 0.7
def hat(d=0.05): return high(high(noise(d, 80)))
def clap(): y = np.zeros(int(0.25 * R)); [np.add.at(y, np.arange(int(o * R), len(y)), noise(0.25, 22)[:len(y) - int(o * R)]) for o in (0, 0.011, 0.022)]; return high(y) * 0.5
def bell(n, d=0.35): t = T(d); f = midi(n); return np.sin(2 * np.pi * f * 1.5 * t + 1.8 * np.sin(2 * np.pi * f * 2.76 * t) * np.exp(-9 * t)) * np.exp(-9 * t)
def cow(n, d=0.24): t = T(d); f = midi(n); return np.tanh(1.6 * (np.sign(np.sin(2 * np.pi * f * t)) + np.sign(np.sin(2 * np.pi * f * 1.504 * t))) / 2) * np.exp(-11 * t)
def piano(n, d=4.0):
    t = T(d); f = midi(n); y = np.zeros(len(t))
    for k in range(1, 8): y += np.sin(2 * np.pi * f * k * np.sqrt(1 + 4e-4 * k * k) * t) * np.exp(-t * (0.7 + 0.55 * k) * (f / 220) ** 0.4) / k ** 1.7
    return y * np.minimum(1, t / 0.004) * np.minimum(1, (d - t) / 0.1)
def pad(ns, d):
    t = T(d); y = sum(np.sin(2 * np.pi * midi(n) * (1 + e) * t + p) + 0.25 * np.sin(4 * np.pi * midi(n) * (1 + e) * t) for n in ns for e, p in ((-0.002, 0), (0.002, 1)))
    return y / len(ns) * np.minimum(1, t / (d * 0.3)) * np.minimum(1, (d - t) / (d * 0.3))
def whoosh(d=0.35):
    y, t = noise(d, 0), T(d); a = 0.02 + 0.25 * (t / d); o = np.zeros(len(y)); v = 0.0
    for i in range(len(y)): v += a[i] * (y[i] - v); o[i] = v
    return o * np.sin(np.pi * t / d) ** 2
def riser(d): t = T(d); return (0.5 * np.sin(2 * np.pi * (200 * t + 500 * t ** 2 / d)) + 0.4 * noise(d, 0)) * (t / d) ** 2
def boom(): t = T(1.6); return np.tanh(3 * np.sin(2 * np.pi * (38 * t + 3 * (1 - np.exp(-12 * t))))) * np.exp(-2.6 * t)
def ding(known=True):
    """The app's own sound (Chime.swift)."""
    t = T(0.32); y = np.zeros(len(t))
    for start, f, loud in ([(0, 783.99, .7), (.055, 1174.66, 1)] if known else [(0, 293.66, 1)]):
        u = np.maximum(0, t - start); y += (t >= start) * loud * np.minimum(1, u / .003) * (np.sin(2 * np.pi * f * u) * np.exp(-22 * u) + .25 * np.sin(8 * np.pi * f * u) * np.exp(-90 * u))
    return y
def reverb(x, d=2.4, wet=0.3):
    n = int(d * R); ir = rng.normal(size=(n, 2)) * np.exp(-np.arange(n) / R * 6.9 / d)[:, None]; size = 1 << int(np.ceil(np.log2(len(x) + n)))
    y = np.fft.irfft(np.fft.rfft(x, size, axis=0) * np.fft.rfft(ir, size, axis=0), size, axis=0)[:len(x)]
    return x + wet * y / abs(y).max() * abs(x).max()
def save(name, x, level=0.89, fade=0.6):
    f = int(fade * R); x[-f:] *= np.linspace(1, 0, f)[:, None]
    x = np.tanh(x / abs(x).max() * 1.25) ; x = x / abs(x).max() * level
    with wave.open(name + '.wav', 'wb') as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(R); w.writeframes((x * 32767).astype('<i2').tobytes())

line = {}

# 1. Brain rot: 150 bpm, voice on top.
SAY = [('a', 'P O V. You studied Japanese for five years.', 0.0), ('b', "Bro, what does this say?", 0.0), ('c', 'Um. Fish?', 0.12), ('d', "It's saba. Mackerel. You are cooked.", 0.2),
       ('e', 'This app finds every word you cannot read.', 0.15), ('f', 'Know it? Swipe up.', 0.1), ('g', 'No clue? Swipe left.', 0.1), ('h', 'Up. Up. Up. Left. Up.', 0.1),
       ('i', 'Plus one thousand aura.', 0.1), ('j', 'It even tells you your grade level.', 0.12), ('k', 'Junior high. Emotional damage.', 0.12), ('l', 'Yomeru. Stop scrolling. Actually, keep scrolling.', 0.2)]
t, takes = 0.15, []
for k, text, gap in SAY:
    who = 'Junior' if k == 'c' else 'Samantha'
    y = voice(k, text, who, 170 if k == 'h' else 222); t += gap
    takes.append((t, y)); line[k] = [round(t, 3), round(t + len(y) / R, 3), text]; t += len(y) / R + 0.05
total = round(t + 0.9, 2); m, v = Mix(total), Mix(total); beat = 60 / 150
drop = line['e'][0]; riff = [57, 57, 60, 57, 64, 62, 60, 55]
for i in range(int(total / beat * 2) + 1):
    s = i * beat / 2; hot = s >= drop - 0.01 or s < line['b'][0]
    if hot:
        if i % 4 == 0 or i % 16 in (6, 11): m.add(s, kick(), 0.95); m.add(s, bass(33 if i % 32 < 16 else 29, beat * 1.4), 0.5)
        if i % 8 == 4: m.add(s, clap(), 0.7)
        m.add(s, cow(riff[i % 8] + 12), 0.2, 0.25 if i % 2 else -0.25)
    m.add(s, hat(), 0.35 if hot else 0.15, 0.3); 
    if hot and i % 8 == 7: m.add(s + beat / 4, hat(), 0.3, -0.3)
m.add(line['c'][0] - 0.05, bass(45, 0.4, 1.0), 0.2); m.add(line['d'][0], boom(), 1.1); m.add(max(0, drop - 1.0), riser(1.0), 0.35)
m.add(line['k'][0], boom(), 1.0); m.add(line['i'][0], bell(88), 0.35); m.add(line['i'][0] + .1, bell(93), 0.35)
for k in 'befgjl': m.add(line[k][0] - 0.15, whoosh(), 0.6)
f0, f1 = line['h'][:2]; ups = [round(f0 + (f1 - f0) * x, 3) for x in (0.02, 0.23, 0.43, 0.63, 0.86)]
for i, s in enumerate(ups): m.add(s, ding(i != 3), 0.8)
duck = np.ones(m.n)
for s, y in takes: v.add(s, y, 0.95); duck[int((s - .03) * R):int(s * R) + len(y)] = 0.5
save('brainrot', m.x * duck[:, None] * 0.8 + v.x, fade=0.25)
brain = dict(total=total, line=line, swipes=ups)

# 2. Tasteful: piano, a few notes, a lot of room.
total = 26.0; m = Mix(total)
notes = [(0.6, 57), (0.6, 64), (2.4, 71), (4.4, 53), (4.4, 60), (6.0, 69), (8.0, 48), (8.0, 64), (8.0, 67), (9.4, 71), (11.0, 55), (11.0, 62), (12.5, 71), (12.5, 74), (14.2, 57), (14.2, 64), (15.4, 72), (16.4, 71), (17.6, 53), (17.6, 60), (18.6, 69), (19.4, 72), (20.8, 48), (20.8, 55), (20.8, 64), (20.8, 71), (22.6, 76), (23.4, 74)]
for s, n in notes: m.add(s, piano(n, 5), 0.5 if n < 60 else 0.36, (n - 62) / 40)
for s, ns in ((4.4, (53, 60, 64)), (8, (48, 55, 64)), (11, (55, 59, 62)), (14.2, (57, 60, 64)), (17.6, (53, 57, 60)), (20.8, (48, 55, 64))): m.add(s, pad(ns, 4.4), 0.07)
save('tasteful', reverb(m.x, 3.2, 0.42), 0.7, 2.0)

# 3. Best: 100 bpm, starts with almost nothing, opens up when the word is read.
total = 27.6; m = Mix(total); beat = 0.6
chords = [(57, 60, 64, 71), (53, 57, 60, 64), (48, 55, 64, 67), (55, 59, 62, 69)]
for bar in range(11):
    s = bar * 4 * beat; c = chords[bar % 4]; full = bar >= 6
    if s >= total: break
    m.add(s, pad([n for n in c], 4 * beat + 0.5), 0.16 if full else 0.09)
    for j in range(8):
        if bar >= 1: m.add(s + j * beat / 2, piano(c[[0, 2, 1, 3, 2, 3, 1, 2][j]] + 12, 1.8), 0.16 + 0.05 * (j % 4 == 0) + 0.06 * full, 0.35 if j % 2 else -0.35)
    if bar >= 2 and bar != 5 and bar < 10:
        for j in range(4):
            if j % 2 == 0 or full: m.add(s + j * beat, kick(0.3, 120), 0.6)
            if j % 2 and bar >= 3: m.add(s + j * beat, clap(), 0.3)
            m.add(s + (j + 0.5) * beat, hat(), 0.22, 0.2)
        m.add(s, bass(c[0] - 24, beat * 1.8, 1.2), 0.42); m.add(s + 2.5 * beat, bass(c[0] - 24, beat * 1.2, 1.2), 0.36)
m.add(6 * 4 * beat - 2.0, riser(2.0), 0.22); m.add(6 * 4 * beat, boom(), 0.7)
best = dict(total=total, beat=beat, misses=[4.2, 7.2], known=[9.6, 10.2, 10.8, 11.1, 11.4, 11.7], read=14.4)
for s in best['misses']: m.add(s, ding(False), 0.6)
for s in best['known'] + [best['read']]: m.add(s, ding(), 0.5); m.add(s - .1, whoosh(0.3), 0.3)
save('best', reverb(m.x, 1.8, 0.2), 0.85, 1.8)
json.dump(dict(brainrot=brain, tasteful=dict(total=26.0), best=best), open('timeline.json', 'w'), indent=1)
print(json.dumps(brain, indent=0)[:1800])
