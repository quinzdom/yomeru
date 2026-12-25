"""What the typical person in learners.sqlite does. Every number is an average or median over people; [a, b] is the middle 90%
of that number when the people are drawn again at random (1,000 times), not the spread between people, which is given apart.

    python3 -I /Users/yuta/Documents/yomeru/tools/learners/describe.py
"""
import sqlite3, collections, random, statistics as st
db = sqlite3.connect('file:/Users/yuta/Documents/yomeru/data/local/learners/learners.sqlite?mode=ro', uri=True); q = lambda s, *a: db.execute(s, a).fetchall()
rng = random.Random(20261223); at = lambda v, p: sorted(v)[round(p * (len(v) - 1))]
def range_(v, f, n=1000):
    b = sorted(f(rng.choices(v, k=len(v))) for _ in range(n)); return f(v), b[int(.05 * n)], b[int(.95 * n) - 1]
def show(name, v, f=st.median, fmt='%.2f', spread=True):
    m, lo, hi = range_(v, f); print(('   %-62s ' + fmt + ' [' + fmt + ', ' + fmt + ']') % (name, m, lo, hi) + ('   between people: 10%% %s, 25%% %s, 75%% %s, 90%% %s' % tuple(fmt % at(v, p) for p in (.1, .25, .75, .9)) if spread else '') + '   n=%d' % len(v))
print('RULES'); [print('   %-11s %-9s %-38s %3d of %d people' % r) for r in q('select flag, name, limits, passed, people from rule')]
print('   both flags', q('select count(*) from person where use_first and use_memory')[0][0], '| failing only one rule of use_first:', dict(collections.Counter(w.split('first: ')[1].split(' | ')[0].split(' ')[0].rstrip(':') for (w,) in q("select why from person where use_first = 0 and n_rev > 0") if ';' not in w.split(' | memory')[0])))
n200 = q('select again < .1, again > .9, hidden > .1, max_day > .5 or days_new < 5, ms_first < 1000 from person_more where n_read >= 200'); print('   of the %d with 200+ first answers of the kind read: Again under 10%%: %d, over 90%%: %d, cards reset over 10%%: %d, too few days: %d, too fast: %d' % (len(n200), *(sum(r[i] for r in n200) for i in range(5))))
print('   200+ read answers, Again on 10%% or more, 1 s or more, any number of resets: %d people' % q('select count(*) from person_more where n_read >= 200 and again >= .1 and ms_first >= 1000')[0][0])
x = q("select f.user, sum(d.basis = 'file'), count(*) from first f join person p using(user) join person_deck d on d.user = f.user and d.deck = f.deck where p.use_first and f.test = 'read' group by 1")
print('   use_first people with 200+ read answers from decks whose template we hold: %d of %d; share of their read answers that rest on the inference about core2k6k_optimized: %.0f%%' % (sum(r[1] >= 200 for r in x), len(x), 100 * (1 - sum(r[1] for r in x) / sum(r[2] for r in x))))
print('\nWORDS. notes of each deck found in words.json'); [print('   %-20s %5d of %5d (%.1f%%), same spelling %.1f%%' % (d, m, n, 100 * m / n, 100 * e / n)) for d, n, m, e in q("select n.deck, count(*), count(n.word_id), sum(m.how = 'same') from note_word n join note_match m on m.rowid = n.rowid where n.deck not in ('core2k6k_part1', 'core2k6k_part2', 'core2k6k_part3', 'core2k6k_english') group by 1 order by 2 desc")]
x = q("select how, count(*) from (select note_id, min(m.how) how from note_match m group by note_id) group by 1 order by 2 desc"); print('   all %d different notes:' % sum(c for _, c in x), ', '.join('%s %d' % r for r in x))
F = collections.defaultdict(list)
for u, d, t, s, day, g, ms, pos, allc, new, met in q('select f.user, f.deck, f.test, f.seq, f.day, f.rating, f.ms, m.pos_in_deck, m.seq_all, m.new_today, m.met_before from first f join first_more m on m.rowid = f.rowid order by f.rowid'): F[u].append((d, t, s, day, g, ms, pos, allc, new, met))
use = {u for (u,) in q('select user from person where use_first')}; big = {u: v for u, v in F.items() if len(v) >= 200}
print('\nPACE, people with 200 or more first answers (%d)' % len(big)); D = collections.defaultdict(list)
for u, d, n, nw, r in q('select user, day, new_all, new_words, rev_all from day'):
    if u in big: D[u].append((d, n, nw, r))
