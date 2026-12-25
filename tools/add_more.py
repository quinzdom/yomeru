#!/usr/bin/env python3
"""Add every word, set phrase, person and place of the user's other dictionaries, and modern names, to words.json.

Run:  tools/heavy.sh python3 -I tools/add_more.py --cache DIR --counts FILE --judged FILE      after add_sankoku.py

PERSONAL BUILD: 例解学習国語, 明鏡, 新明解 and 大辞林 are the user's own copies; data/local/names.tsv holds modern names
(name, reading, category, share of adults who know it, one sentence, source). The words already in the list keep their id,
frequency and difficulty. The first run keeps the list as it was in words.sankoku.json; later runs start from that file.

An entry is in the list already when a word there has its spelling and reading, belongs to the same JMdict entry, or is read
the same and written with the same kanji or fewer (蜜蜂: ミツバチ). Ids start with JMdict's number, else with 71 rgko12, 72 meikyo2,
73 smk8, 74 daijirin2, 75 modern names and ten more digits.
  frequency   from FILE: in how many Wikipedia articles, web pages and subtitle files the word stands, turned into
              wordfreq's scale by a fit on the words that wordfreq counts. Nothing found: the lowest frequency, so it comes last
  difficulty  as in add_sankoku.py
FILE of --judged: word id, share of adults who know it (0-100), flag. x: grammar or a chance sequence, never worth a card;
m: the spelling is mostly another word. Words nobody judged (rarer than all of these) and those under 5% get far: true;
tools/build_sentences.mjs looks for no sentences for them.
data/build/more.json: word id -> {dictionary: number of its entry}, for the added words.
"""
import collections
import importlib.util
import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, 'data', 'build')
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('add_sankoku', os.path.join(ROOT, 'tools', 'add_sankoku.py'))
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
N, D, R, hira, has_kanji = A.N, A.D, A.R, A.hira, A.has_kanji

ORDER = (('rg', '71'), ('mk', '72'), ('sm', '73'), ('dj', '74'))
WORD = re.compile(r'^[ぁ-ゖァ-ヺー・一-鿿㐀-䶿々〆ヶ、＝]+$')
READ = re.compile(r'^[ぁ-ゖァ-ヺー・、＝]+$')
LOWEST = 0.5


def solve(X, y):
    """Least squares by the normal equations."""
    n = len(X[0])
    M = [[sum(r[i] * r[j] for r in X) + (1e-6 if i == j else 0) for j in range(n)] + [sum(r[i] * v for r, v in zip(X, y))] for i in range(n)]
    for i in range(n):
        p = max(range(i, n), key=lambda k: abs(M[k][i]))
        M[i], M[p] = M[p], M[i]
        for k in range(n):
            if k != i:
                f = M[k][i] / M[i][i]
                M[k] = [a - f * b for a, b in zip(M[k], M[i])]
    return [M[i][n] / M[i][i] for i in range(n)]


