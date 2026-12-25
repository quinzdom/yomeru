"""Is the 6,000-word deck a reading deck? The evidence behind test = 'read' for core2k6k_optimized and 'unknown' for its three-part upload.

    python3 -I /Users/yuta/Documents/yomeru/tools/learners/kind_of_test.py            (needs learners.sqlite and the deck files, about a minute)

We hold no file of the edition these people use. So their answers are compared with those of people whose card is known.
1. Order. Do they follow the order of the file we hold, or the deck's own index?
2. Same hard words. For each person and word: how much more often the word is failed (a day or more after the last review)
   than this person usually fails at that gap and with that many earlier lapses. Averaged over the people of an edition.
   Then the correlation between two editions over the words they share, corrected for noise with random halves of the people.
   1.0 means: the same words are hard, so the cards ask the same thing. Ranges: 5% to 95% over 200 resamplings of the people.
3. The one person with the English front, against people of the other editions with as many reviews.
"""
import sqlite3, collections, math, random, re, html, statistics as st
SRC = '/private/tmp/claude-501/s/011021304471/scratchpad/srsdata/decks/'; DB = '/Users/yuta/Documents/yomeru/data/local/learners/learners.sqlite'
db = sqlite3.connect('file:%s?mode=ro' % DB, uri=True); KANJI = re.compile('[\u4e00-\u9fff々]')
six = sqlite3.connect('file:%score2k6k_optimized.apkg.sqlite?mode=ro&immutable=1' % SRC, uri=True)
fields = {n: [re.sub('<[^>]*>', '', html.unescape(x)) for x in f.split('\x1f')] for n, f in six.execute('select id, flds from notes')}; due = dict(six.execute('select nid, due from cards'))

def rho(p):
    def rank(v):
        o = sorted(range(len(v)), key=v.__getitem__); r = [0] * len(v)
        for i, k in enumerate(o): r[k] = i
        return r
    a, b = rank([x for x, _ in p]), rank([y for _, y in p]); n = len(p); return 1 - 6 * sum((x - y) ** 2 for x, y in zip(a, b)) / (n * (n * n - 1))
quant = lambda v, p: sorted(v)[round(p * (len(v) - 1))]
print('1. ORDER OF STUDY, people with 200 or more first answers (rank correlation, median)')
for d in ('core2k6k_optimized', 'core2k6k_english'):
    mine = []; file = []
    for (u,) in db.execute("select user from first where deck = ? group by user having count(*) >= 200", (d,)).fetchall():
        x = db.execute('select f.seq, m.note_id from first f join first_more m on m.rowid = f.rowid where f.user = ? and f.deck = ?', (u, d)).fetchall()
        mine.append(rho([(s, n) for s, n in x])); file.append(rho([(s, due[n]) for s, n in x]))
    print('   %-20s %3d people: with the deck index %.2f, with the file we hold %.2f' % (d, len(mine), st.median(mine), st.median(file)))

GROUP = {'core2000_sorted': 'A', 'core2k6k_optimized': 'B', 'core2k6k_part1': 'P', 'core2k6k_part2': 'P', 'core2k6k_part3': 'P', 'core2.3k_v3': 'C', 'core2k6k_english': 'E'}
NAME = dict(A='core2000_sorted (reading, by file)', B='core2k6k_optimized (inferred)', P='core2k6k in three parts (not settled)', C='core2.3k_v3 (reading, by file)', E='core2k6k_english (English front, by file)')
spell = {(n, d): s for n, d, s in db.execute('select note_id, deck, spelling from note_word')}; prof = {}; times = {}; amount = collections.Counter()
users = [r[0] for r in db.execute('select user from person_more where n_late >= 200')]
for u in users:
    single = {d for d, k in db.execute('select deck, cards_per_note from person_deck where user = ?', (u,)) if k < 1.1}          # the parts are judged here although the table calls them unknown
    c = {a: (GROUP[d], n, spell[n, d]) for a, n, d, t in db.execute('select card_id, note_id, deck, test from card where user = ?', (u,)) if d in GROUP and (t in ('read', 'produce') or GROUP[d] == 'P' and d in single)}
    base = collections.defaultdict(lambda: [0, 0]); lapses = collections.Counter(); lst = []
    for a, e, s, r, ms in db.execute('select card_id, elapsed_days, state, rating, ms from rev where user = ? order by rowid', (u,)):
        if a not in c: continue
        if e >= 1: k = (c[a][0], min(9, int(math.log2(e))), min(3, lapses[a])); b = base[k]; b[0] += 1; b[1] += r == 1; lst.append((a, k, r == 1, ms))
        if s == 2 and r == 1: lapses[a] += 1
    for a, k, bad, ms in lst:
        g, n, s = c[a]; w = prof.setdefault((g, u), {}).setdefault(s, [0, 0.0]); w[0] += 1; w[1] += bad - base[k][1] / base[k][0]
        if g != 'C': t = times.setdefault((g, u), {}).setdefault(n, [0, 0.0]); t[0] += 1; t[1] += math.log(min(60000, max(300, ms)))