wpd = []; cal = []; span = []; total = []; share = []; allnew = []; revs = []
for u, v in big.items():
    x = [(d, n, nw, r) for d, n, nw, r in D[u] if nw > 0]; days = [d for d, *_ in x]; tot = sum(nw for *_, nw, r in x); total.append(tot); wpd.append(st.median(nw for *_, nw, r in x)); span.append(days[-1] - days[0] + 1); cal.append(tot / span[-1]); share.append(len(days) / span[-1])
    inside = [y for y in D[u] if days[0] <= y[0] <= days[-1]]; allnew.append(st.median(y[1] for y in x)); revs.append(st.median(y[3] for y in inside))
show('words started in all', total, fmt='%.0f'); show('new words on a day with new words (median day)', wpd, fmt='%.1f'); show('new cards of any deck on such a day', allnew, fmt='%.1f'); show('new words per calendar day, breaks included', cal, fmt='%.1f'); show('days from the first new word to the last', span, fmt='%.0f'); show('share of those days with a new word', share); show('reviews of any deck on a study day', revs, fmt='%.0f')
def rho(p):
    def rank(v):
        o = sorted(range(len(v)), key=v.__getitem__); r = [0] * len(v)
        for i, k in enumerate(o): r[k] = i
        return r
    a, b = rank([x for x, _ in p]), rank([y for _, y in p]); n = len(p); return 1 - 6 * sum((x - y) ** 2 for x, y in zip(a, b)) / (n * (n * n - 1))
brk = [b for (b,) in q('select longest_break from person_more m join person p using(user) where p.n_first >= 200 and longest_break is not null')]; show('longest gap between two study days, any deck', brk, fmt='%.0f'); print('   a gap of more than 30 days: %.0f%% of people, more than 100: %.0f%%' % (100 * sum(b > 30 for b in brk) / len(brk), 100 * sum(b > 100 for b in brk) / len(brk)))
print('\nORDER. rank correlation between the order of first answers and the position in the deck, per person and deck with 200 or more')
R = collections.defaultdict(list)
for u, v in big.items():
    by = collections.defaultdict(list)
    for d, t, s, day, g, ms, pos, *_ in v: by[d].append((s, pos))
    for d, p in by.items():
        if len(p) >= 200: R[d].append(rho(p))
everyone = [x for v in R.values() for x in v]; show('all decks', everyone); print('   in deck order (0.95 or more): %.0f%% | partly (0.5 to 0.95): %.0f%% | not (below 0.5): %.0f%%' % (100 * sum(x >= .95 for x in everyone) / len(everyone), 100 * sum(.5 <= x < .95 for x in everyone) / len(everyone), 100 * sum(x < .5 for x in everyone) / len(everyone)))
for d, v in sorted(R.items(), key=lambda x: -len(x[1])): print('   %-22s %3d people, median %.3f, below 0.95: %d' % (d, len(v), st.median(v), sum(x < .95 for x in v)))
print('\nAGAIN ON THE FIRST ANSWER, kind read'); A = {u: [(s, g, d, pos) for d, t, s, day, g, ms, pos, *_ in v if t == 'read'] for u, v in F.items()}; mean = lambda v: sum(v) / len(v)
r = {u: mean([g == 1 for _, g, *_ in v]) for u, v in A.items() if len(v) >= 200}; show('share of Again, everyone with 200+', list(r.values())); show('share of Again, use_first', [r[u] for u in use])
def slope(v):
    n = len(v); mx = sum(x for x, _ in v) / n; my = sum(y for _, y in v) / n; return 1000 * sum((x - mx) * (y - my) for x, y in v) / sum((x - mx) ** 2 for x, _ in v)