def main(argv):
    opt = lambda k: argv[argv.index(k) + 1]
    cache = opt('--cache')
    path, base = os.path.join(BUILD, 'words.json'), os.path.join(BUILD, 'words.sankoku.json')
    data = open(path, 'rb').read()
    if 'more' in json.loads(data)['meta']:
        data = open(base, 'rb').read()
    else:
        N.write_atomic(base, data.decode())
    doc = json.loads(data)
    old = doc['words']
    d = N.load_all(cache)
    jm, kd = d['jm'], d['kd']
    dicts = D.load_dicts(cache, tuple(k for k, _ in ORDER))
    seq_at = {e['seq']: i for i, e in enumerate(jm)}

    kan = lambda s: frozenset(c for c in s if N.is_kanji(c))
    at = collections.defaultdict(list)
    for i, e in enumerate(jm):
        for r in e['r']:
            for k in e['k']:
                if not r[4] and (not r[3] or k[0] in r[3]):
                    at[D.norm(k[0]), hira(r[0])].append(i)
            if not e['k'] or r[4] or any('uk' in s['misc'] for s in e['s'][:2]):
                at[hira(r[0]), hira(r[0])].append(i)
    have, reads, taken = {}, collections.defaultdict(list), {w['id'].split('|')[0]: w['id'] for w in old}
    for w in old:
        for r in [w['r']] + w['rs']:
            have.setdefault((D.norm(w['w']), hira(r)), w['id'])
        reads[hira(w['r'])].append((kan(w['w']), w['id']))
    new, skipped, where, kinds = [], collections.Counter(), {}, {}

    def add(first, read, forms, entry, hits, code, name, src):
        if hits:
            i, seq = hits[0], jm[hits[0]]['seq']
        else:
            jm.append(dict(entry, seq=code))
            i, seq = len(jm) - 1, code
        it = N.Item(e=i, seq=seq, w=first, r=read, rs=[], L=0.0, Lw={}, est=False, hr=[], pri=N.entry_flags(jm[i]), forms=forms)
        wid = '%s|%s' % (seq, first)
        taken[seq] = wid
        for f in forms:
            have.setdefault((D.norm(f), hira(read)), wid)
        reads[hira(read)].append((kan(first), wid))
        where[wid], kinds[wid] = dict(src, pos=entry['s'][0]['pos']), name
        new.append(it)
        return wid

    for dic, code in ORDER:
        for e in dicts[dic]:
            first, read = e['keys'][0][:2]
            if e['kind'] in ('kanji', 'bound') or not A.says(e) or not WORD.match(first) or not READ.match(read) or len(first) < 2:
                skipped['no definition or not a word'] += 1
                continue
            name = e['kind'] in ('person', 'place', 'name')
            was = next((have[k] for k in ((D.norm(a), hira(b)) for a, b, _ in e['keys']) if k in have), None)
            if was is None and not name:
                c = kan(first)
                was = next((wid for x, wid in reads.get(hira(read), ()) if not c or not x or x <= c or c <= x), None)
            hits = []
            if was is None:
                keys = [(D.norm(a) if has_kanji(a) else hira(a), hira(b)) for a, b, _ in e['keys']]
                hits = list(dict.fromkeys(i for k in keys for i in at.get(k, ())))
                was = next((taken[jm[i]['seq']] for i in hits if jm[i]['seq'] in taken), None)
            if was is not None:
                skipped['in the list'] += 1
                if was in where:
                    where[was].setdefault(dic, e['id'])
                continue
            add(first, read, list(dict.fromkeys(a for a, b, _ in e['keys'] if hira(b) == hira(read))), A.as_entry(e), hits,
                '%s%010d' % (code, e['id']), e['kind'], {dic: e['id']})
    fame = {}
    tsv = os.path.join(ROOT, 'data', 'local', 'names.tsv')
    if os.path.exists(tsv):
        with open(tsv, encoding='utf-8') as f:
            for n, l in enumerate(f):
                w, r, cat, share = l.rstrip('\n').split('\t')[:4]
                wid = have.get((D.norm(w), hira(r)))
                if wid is None:
                    e = {'k': [(w, set(), set())] if hira(w) != hira(r) else [], 'r': [(r, set(), set(), [], False)],
                         's': [{'pos': ['n'], 'misc': set(), 'field': [], 'dial': [], 'stagk': [], 'stagr': [], 'ls': [], 'inf': [], 'xref': [], 'gloss': [], 'gtype': []}]}
                    wid = add(w, r, [w], e, [], '75%010d' % n, 'modern', {'names': n})
                q = min(0.98, max(0.02, float(share.strip('%')) / 100))
                fame[wid] = 100 / (1 + math.exp(-0.31 - 0.78 * math.log(q / (1 - q)))) # the scale of --judged, by 215 names in both
    print(len(new), 'new;', dict(skipped), dict(collections.Counter(kinds.values())), flush=True)

    judged = {}
    if '--judged' in argv:
        with open(opt('--judged'), encoding='utf-8') as f:
            for l in f:
                wid, share, flag = l.rstrip('\n').split('\t')
                judged[wid] = (float(share), flag)
                fame[wid] = float(share)                       # the judges read the dictionary's meaning, names.tsv may mean another

    # frequency
    C = json.load(open(opt('--counts'), encoding='utf-8'))
    src = ('wiki', 'web', 'sub')
    x = lambda w: [1.0] + [math.log10((C[s].get(w, 0) + 0.3) / C['docs'][s]) for s in src]
    twice = collections.Counter(w['w'] for w in old)
    fit = [w for w in old if not w.get('est') and twice[w['w']] == 1 and len(w['w']) > 1 and w['z'] > 1.3 and C['wiki'].get(w['w'], 0) + C['web'].get(w['w'], 0) > 2]
    co = solve([x(w['w']) for w in fit], [w['z'] for w in fit])
    err = sorted(abs(sum(a * b for a, b in zip(co, x(w['w']))) - w['z']) for w in fit)
    print('frequency from counts: %s on %d words, half within %.2f, 90%% within %.2f' % ([round(c, 2) for c in co], len(fit), err[len(err) // 2], err[len(err) * 9 // 10]), flush=True)
    used = collections.Counter()
    for w in old:
        used[w['w']] += 10 ** (w['z'] - 9)
    for it in new:
        found = sum(C[s].get(it.w, 0) for s in src)
        z = sum(a * b for a, b in zip(co, x(it.w))) if found else LOWEST
        L = 10 ** (z - 9)
        flag = judged.get('%s|%s' % (it.seq, it.w), (0, ''))[1]
        if flag:
            L = min(L, 0.02 * L) if flag == 'm' else 10 ** (LOWEST - 9)
        elif used[it.w]:                                       # another word's spelling has the counts already
            L = min(L, 0.02 * used[it.w])
        it.L = min(max(L, 10 ** (LOWEST - 9)), 10 ** (5.5 - 9))
        it.Lw = {it.w: it.L}
        used[it.w] += it.L
        it.shared = False
    rest = []
    for w in old:                                              # the old words give the scale
        i = seq_at.get(w['id'].split('|')[0])
        if i is None:
            continue
        rest.append((N.Item(e=i, seq=jm[i]['seq'], w=w['w'], r=w['r'], rs=w['rs'], L=10 ** (w['z'] - 9), Lw={w['w']: 10 ** (w['z'] - 9)}, est=bool(w.get('est')),
                            hr=[], pri=N.entry_flags(jm[i]), forms=[w['w']], comps=w['comps'], origin=w['origin'], segs=[s + ['on', s[0]] for s in w['segs']], acost=0.0), w))
    for it in new:
        a = N.align(it.w, it.r, kd) if has_kanji(it.w) else None
        it.segs, it.acost = a or ([[it.w, it.r, 'irr' if has_kanji(it.w) else 'kana', it.w]], 0.0)
        it.comps = N.comp_keys(it.segs)
        it.origin = N.set_origin(it, jm[it.e], kd)
        if not any(N.is_kata(c) for c in it.w) and has_kanji(it.w):
            it.r = hira(it.r)
            for s in it.segs:
                s[1] = hira(s[1])

    d['ev'] = N.evidence(jm, d['heads'])
    N.difficulty([a for a, _ in rest] + new, d, {})
    a, c = A.line([it.b for it, _ in rest], [w['b'] for _, w in rest])
    print('formula: old = %.3f + %.3f new' % (a, c), flush=True)
    ja = sorted(10 ** (w['z'] - 9) / w['p'] for w in old if w['p'])[len(old) // 2]
    more = []
    for it in new:
        w = {'id': it.seq + '|' + it.w, 'w': it.w, 'r': it.r, 'rs': [], 'z': round(math.log10(it.L * 1e9), 2), 'p': float('%.4g' % (it.L / ja)),
             'rank': 0, 'origin': it.origin, 'segs': [[s[0], s[1]] for s in it.segs], 'comps': it.comps, 'b': round(a + c * it.b, 3), 'bs': it.bs,
             'lv': 6, 'pos': N.pos_label(jm[it.e]), 'est': True}
        if it.w in N.ADULT:
            w['adult'] = True
        more.append(w)
    assert len({w['id'] for w in old + more}) == len(old) + len(more), 'word ids are not unique'
    if '--fast' not in argv:                                   # the ratings of teachers and dictionaries, over all words
        both = [dict(w) for w in old] + [dict(w) for w in more]
        for w in both:
            w.pop('x', None)
        res = R.rate(both, R.load_sources(cache), R.load_weights())
        n = len(old)
        a, c = A.line(res['b'][:n], [w['b'] for w in old])
        cols = {}
        for k in ('t', 'g', 'kg', 'kf', 'z'):
            rows = [(q[k], w['x'][k]) for q, w in zip(res['x'], old) if 'x' in w and (q[k] or w['x'][k])]
            cols[k] = A.line([q for q, _ in rows], [q for _, q in rows])
        for w, b, s, q in zip(more, res['b'][n:], res['bs'][n:], res['x'][n:]):
            w['b'], w['bs'] = a + c * b, s
            w['x'] = {k: round(cols[k][0] + cols[k][1] * v, 3) if v else 0 for k, v in q.items()}
        print('ratings: old = %.3f + %.3f new' % (a, c), flush=True)
    cuts = [max(w['b'] for w in old if w['lv'] == l) for l in range(1, 6)]
    # a share of adults who know the word says more than counts and spelling, which rate 染色体異常 hard and リヒター easy: 4 to 1, on the scale of adults who read 35,000 of the old words
    grown = sorted(w['b'] for w in old)[int(len(old) * 0.45)]
    for w in more:
        if w['id'] in fame:
            q = min(0.98, max(0.02, fame[w['id']] / 100))
            w['b'] = 0.2 * w['b'] + 0.8 * (grown - 1.7 * math.log(q / (1 - q)))
        w['b'] = round(max(-11.9, min(11.9, w['b'])), 3)
        w['lv'] = 1 + sum(w['b'] > v for v in cuts)
        if fame.get(w['id'], 0) < 5 or judged.get(w['id'], (0, ''))[1] == 'x':
            w['far'] = True
    words = sorted(old + more, key=lambda w: (-w['z'], w['rank'] or 10 ** 6, w['b']))
    for i, w in enumerate(words):
        w['rank'] = i + 1
    meta = doc['meta']
    meta['version'] += 1
    meta['counts']['words'], meta['more'] = len(words), {'added': len(more), 'by': 'tools/add_more.py', 'base': R.sha(data), 'kinds': dict(collections.Counter(kinds.values()))}
    meta['counts']['bands'] = {str(k): v for k, v in sorted(collections.Counter(w['lv'] for w in words).items())}
    pool = round(sum(w['p'] for w in words), 4)
    meta['coverage'].update(pool=pool, outside=round(max(0.0, 1 - meta['coverage']['grammar'] - pool), 4))
    out = argv[argv.index('--out') + 1] if '--out' in argv else BUILD
    N.write_atomic(os.path.join(out, 'more.json'), json.dumps(where, ensure_ascii=False, separators=(',', ':')))
    text = R.dumps(doc | {'words': words})
    N.write_atomic(os.path.join(out, 'words.json'), text if isinstance(text, str) else text.decode())
    print(json.dumps({'words': len(words), 'added': len(more), 'bands': meta['counts']['bands'], 'coverage': meta['coverage']}, ensure_ascii=False))
    kind = lambda k: sorted((w for w in more if kinds[w['id']] == k), key=lambda w: w['b'])
    for k in ('person', 'place', 'word', 'idiom', 'child', 'modern'):
        l = kind(k)
        for q in (0, 0.02, 0.1, 0.4, 0.9):
            print(k, q, [(w['w'], w['z'], w['b']) for w in l[int(len(l) * q):][:10]])


if __name__ == '__main__':
    main(sys.argv[1:])
