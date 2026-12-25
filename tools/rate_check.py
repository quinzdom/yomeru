#!/usr/bin/env python3
"""Checks of the combined difficulty made by rate_words.py. Writes data/local/ratings_report.md.

Run:  python3 -I tools/rate_check.py [--words FILE] [--cache DIR] [--jlpt FILE] [--anki FILE] [--report FILE]

--jlpt   tab-separated: id, word, reading, JLPT level 5-1 or -, frequency class, order, part of speech
--anki   a private, read-only COPY of an Anki collection. Only totals are printed.

Neither the JLPT levels nor the Anki answers are used by rate_words.py, so both are
checks from outside. words.json is only read, never written.
"""
import collections
import datetime
import importlib.util
import json
import math
import os
import random
import re
import sqlite3
import sys
from operator import mul

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_tool():
    spec = importlib.util.spec_from_file_location('rate_words', os.path.join(ROOT, 'tools', 'rate_words.py'))
    mod = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True
    spec.loader.exec_module(mod)
    return mod


R = load_tool()

# --------------------------------------------------------------------------
# statistics


def ranks(a):
    o = sorted(range(len(a)), key=a.__getitem__)
    r, i = [0.0] * len(a), 0
    while i < len(o):
        j = i
        while j + 1 < len(o) and a[o[j + 1]] == a[o[i]]:
            j += 1
        for k in range(i, j + 1):
            r[o[k]] = (i + j) / 2
        i = j + 1
    return r


def corr(x, y):
    n = len(x)
    mx, my = sum(x) / n, sum(y) / n
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    return sxy / math.sqrt(sum((a - mx) ** 2 for a in x) * sum((b - my) ** 2 for b in y))


def rank_corr(x, y):
    return corr(ranks(x), ranks(y))


def auc(x, hit):
    """Chance that a random word with hit=1 has a larger x than one with hit=0."""
    r = ranks(x)
    n1 = sum(hit)
    n0 = len(hit) - n1
    return (sum(a + 1 for a, h in zip(r, hit) if h) - n1 * (n1 + 1) / 2) / n1 / n0


def boot_diff(stat, a, b, y, rounds=200, seed=1):
    """95% range of stat(a, y) - stat(b, y), resampling words."""
    rng = random.Random(seed)
    n, out = len(y), []
    for _ in range(rounds):
        ix = [rng.randrange(n) for _ in range(n)]
        ys = [y[i] for i in ix]
        out.append(stat([a[i] for i in ix], ys) - stat([b[i] for i in ix], ys))
    out.sort()
    return out[int(0.025 * rounds)], out[int(0.975 * rounds) - 1]


def mean(x):
    x = list(x)
    return sum(x) / len(x) if x else float('nan')


def right_order(x, y, seed=1, tries=200000):
    """Share of random pairs with different y that x puts in the right order."""
    rng = random.Random(seed)
    n, ok, m = len(y), 0.0, 0
    for _ in range(tries):
        a, b = rng.randrange(n), rng.randrange(n)
        if y[a] == y[b]:
            continue
        m += 1
        d = (x[a] - x[b]) * (y[a] - y[b])
        ok += 1 if d > 0 else 0.5 if d == 0 else 0
    return ok / m


# --------------------------------------------------------------------------
# lists used only for checking

def load_jlpt(path, pool):
    """our word -> 1 (N5) ... 5 (N1); the easiest level if a word has several"""
    out = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            c = line.rstrip('\n').split('\t')
            if len(c) < 4 or c[3] not in '12345' or not c[3]:
                continue
            level = 6 - int(c[3])
            reads = {R.hira(R.norm(x)) for x in re.split(r'[/／・、,]', c[2]) if x}
            reads = {x for x in reads if re.fullmatch(r'[ぁ-ゖー]+', x)}   # loanwords have "coffee" here
            for s in {R.norm(x) for x in re.split(r'[/／、,]', c[1]) if x}:
                fits = [i for i in pool.spelt.get(s, ()) if pool.readings(i) & (reads or {R.hira(s)})]
                own = [i for i in fits if R.norm(pool.words[i]['w']) == s] or (fits if len(fits) == 1 else [])
                for i in own:
                    out[i] = min(level, out.get(i, 9))
    return out