for need in (1000, 2000):
    P = [u for u in use if len(A[u]) >= need]; B = [[mean([g == 1 for _, g, *_ in A[u][i:i + 200]]) for i in range(0, need, 200)] for u in P]
    print('   the same %d people (use_first, %d+ words), share of Again in each next 200 words:' % (len(P), need), ' '.join('%.2f' % mean([b[i] for b in B]) for i in range(need // 200)))
    show('change from the first 200 to the last 200 of these', [b[-1] - b[0] for b in B], mean, '%+.3f')
show('slope per 1,000 words started, use_first with 500+', [slope([(s, g == 1) for s, g, *_ in A[u]]) for u in use if len(A[u]) >= 500], mean, '%+.3f')
for d in ('core2k6k_optimized', 'core2000_sorted', 'core2.3k_v3', 'kic_2026'):
    v = [slope([(pos, g == 1) for s, g, dd, pos in A[u] if dd == d]) for u in use if sum(dd == d for *_, dd, _ in A[u]) >= 500]
    if len(v) >= 3: show('slope per 1,000 deck positions, %s' % d, v, mean, '%+.3f')
print('   in the first 50 words %.2f, words 51-100 %.2f, 101-200 %.2f, 201-400 %.2f (use_first, everyone has these)' % tuple(mean([mean([g == 1 for _, g, *_ in A[u][a:b]]) for u in use if len(A[u]) >= 400]) for a, b in ((0, 50), (50, 100), (100, 200), (200, 400))))
print('\nDOES THE FIRST ANSWER MEAN ANYTHING? pass rate at the first review a day or more later, words not marked Again minus words marked Again,\nsame person, same block of 50 new words, same gap in days. Not used in any rule.')
sig = {}; hardsig = {}; info = {u: (a, h, n) for u, a, h, n in q('select user, again, hard, n_read from person_more')}
for u in [u for u in A if len(A[u]) >= 200]:
    f = {c: (i // 50, g) for i, (c, g) in enumerate(q("select m.card_id, f.rating from first f join first_more m on m.rowid = f.rowid where f.user = ? and f.test = 'read' order by f.rowid", u))}; seen = set(); cell = collections.defaultdict(lambda: collections.defaultdict(list))
    for c, e, g in q('select card_id, elapsed_days, rating from rev where user = ? and elapsed_days >= 1 order by rowid', u):
        if c in f and c not in seen: seen.add(c); b, g1 = f[c]; cell[b, e if e < 4 else 4 if e < 8 else 5 if e < 16 else 6][g1].append(g > 1)
    def diff(lowgrades, highgrades):
        a = w = 0
        for x in cell.values():
            lo = [y for g in lowgrades for y in x[g]]; hi = [y for g in highgrades for y in x[g]]
            if lo and hi: k = len(lo) * len(hi) / (len(lo) + len(hi)); a += k * (mean(hi) - mean(lo)); w += k
        return (a / w, w) if w >= 5 else None
    x = diff((1,), (2, 3, 4)); y = diff((2,), (3, 4))
    if x: sig[u] = x[0]
    if y: hardsig[u] = y[0]
for name, us in (('use_first', [u for u in sig if u in use]), ('fails: Again under 10%', [u for u in sig if info[u][0] < .1]), ('fails: Again over 90%', [u for u in sig if info[u][0] > .9]), ('fails: only other rules', [u for u in sig if u not in use and .1 <= info[u][0] <= .9])):
    if len(us) >= 3: show(name, [sig[u] for u in us], mean, '%+.3f'); print('      above zero for %d of %d people' % (sum(sig[u] > 0 for u in us), len(us)))
us = [u for u in hardsig if info[u][0] < .1 and info[u][1] >= .1]
if len(us) >= 3: show('Again under 10%% but Hard over 10%%: Good or Easy minus Hard' % (), [hardsig[u] for u in us], mean, '%+.3f'); print('      above zero for %d of %d people; people of this kind with 200+ words: %d' % (sum(hardsig[u] > 0 for u in us), len(us), sum(1 for u in A if len(A[u]) >= 200 and info[u][0] < .1 and info[u][1] >= .1)))
