"""Soundtrack and timing (algorithms_time.json) of the algorithms trailer. Uses the instruments of audio.py."""
import json, os
here = os.path.dirname(os.path.abspath(__file__))
exec(open(os.path.join(here, 'audio.py')).read().split('\nline = {}')[0].replace('__file__', repr(os.path.join(here, 'audio.py'))))
beat, bar = 0.6, 2.4
names = ['hook', 'words', 'level', 'teach', 'sentence', 'memory', 'feed', 'loop', 'end']
bars = [3, 5, 11, 6, 5, 9, 5, 4, 3]
S, t = {}, 0.0
for n, b in zip(names, bars): S[n] = round(t, 3); t += b * bar
total = round(t, 3)
ask = [S['level'] + 4.8 + 1.2 * k for k in range(6)]; ask += [ask[-1] + 1.2 + 0.3 * k for k in range(19)]
review = [S['memory'] + 2.4 + 2.4 * k for k in range(3)]; review += [review[-1] + 1.8 * (k + 1) for k in range(5)]
tiles = [S['feed'] + 1.2 + 0.1 * k for k in range(60)]
D = json.load(open('algorithms.json'))
m = Mix(total); chords = [(57, 60, 64, 71), (53, 57, 60, 64), (48, 55, 64, 67), (55, 59, 62, 69)]
quiet = {S['hook'], S['sentence'], S['end']}
def scene(s): return max((v, k) for k, v in S.items() if v <= s + 1e-6)[1]
for b in range(sum(bars)):
    s = b * bar; c = chords[b % 4]; k = scene(s); calm = k in ('hook', 'sentence', 'end'); full = k in ('teach', 'memory', 'feed', 'loop')
    m.add(s, pad(c, bar + .5), 0.14 if full else 0.09)
    for j in range(8): m.add(s + j * beat / 2, piano(c[[0, 2, 1, 3, 2, 3, 1, 2][j]] + 12, 1.8), 0.13 + 0.04 * (j % 4 == 0) + 0.04 * full, 0.35 if j % 2 else -0.35)
    if not calm:
        for j in range(4):
            if j % 2 == 0 or full: m.add(s + j * beat, kick(0.3, 120), 0.5)
            if j % 2 and k != 'words': m.add(s + j * beat, clap(), 0.22)
            m.add(s + (j + .5) * beat, hat(), 0.18, 0.2)
        m.add(s, bass(c[0] - 24, beat * 1.8, 1.2), 0.38); m.add(s + 2.5 * beat, bass(c[0] - 24, beat * 1.2, 1.2), 0.32)
for k, s in S.items():
    if s: m.add(s - .2, whoosh(0.4), 0.5); m.add(s, boom(), 0.35)
for k, s in enumerate(ask): m.add(s + (.75 if k < 6 else .15), ding(D['steps'][k + 1]['ok']), 0.5 if k < 6 else 0.28)
m.add(S['memory'] + .9, ding(False), 0.6)
for s in review: m.add(s, ding(), 0.5)
for k, s in enumerate(tiles): m.add(s, hat(0.03), 0.25, -.5 + k / 60)
save('algorithms', reverb(m.x, 1.8, 0.2), 0.7, 2.2)
json.dump(dict(total=total, scenes=S, ask=ask, review=review, tiles=tiles), open('algorithms_time.json', 'w'), indent=1); print(total, S)