def load_first_answers(path, words):
    """[(our word, missed?, month)] in the order answered: the first answer ever given to
    each card of the textbook deck. Nothing else is taken from the collection."""
    at = collections.defaultdict(list)
    for i, w in enumerate(words):
        for r in [w['r']] + w['rs'] + w.get('hr', []):
            at[(w['w'], R.hira(r))].append(i)
    db = sqlite3.connect('file:%s?mode=ro&immutable=1' % path, uri=True)
    db.create_collation('unicase', lambda a, b: (a.lower() > b.lower()) - (a.lower() < b.lower()))
    mid = db.execute("select id from notetypes where name='KIC Stage 1'").fetchone()[0]
    out = []
    for flds, ease, ts in db.execute(
            'select n.flds, r.ease, min(r.id) from revlog r join cards c on c.id=r.cid join notes n on n.id=c.nid '
            'where n.mid=? and r.type<4 and r.ease>0 group by c.id', (mid,)):
        F = re.sub(r'<[^>]*>', '', flds).replace('&nbsp;', ' ').split('\x1f')
        w = re.sub(r'\[[^\]]*\]|[ \u3000]', '', F[1] if '[' in F[1] else F[0])
        base = re.sub(r'[ \u3000]', '', F[0])
        read = R.hira(re.sub(r'([^\[\] \u3000ぁ-んァ-ヶー]+)\[([^\]]*)\]', r'\2', F[1])).replace(' ', '').replace('\u3000', '')
        hit = at.get((base, read)) or at.get((w, read))
        if hit:
            out.append((ts, hit[0], ease == 1))
    db.close()
    return [(i, int(missed), datetime.datetime.fromtimestamp(ts / 1000).strftime('%Y-%m')) for ts, i, missed in sorted(out)]


def within(x, hit, group):
    """As auc, but only pairs from the same group count. The textbook teaches common kanji
    first, so over all pairs rare kanji and late dates would be mixed up."""
    g = collections.defaultdict(list)
    for a, h, k in zip(x, hit, group):
        g[k].append((a, h))
    ok = tot = 0.0
    for v in g.values():
        n1 = sum(h for _, h in v)
        if 0 < n1 < len(v):
            ok += auc([a for a, _ in v], [h for _, h in v]) * n1 * (len(v) - n1)
            tot += n1 * (len(v) - n1)
    return ok / tot


def boot_within(a, b, hit, group, rounds=200, seed=1):
    """95% range of within(a) - within(b), resampling words inside each group."""
    rng = random.Random(seed)
    g = collections.defaultdict(list)
    for k, m in enumerate(group):
        g[m].append(k)
    out = []
    for _ in range(rounds):
        ix = [rng.choice(v) for v in g.values() for _ in v]
        h, m = [hit[i] for i in ix], [group[i] for i in ix]
        out.append(within([a[i] for i in ix], h, m) - within([b[i] for i in ix], h, m))
    out.sort()
    return out[int(0.025 * rounds)], out[int(0.975 * rounds) - 1]


# --------------------------------------------------------------------------
# a personal mix of ratings, learned from a few answers (logistic regression with a normal prior)

def fit_mix(X, y, pm, ps):
    m = len(pm)
    w = pm[:]
    for _ in range(15):
        H = [[(1 / ps[a] ** 2 if a == b else 0.0) for b in range(m)] for a in range(m)]
        g = [-(w[a] - pm[a]) / ps[a] ** 2 for a in range(m)]
        for x, t in zip(X, y):
            p = R.logistic(max(-30, min(30, sum(map(mul, w, x)))))
            v = p * (1 - p)
            for a in range(m):
                g[a] += (t - p) * x[a]
                q = v * x[a]
                for b in range(a, m):
                    H[a][b] += q * x[b]
        for a in range(m):
            for b in range(a):
                H[a][b] = H[b][a]
        d = R.solve(H, g)
        w = [a + b for a, b in zip(w, d)]
        if max(map(abs, d)) < 1e-5:
            break
    return w