prof = {k: v for k, v in prof.items() if len(v) >= 50 and sum(abs(x[1]) for x in v.values()) > 1e-6}                     # a person who never fails says nothing here
for (g, u), v in prof.items(): amount[g, u] = sum(x[0] for x in v.values())

def group(us, g):
    s = collections.defaultdict(lambda: [0.0, 0.0])
    for u, k in us.items():
        for w, (n, x) in prof[g, u].items(): m = min(n, 10) * k; a = s[w]; a[0] += m; a[1] += m * x / n
    return {w: b / a for w, (a, b) in s.items() if a >= 10}
def corr(a, b):
    ks = [k for k in a if k in b]; n = len(ks)
    if n < 100: return float('nan')
    x = [a[k] for k in ks]; y = [b[k] for k in ks]; mx = sum(x) / n; my = sum(y) / n
    return sum((p - mx) * (q - my) for p, q in zip(x, y)) / math.sqrt(sum((p - mx) ** 2 for p in x) * sum((q - my) ** 2 for q in y))
def halves(us, g, rng):
    k = list(us); rng.shuffle(k); return group({u: us[u] for u in k[::2]}, g), group({u: us[u] for u in k[1::2]}, g)
def agree(g, h, ug, uh, rng):
    a1, a2 = halves(ug, g, rng); b1, b2 = halves(uh, h, rng); den = corr(a1, a2) * corr(b1, b2)
    return st.mean((corr(a1, b1), corr(a1, b2), corr(a2, b1), corr(a2, b2))) / math.sqrt(den) if den > 0 else float('nan')
rng = random.Random(7); P = {g: [u for h, u in prof if h == g] for g in 'ABPCE'}
print('2. THE SAME HARD WORDS? correlation of word difficulty between editions, corrected for noise')
for g, h in (('A', 'C'), ('A', 'B'), ('B', 'C'), ('A', 'P'), ('B', 'P'), ('P', 'C')):
    whole = st.mean(agree(g, h, dict.fromkeys(P[g], 1), dict.fromkeys(P[h], 1), rng) for _ in range(10)); boot = []
    for _ in range(200): boot.append(agree(g, h, collections.Counter(rng.choices(P[g], k=len(P[g]))), collections.Counter(rng.choices(P[h], k=len(P[h]))), rng))
    boot = [x for x in boot if x == x]; print('   %-36s x %-36s %3d and %3d people: %.2f [%.2f, %.2f]' % (NAME[g], NAME[h], len(P[g]), len(P[h]), whole, quant(boot, .05), quant(boot, .95)))
print('3. THE PERSON WITH THE ENGLISH FRONT: agreement of one person with core2000_sorted, no correction, people with 20,000+ later reviews')
rest = {}
for g in 'ABPE':
    for u in P[g]:
        if amount[g, u] >= 20000: rest[g, u] = corr(prof_one := {w: x / n for w, (n, x) in prof[g, u].items() if n >= 3}, group({v: 1 for v in P['A'] if v != u}, 'A'))
others = sorted(v for (g, u), v in rest.items() if g != 'E' and v == v); e = [v for (g, u), v in rest.items() if g == 'E']
print('   English front %.2f; the other %d people: 10%% %.2f, median %.2f, 90%% %.2f; %d of them are lower' % (e[0], len(others), quant(others, .1), st.median(others), quant(others, .9), sum(v < e[0] for v in others)))

def slope(d):
    """log seconds per answer against log length of the English sentence, with kanji count, kana-only and Japanese length held fixed"""
    X = []; y = []; w = []
    for n, (k, s) in d.items():
        f = fields[n]
        if len(f) < 12: continue
        X.append([1.0, math.log(5 + len(f[10])), math.log(3 + len(f[7])), float(len(KANJI.findall(f[0]))), float(not KANJI.search(f[0]))]); y.append(s / k); w.append(min(k, 20))
    m = 5; M = [[sum(q * x[i] * x[j] for x, q in zip(X, w)) for j in range(m)] + [sum(q * x[i] * t for x, t, q in zip(X, y, w))] for i in range(m)]
    for i in range(m):
        p = max(range(i, m), key=lambda r: abs(M[r][i])); M[i], M[p] = M[p], M[i]; M[i] = [v / M[i][i] for v in M[i]]
        for r in range(m):
            if r != i: M[r] = [a - M[r][i] * b for a, b in zip(M[r], M[i])]
    return M[1][m]
print('4. DOES A LONGER ENGLISH SENTENCE TAKE LONGER? It is on the front only with the English front. Log seconds per log length')
for g in 'ABPE':
    v = []
    for u in P[g]:
        if len(times.get((g, u), ())) >= 200 and amount[g, u] >= 1500:
            try: v.append(slope(times[g, u]))
            except ZeroDivisionError: pass
    print('   %-42s %3d people: median %.2f, 5%% %.2f, 95%% %.2f' % (NAME[g], len(v), st.median(v), quant(v, .05), quant(v, .95)))