def mix_test(rows, sets, sizes=((30, 30), (60, 30), (200, 12), (1000, 3)), seed=7):
    """rows: (missed, word, month). Learn from N answers, order the others within months."""
    out = []
    for n, reps in sizes:
        rng = random.Random(seed + n)
        res = {k: 0.0 for k in sets}
        for _ in range(reps):
            o = list(range(len(rows)))
            rng.shuffle(o)
            tr, te = o[:n], o[n:]
            for k, (get, pm, ps) in sets.items():
                w = fit_mix([get(rows[i]) for i in tr], [float(rows[i][0]) for i in tr], pm, ps)
                res[k] += within([sum(map(mul, w, get(rows[i]))) for i in te], [rows[i][0] for i in te], [rows[i][2] for i in te]) / reps
        out.append((n, res))
    return out


HISTORY = """## What was tried on the way (2026-12-23, measured once, not recomputed here)

Choices were made by how well each source is predicted from the others, not by JLPT or the Anki history, with the one exception marked below. Both outside checks were looked at after each of about five versions, so they are honest but no longer perfectly blind.

| idea | result | decision |
|---|---|---|
| all sources equal and independent | hidden teachers' level: log loss 1.142 | replaced |
| dictionary stars and school marks may lean on frequency and treat loanwords their own way | 1.126; 三省堂 stars turn out to be mostly a frequency list | kept |
| "not on the teachers' list" as evidence | every other source harder to predict (1.119 to 1.160) | rejected: absence means unknown |
| a share of plainly wrong ratings | estimated at zero | left out |
| a class of words that are measured badly | 2% of words, no gain in likelihood | left out |
| Student t tails instead of a bell curve | log likelihood +13 (5 degrees of freedom best of 3, 4, 5, 7, 10) | kept |
| 新明解 leaves out deserving words when it gives a ＊ | log likelihood +154, about 40% left out | kept |
| consensus of the sources as the final answer | JLPT 0.71, but the one person's answers were ordered worse than by the formula | corrected with published learner data. **This step was added after seeing that check.** Its size comes from the published correlations alone, and the imbalance had been noticed before the check |
| the learners' balance for all words | elementary words such as 切符 and 誕生日 became too hard | only from intermediate words on, because those learners knew all elementary words |
| elementary words overruled by frequency guesses (紅茶, 三月, 一年 in band 4) | 21 of 337 level 1 words, all plainly elementary | the elementary course now limits how hard a word can be |
| JLPT as a further source | not tried: it is a course list like the teachers', whose weight is already above what learner data support, and it would no longer be a check | left out |

## Weaknesses

- No answers from many real learners are behind any of this. The one published study used for the balance has 570 words and ten proficient raters who do not speak Chinese or Korean. Chinese speakers find Sino-Japanese words much easier.
- For the words teachers do not list (37%), b is hardly better than the formula: the gain on JLPT there is within noise.
- The levels are teachers' opinions about words, partly copied between rows, and a few belong to another word with the same spelling (ソース is rated 6, probably as "source").
- How much harder rare kanji make a word that courses teach in kana (飴, 椅子) rests on the learners' balance, not on a direct measurement.
- The factor that widens `bs` is a rough estimate, and the largest values are cut at 1.50.
- No columns beyond t, g, kg, kf and z were added. Star marks mostly repeat frequency, and JLPT was kept as a check.
"""


# --------------------------------------------------------------------------

def main(argv):
    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return None

    def opt(name, default=None):
        return argv[argv.index(name) + 1] if name in argv else default

    path = opt('--words', os.path.join(ROOT, 'data', 'build', 'words.json'))
    doc, plain, _ = R.read_unrated(path, os.path.join(os.path.dirname(os.path.abspath(path)), 'RATED'))
    words = doc['words']
    src = R.load_sources(opt('--cache'))
    W = R.load_weights()
    formula, fbs, flv = ([w[k] for w in words] for k in ('b', 'bs', 'lv'))
    res = R.rate(words, src, W)
    f, m, b, bs, lv = res['facts'], res['model'], res['b'], res['bs'], res['lv']
    n, cons = len(words), res['consensus']
    rare = [-w['z'] for w in words]
    L, say = [], None

    def add(line=''):
        L.append(line)
        print(line, flush=True)

    rated = [i for i in range(n) if f.level[i]]
    add('# Difficulty from the user\'s own ratings: what was done and how well it works')
    add()
    add('Made by `tools/rate_check.py`. Private: this file and the values behind it stay on this Mac.')
    add()
    add('## Sources')
    add()
    add('| source | what the mark means | words of ours it knows |')
    add('|---|---|---|')
    add('| 日本語教育語彙表 | difficulty 1-6, judged by teachers of Japanese | %d (%d of them listed in kana while we show kanji) |' % (len(rated), sum(f.kana_row)))
    add('| 例解学習国語 12 | red number = 身につけたい学年, the school year by which a child should have the word; only about 7,700 basic words have one | %d with a year, %d listed without, %d not listed |' % (
        sum(1 for v in f.school if v), sum(1 for v in f.school if v == 0), sum(1 for v in f.school if v is None)))
    for name, v in (('三省堂国語辞典 8', f.sankoku), ('新明解国語辞典 8', f.shinmeikai)):
        c = collections.Counter(v)
        add('| %s | %s | ＊＊ %d, ＊ %d%s, no mark %d, not listed %d |' % (
            name, 'two groups of 1,000 basic words (＊＊, ＊) and words adults should know (☆☆)' if '+' in c else 'most important and important words',
            c['**'], c['*'], ', ☆☆ %d' % c['+'] if '+' in c else '', c[''] + c['sub'], c[None]))
    add('| KANJIDIC2 | school grade and newspaper rank of kanji | all |')
    add()
    add('Matching the teachers\' list: ' + ', '.join('%s %d' % x for x in sorted(res['log'].items())) + '.')
    add()

    # ---------------------------------------------------------------- the model
    add('## The model in numbers')
    add()
    add('One logit = one logit of the formula. EM rounds: %d.' % m.rounds)
    add()
    u = res['unit']
    add('| spread of words around the formula, by kind | words | sd in logits | correction of the variance from hidden-source tests |')
    add('|---|---|---|---|')
    kinds = collections.Counter(f.kind)
    for k, v in sorted(m.tau.items(), key=lambda x: x[1]):
        add('| %s | %d | %.2f | x %.2f |' % (k, kinds[k], v / u, res['cal']['kind'][k]))
    add()
    add('How the ratings correct the proportions of the formula (in the model\'s units, 1 unit = %.2f logits): ' % (1 / u) + ', '.join('%s %+.2f' % x for x in zip(f.phi_names, m.w)) + '.')
    add()
    add('Teachers\' levels rise with the kanji cost beyond what school marks and dictionary stars show, by %.2f logits per unit of the formula\'s cost. Where their list has the word in kana, this much is added back.' % (m.kappa / u))
    add()
    q = res['balance']
    add('The learners\' balance (see "Balance" below) adds %.2f logits per Zipf unit of rarity and %.2f per unit of kanji cost. It counts fully for %d words (from the middle of the teachers\' level 4), partly for %d, and not at all for the %d easiest (up to the middle of level 2), because the learners in that study had passed N2 or N1 and know those anyway.' % (
        q['rarity'], q['kanji'], sum(x == 1 for x in q['share']), sum(0 < x < 1 for x in q['share']), sum(x == 0 for x in q['share'])))
    add()
    add('When the visible sources disagree by one spread, the squared error of a hidden source is %.0f%% larger (standard error %.0f points, %d tests). `bs` grows by that amount.' % (
        100 * res['cal']['disagreement'], 100 * res['cal']['disagreement_se'], res['cal']['tests']))
    add()

    # ---------------------------------------------------------------- hidden halves
    add('## Is it better than the formula?')
    add()
    add('### Teachers\' levels, hidden from the model')
    add()
    half = [int(R.sha(w['id'].encode()), 16) & 1 for w in words]
    hidden_b = [None] * n
    for h in (0, 1):
        g = R.Facts(words, formula, src, W)
        for i in range(n):
            if half[i] == h:
                g.level[i] = None
        mod = R.Model(g, R.make_sources(g)).fit()
        part = R.rebalance(mod, mod.shown(mod.posterior()[0]))[0]
        for i in range(n):
            if half[i] == h:
                hidden_b[i] = part[i]
    y = [f.level[i] for i in rated]
    a, c, z = [hidden_b[i] for i in rated], [formula[i] for i in rated], [rare[i] for i in rated]
    lo, hi = boot_diff(rank_corr, a, c, y)
    add('Fitted on one half of the words, judged on the other half, whose levels it never saw (%d words):' % len(rated))
    add()
    add('| | rank correlation | pairs from different levels in the right order |')
    add('|---|---|---|')
    add('| frequency alone | %.3f | %.1f%% |' % (rank_corr(z, y), 100 * right_order(z, y)))
    add('| formula | %.3f | %.1f%% |' % (rank_corr(c, y), 100 * right_order(c, y)))
    add('| final b without the word\'s own level | %.3f | %.1f%% |' % (rank_corr(a, y), 100 * right_order(a, y)))
    add()
    add('Gain over the formula: %+.3f (95%% range %+.3f to %+.3f).' % (rank_corr(a, y) - rank_corr(c, y), lo, hi))
    add()

    # ---------------------------------------------------------------- JLPT
    if opt('--jlpt'):
        J = load_jlpt(opt('--jlpt'), f.pool)
        add('### JLPT levels (egg rolls deck), never used for fitting')
        add()
        add('| words | n | frequency | formula | teachers\' level | sources\' consensus | **final b** | final minus formula (95% range) |')
        add('|---|---|---|---|---|---|---|---|')
        for name, keep in (('all with a JLPT level', lambda i: True), ('teachers list it', lambda i: f.level[i]), ('teachers do not list it', lambda i: not f.level[i]),
                           ('listed in kana, shown in kanji', lambda i: f.kana_row[i]), ('loanwords', lambda i: f.loan[i]), ('not loanwords', lambda i: not f.loan[i])):
            ix = [i for i in sorted(J) if keep(i)]
            if len(ix) < 30:
                continue
            y = [J[i] for i in ix]
            rc = lambda v: rank_corr([v[i] for i in ix], y)
            lo, hi = boot_diff(rank_corr, [b[i] for i in ix], [formula[i] for i in ix], y, 100)
            add('| %s | %d | %.3f | %.3f | %s | %.3f | **%.3f** | %+.3f (%+.3f to %+.3f) |' % (name, len(ix), rc(rare), rc(formula),
                '%.3f' % rc(f.level) if all(f.level[i] for i in ix) else '-', rc(cons), rc(b), rc(b) - rc(formula), lo, hi))
        ix = sorted(J)
        y = [J[i] for i in ix]
        add()
        add('Pairs of words from different JLPT levels in the right order: formula %.1f%%, final b %.1f%%.' % (
            100 * right_order([formula[i] for i in ix], y), 100 * right_order([b[i] for i in ix], y)))
        add()

    # ---------------------------------------------------------------- one person's answers
    if opt('--anki'):
        P = load_first_answers(opt('--anki'), words)
        miss, month, at = [h for _, h, _ in P], [g for _, _, g in P], [i for i, _, _ in P]
        add('### One person\'s first-ever answers (private copy, totals only, not used for fitting)')
        add()
        add('%d words, %.0f%% missed. Chance that a missed word is rated harder than a known one (0.5 = useless), comparing only words first seen in the same month, because the textbook teaches common kanji first:' % (len(P), 100 * mean(miss)))
        add()
        add('| rating | all words | words with a teachers\' level |')
        add('|---|---|---|')
        sub = [k for k, i in enumerate(at) if f.level[i]]
        learn = res['balance']['learners']
        for name, v in (('frequency', rare), ('formula', formula), ('teachers\' level', f.level), ('sources\' consensus', cons), ('consensus with the learners\' balance', learn), ('**final b**', b)):
            full = '%.3f' % within([v[i] for i in at], miss, month) if name[0] != 't' else '-'
            add('| %s | %s | %.3f |' % (name, full, within([v[at[k]] for k in sub], [miss[k] for k in sub], [month[k] for k in sub])))
        add()
        for name, v in (('Final b', b), ('Sources\' consensus', cons)):
            lo, hi = boot_within([v[i] for i in at], [formula[i] for i in at], miss, month)
            add('%s minus formula: %+.3f (95%% range %+.3f to %+.3f).' % (name, within([v[i] for i in at], miss, month) - within([formula[i] for i in at], miss, month), lo, hi))
            add()
        months = sorted(set(month))
        w = fit_mix([[b[i]] + [float(g == m) for m in months] for i, g in zip(at, month)], [float(x) for x in miss], [0.0] * (1 + len(months)), [10.0] * (1 + len(months)))
        add('For this person one logit of b is worth %.2f logits (1.00 would be a perfect scale). An estimator must be free to learn a much flatter slope than 1.' % w[0])
        add()
        sd_b = math.sqrt(mean((x - mean(b)) ** 2 for x in b))
        sd_f = math.sqrt(mean((x - mean(formula)) ** 2 for x in formula))
        cols = ('t', 'g', 'kg', 'kf', 'z')
        X = res['x']
        sets = {
            'one ranking: formula': (lambda r: [1.0, formula[r[1]] / sd_f], [0.0, 1.1], [3.0, 0.6]),
            'one ranking: final b': (lambda r: [1.0, b[r[1]] / sd_b], [0.0, 1.1], [3.0, 0.6]),
            'personal mix: formula + x': (lambda r: [1.0, formula[r[1]] / sd_f] + [X[r[1]][c] for c in cols], [0.0, 1.1] + [0.0] * 5, [3.0, 0.6] + [0.4] * 5),
            'personal mix: final b + x': (lambda r: [1.0, b[r[1]] / sd_b] + [X[r[1]][c] for c in cols], [0.0, 1.1] + [0.0] * 5, [3.0, 0.6] + [0.4] * 5),
        }
        add('Learning from N of these answers and ordering the other words, again within months. The weights are learned over all months, so they can still pick up a little of the textbook\'s order:')
        add()
        add('| N | ' + ' | '.join(sets) + ' |')
        add('|---' * (len(sets) + 1) + '|')
        for N, r in mix_test([(h, i, g) for i, h, g in P], sets):
            add('| %d | ' % N + ' | '.join('%.3f' % r[k] for k in sets) + ' |')
        add()
        add('One person, one textbook: this can show that something is wrong, not that something is best.')
        add()

    # ---------------------------------------------------------------- balance against published numbers
    add('### Balance between the ratings')
    add()

    def std(v):
        q = mean(v)
        s = math.sqrt(mean((x - q) ** 2 for x in v))
        return [(x - q) / s for x in v]

    kf = [x['kf'] for x in res['x']]
    X3 = [std([v[i] for i in rated]) for v in (f.level, rare, kf)]
    C = [[corr(p, q) for q in X3] for p in X3]

    def weights(r):
        w = R.solve(C, r)
        s = math.sqrt(sum(map(mul, w, r)))
        return [x / s for x in w], s

    pub, fit = weights(list(R.LEARNERS))
    add('Real learners\' difficulty ratings correlate %.2f with the teachers\' level, %.3f with this frequency list and %.2f with the rarity of the rarest character (Nohejl et al. 2025, arXiv 2410.18567, table 3; 2024, arXiv 2410.03240, table 5): 570 words in sentences, ten proficient learners whose first language is not Chinese or Korean. '
        'With the correlations among our words these imply the weights in the first row. The consensus of the sources does not match them, so it is corrected to their ratio for all but elementary words.' % R.LEARNERS)
    add()
    add('| standardised weights | teachers\' level | rarity | rarest kanji |')
    add('|---|---|---|---|')
    add('| implied by the published learner data | %.2f | %.2f | %.2f |' % tuple(pub))
    for name, v in (('formula', formula), ('sources\' consensus', cons), ('consensus with the learners\' balance', res['balance']['learners']), ('final b (blend of the last two)', b)):
        s = std([v[i] for i in rated])
        add('| %s | %.2f | %.2f | %.2f |' % ((name,) + tuple(weights([corr(s, q) for q in X3])[0])))
    add()
    add('The same numbers put the best possible correlation of such a mix with real learners\' ratings near %.2f. So a good part of the difficulty of a single word stays unknown, whatever the mix.' % fit)
    add()

    # ---------------------------------------------------------------- uncertainty
    add('## Is the uncertainty honest?')
    add()
    er = R.hidden_errors(m, 'teachers')
    c, dm = res['cal']['disagreement'], collections.defaultdict(list)
    for i, _, d, *_ in er:
        if d is not None:
            dm[f.kind[i]].append(1 + c * d)
    fac = lambda i, d: res['cal']['kind'][f.kind[i]] * ((1 + c * d) / mean(dm[f.kind[i]]) if d is not None else 1)
    er = [(r, r / fac(i, d), d, s * math.sqrt(fac(i, d)) / u, p, y, i) for i, r, d, _, s, p, y in er]
    add('With the teachers\' level hidden (%d words): actual squared error divided by the predicted one, 1.00 = honest. Before the two corrections %.2f, after %.2f.' % (len(er), mean(e[0] for e in er), mean(e[1] for e in er)))
    add()
    add('| words sorted by uncertainty (`bs` without the teachers) | mean uncertainty | typical error in levels | actual / predicted |')
    add('|---|---|---|---|')
    er.sort(key=lambda e: e[3])
    for k in range(5):
        g = er[k * len(er) // 5:(k + 1) * len(er) // 5]
        err = []
        for e in g:
            ex = sum((j + 1) * q for j, q in enumerate(e[4]))
            err.append((e[5] - ex) ** 2)
        add('| %s fifth | %.2f | %.2f | %.2f |' % (('lowest', 'second', 'third', 'fourth', 'highest')[k], mean(e[3] for e in g), math.sqrt(mean(err)), mean(e[1] for e in g)))
    add()
    gap = res['gap']
    add('`bs` itself is larger than this by one common factor of %.2f. The spread above (%.2f logits on average for words with a teachers\' level) is only the doubt about what the sources agree on. The published correlations with real learners\' ratings leave about %.2f logits open (rough: 570 words, proficient learners, and rater reliability taken as %.2f). `bs` is set half way between the two in variance. '
        'It is capped at 1.50, the limit in tests/data.test.js; %d words would be higher.' % (gap['factor'], gap['sources'], gap['learners'], R.RELIABILITY, gap['capped']))
    add()
    dis = res['disagreement']
    nrm = collections.defaultdict(list)
    for i in range(n):
        if dis[i] is not None:
            nrm[f.kind[i]].append(1 + c * dis[i])
    nrm = {k: mean(v) for k, v in nrm.items()}
    core = sorted((i for i in range(n) if f.kind[i] == 'other' and f.level[i] and f.school[i] is not None and f.sankoku[i] in ('**', '*', '+', '') and f.shinmeikai[i] is not None), key=lambda i: dis[i])
    add('Ordinary kanji words known to every source, from agreement to disagreement of the sources (n = %d). The last row shows what disagreement alone does; the row above also contains how informative the marks are at that level.' % len(core))
    add()
    cut = (0, .2, .4, .6, .8, .95, .99, 1)
    parts = [core[int(p * len(core)):int(q * len(core))] for p, q in zip(cut, cut[1:])]
    add('| share of words | ' + ' | '.join('%.0f-%.0f%%' % (100 * p, 100 * q) for p, q in zip(cut, cut[1:])) + ' |')
    add('|---' * (len(parts) + 1) + '|')
    add('| disagreement (spreads) | ' + ' | '.join('%.2f' % math.sqrt(mean(dis[i] for i in g)) for g in parts) + ' |')
    add('| mean `bs` | ' + ' | '.join('%.2f' % mean(bs[i] for i in g) for g in parts) + ' |')
    add('| change of `bs` by disagreement | ' + ' | '.join('%+.0f%%' % (100 * mean(math.sqrt((1 + c * dis[i]) / nrm['other']) - 1 for i in g)) for g in parts) + ' |')
    add()
    by = lambda q: mean(bs[i] for i in range(n) if q(i))
    add('Mean `bs`: %.2f with a teachers\' level, %.2f without. Range %.2f to %.2f. The formula alone claimed %.2f on average, by judgement.' % (
        by(lambda i: f.level[i]), by(lambda i: not f.level[i]), min(bs), max(bs), mean(fbs)))
    add()

    # ---------------------------------------------------------------- bands
    add('## Bands')
    add()
    add('| band | words | b from | b to | median Zipf | teachers\' words in the band |')
    add('|---|---|---|---|---|---|')
    names = doc['meta'].get('bandNames', [''] * 6)
    for k in range(1, 7):
        g = [i for i in range(n) if lv[i] == k]
        add('| %d %s | %d | %.2f | %.2f | %.2f | %d |' % (k, names[k - 1], len(g), min(b[i] for i in g), max(b[i] for i in g), sorted(words[i]['z'] for i in g)[len(g) // 2], sum(1 for i in rated if f.level[i] == k)))
    add()
    add('| teachers\' level (rows) and our band | 1 | 2 | 3 | 4 | 5 | 6 |')
    add('|---' * 7 + '|')
    for k in range(1, 7):
        add('| %d | ' % k + ' | '.join(str(sum(1 for i in rated if f.level[i] == k and lv[i] == j)) for j in range(1, 7)) + ' |')
    add()
    same = lambda v: (100 * mean(v[i] == f.level[i] for i in rated), 100 * mean(abs(v[i] - f.level[i]) <= 1 for i in rated))
    add('Same band as the teachers: %.0f%%, within one band: %.0f%%. Formula: %.0f%% and %.0f%%.' % (same(lv) + same(flv)))
    add()

    # ---------------------------------------------------------------- columns
    add('## Columns `x`')
    add()
    add('Correlations over words where both are known:')
    add()
    cols = ('t', 'g', 'kg', 'kf', 'z')
    raw = {'t': f.level, 'g': [None if x['g'] == 0 else x['g'] for x in res['x']], 'kg': [x['kg'] for x in res['x']], 'kf': kf, 'z': rare, 'b': b}
    add('| | ' + ' | '.join(list(cols) + ['b']) + ' | known |')
    add('|---' * 8 + '|')
    for p in cols:
        cell = []
        for q in list(cols) + ['b']:
            ix = [i for i in range(n) if raw[p][i] is not None and raw[q][i] is not None]
            cell.append('%.2f' % corr([raw[p][i] for i in ix], [raw[q][i] for i in ix]))
        add('| %s | ' % p + ' | '.join(cell) + ' | %d |' % res['scale'][p]['known'])
    add()

    # ---------------------------------------------------------------- examples
    add('## Examples')
    add()
    add('| word | teachers | school year | stars 三省堂 / 新明解 | formula | b | bs | band |')
    add('|---|---|---|---|---|---|---|---|')
    star = lambda v: {None: '-', '': 'none', 'sub': 'none', '+': '☆☆', '*': '＊', '**': '＊＊'}[v]
    for w in ('食べる 今日 椅子 傘 切符 誕生日 郵便局 天気予報 影響 そもそも ますます 曖昧 矛盾 鬱陶しい 顕著 煽る 花言葉 コーヒー インフラ 払拭 忖度 邂逅').split():
        i = f.pool.at.get(w)
        if i is not None:
            add('| %s | %s%s | %s | %s / %s | %.2f | %.2f | %.2f | %d |' % (w, f.level[i] or '-', ' (in kana)' if f.kana_row[i] else '',
                'none' if f.school[i] == 0 else f.school[i] or '-', star(f.sankoku[i]), star(f.shinmeikai[i]), formula[i], b[i], bs[i], lv[i]))
    add()
    ch = sorted(range(n), key=lambda i: b[i] - formula[i])
    add('Largest moves down: ' + ' '.join(words[i]['w'] for i in ch[:30]) + '.')
    add()
    add('Largest moves up: ' + ' '.join(words[i]['w'] for i in ch[-30:][::-1]) + '.')
    add()
    L.append(HISTORY)
    out = opt('--report', os.path.join(ROOT, 'data', 'local', 'ratings_report.md'))
    text = '\n'.join(L) + '\n'
    os.makedirs(os.path.dirname(out), exist_ok=True)
    R.write_atomic(out, text.encode('utf-8'))
    print('written:', out)
    return res


if __name__ == '__main__':
    main(sys.argv[1:])
