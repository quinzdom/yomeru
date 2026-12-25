#!/usr/bin/env python3
"""Add every word of 三省堂国語辞典 第八版 to data/build/words.json.

Run:  tools/heavy.sh python3 -I tools/add_sankoku.py --cache DIR      after build_words.py and rate_words.py

PERSONAL BUILD: the dictionary is the user's own copy. The words already in the list keep their id, frequency and
difficulty, so that recorded answers mean the same as before; only ranks move. The first run keeps the list without
the additions in words.base.json, and every later run starts from that file. A new list from build_words.py replaces it.

A dictionary entry is in the list already when a word there has its spelling and reading, or belongs to the same JMdict
entry in another spelling (終に: 遂に). Every other entry with a definition is added, compounds and set phrases included.
Its id starts with JMdict's number (7 digits) where JMdict has the word, else with the dictionary's own (9 digits or more).
  frequency   wordfreq's count where it has the word whole, else the guess of build_words.estimate()
  difficulty  build_words.difficulty() and rate_words.rate() over old and new words together, put on the scale of the
              old words by a straight line through the values these had before
data/build/sankoku.json: word id -> [number of its dictionary entry, parts of speech in JMdict's codes], for the added words.
"""
import collections
import importlib.util
import json
import math
import os
import pickle
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, 'data', 'build')
sys.dont_write_bytecode = True


def tool(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, 'tools', name + '.py'))
    sys.modules[name] = m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


N, D, R = tool('build_words'), tool('build_local_defs'), tool('rate_words')
hira, has_kanji = N.hira, N.has_kanji
CODE = {'n': 'n', 'vs': 'vs', 'adj': 'adj-i', 'na': 'adj-na', 'adn': 'adj-pn', 'taru': 'adj-t', 'adv': 'adv', 'int': 'int', 'conj': 'conj', 'pn': 'pn',
        'exp': 'exp', 'bound': 'suf', 'func': 'prt', 'v': 'v5r', 'old': 'exp'}


GODAN = {'う': 'v5u', 'く': 'v5k', 'ぐ': 'v5g', 'す': 'v5s', 'つ': 'v5t', 'ぬ': 'v5n', 'ぶ': 'v5b', 'む': 'v5m', 'る': 'v5r'}


def says(e):
    return any(s['toks'] or s['ref'] for s in e['senses'])


def as_entry(e):
    """A dictionary entry in the shape of a JMdict entry."""
    end = hira(e['keys'][0][1])[-1]
    verb = lambda p: 'v1' if '一' in p else GODAN.get(end, 'v5r')
    pos = [verb(p) if N.dict_class(p) == 'v' else CODE[N.dict_class(p)] for p in e['pos']] or ['exp' if e['kind'] == 'idiom' else 'n']
    pos = (['n'] if 'vs' in pos and 'n' not in pos else []) + list(dict.fromkeys(pos))
    ks, rs = dict.fromkeys(a for a, b, _ in e['keys'] if hira(a) != hira(b)), dict.fromkeys(b for _, b, _ in e['keys'])
    ls = [('eng', '', ' '.join(e['orig']), '')] if e['orig'] else []
    return {'seq': str(e['id']), 'k': [(k, set(), set()) for k in ks], 'r': [(r, set(), set(), [], False) for r in rs],
            's': [{'pos': pos, 'misc': set(), 'field': [], 'dial': [], 'stagk': [], 'stagr': [], 'ls': ls, 'inf': [], 'xref': [], 'gloss': [], 'gtype': []}]}


def line(xs, ys):
    """Least squares: y = a + c x."""
    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
    c = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
    return my - c * mx, c


def main(argv):
    cache = argv[argv.index('--cache') + 1]
    path, base = os.path.join(BUILD, 'words.json'), os.path.join(BUILD, 'words.base.json')
    data = open(path, 'rb').read()
    if 'sankoku' in json.loads(data)['meta']:
        data = open(base, 'rb').read()
    else:
        N.write_atomic(base, data.decode())
    doc = json.loads(data)
    old = doc['words']
    with open(os.path.join(BUILD, 'RATED'), encoding='utf-8') as f:
        formula = json.load(f)['formula']                       # b and bs before the ratings
    assert len(formula['b']) == len(old), 'RATED belongs to another word list'

    d = N.load_all(cache)
    jm, sk = d['jm'], D.load_dicts(cache, ('sk',))['sk']
    kept, log = os.path.join(cache, 'chosen.pickle'), {}
    if os.path.exists(kept):
        items = pickle.load(open(kept, 'rb'))
    else:
        items = N.finish_words(N.choose(d, log)[0], d)
        pickle.dump(items, open(kept, 'wb'), protocol=5)
    print(len(items), 'candidates from JMdict', flush=True)

    # which entries are new?
    at = collections.defaultdict(list)
    for i, e in enumerate(jm):
        usual_kana = not e['k'] or any('uk' in s['misc'] for s in e['s'][:2])
        for r in e['r']:
            for k in e['k']:
                if not r[4] and (not r[3] or k[0] in r[3]):
                    at[D.norm(k[0]), hira(r[0])].append(i)
            if usual_kana or r[4]:
                at[hira(r[0]), hira(r[0])].append(i)
    have = {(D.norm(w['w']), hira(r)) for w in old for r in [w['r']] + w['rs']}
    taken = {w['id'].split('|')[0] for w in old}
    by_seq = {it.seq: it for it in items}
    new, skipped, number = [], collections.Counter(), {}
    for e in sk:
        keys = [(a if has_kanji(a) else hira(a), hira(b)) for a, b, _ in e['keys']]
        if any(k in have for k in [(a, hira(b)) for a, b, _ in e['keys']]):
            skipped['in the list'] += 1
            continue
        hits = list(dict.fromkeys(i for k in keys for i in at.get(k, ())))
        if any(jm[i]['seq'] in taken for i in hits):
            skipped['in the list in another spelling'] += 1
            continue
        if not says(e):
            skipped['no definition'] += 1
            continue
        first, read = e['keys'][0][:2]
        if hits:
            cls = {N.dict_class(p) for p in e['pos']}
            i = max(hits, key=lambda i: (N.same_kind(N.jm_classes(jm[i]), cls) if cls else True, jm[i]['seq'] in by_seq, bool(N.entry_flags(jm[i])), -i))
            it = by_seq.get(jm[i]['seq'])
            if it and not any((D.norm(it.w), hira(it.r)) == (D.norm(a), hira(b)) or it.w == b or hira(it.w) == hira(b) for a, b, _ in e['keys']):
                it = None                                      # JMdict's usual form is not one of this dictionary's
            seq = jm[i]['seq']
        else:
            jm.append(as_entry(e))
            i, it, seq = len(jm) - 1, None, str(e['id'])
        if it is None:
            it = N.Item(e=i, seq=seq, w=first, r=read, rs=[], L=0.0, Lw={}, est=True, hr=[], pri=N.entry_flags(jm[i]),
                        forms=list(dict.fromkeys(x for a, b, _ in e['keys'] for x in (a, b))))
            f = d['wf'].get(first)
            if f and len(first) > 1 and has_kanji(first):
                it.L, it.Lw, it.est = f, {first: f}, False
        taken.add(seq)
        have |= {(D.norm(it.w), hira(it.r))} | {(D.norm(a), hira(b)) for a, b, _ in e['keys'][:1]}
        number['%s|%s' % (seq, it.w)] = [e['id'], as_entry(e)['s'][0]['pos']]
        new.append(it)
    print(len(new), 'new;', dict(skipped), flush=True)

    # frequency
    d['ev'] = N.evidence(jm, d['heads'])
    ids = {w['id'] for w in old}
    mine = {id(it) for it in new}
    rest = [it for it in items if it.seq + '|' + it.w in ids and id(it) not in mine]
    N.estimate(d, rest + new, log)
    # Counts go by spelling: 人間 is にんげん, hardly ever じんかん, and 来た, 取っ are mostly pieces of the verbs.
    count, pieces = collections.Counter(), set(N.inflected_forms(jm, d['ev'])) | set(N.verb_stems(jm, d['ev']))
    entry = {e['seq']: e for e in jm}
    for w in old:                                              # 貴方 is mostly あなた, so its other spellings count as well
        for x in {w['w']} | {k[0] for k in entry[w['id'].split('|')[0]]['k'] if not k[1] & {'sK', 'iK'}}:
            count[x] += 10 ** (w['z'] - 9)
    for it in sorted(new, key=lambda it: (it.est, -it.L)):
        most = 0.02 * count[it.w] if count[it.w] else 10 ** (2.6 - 9) if it.w in pieces else 1
        if it.L > most:
            it.L, it.est = max(most, 10 ** (0.8 - 9)), True
            it.Lw = {it.w: it.L}
        count[it.w] += it.L
    for it in new:                                             # split the reading over the spelling
        a = N.align(it.w, it.r, d['kd']) if has_kanji(it.w) else None
        if it.segs is None or it.acost is None:
            it.segs, it.acost = a or ([[it.w, it.r, 'irr' if has_kanji(it.w) else 'kana', it.w]], 0.0)
        it.comps = N.comp_keys(it.segs)
        it.origin = it.origin or N.set_origin(it, jm[it.e], d['kd'])
        if it.origin != 'gairaigo' and has_kanji(it.w) and not any(N.is_kata(c) for c in it.w):
            it.r = hira(it.r)
            for s in it.segs:
                s[1] = hira(s[1])

    # difficulty: the formula first
    N.difficulty(rest + new, d, log)
    was = {w['id']: b for w, b in zip(old, formula['b'])}
    a, c = line([it.b for it in rest], [was[it.seq + '|' + it.w] for it in rest])
    print('formula: old = %.3f + %.3f new, %d words' % (a, c, len(rest)), flush=True)
    ja = sorted(10 ** (w['z'] - 9) / w['p'] for w in old if w['p'])[len(old) // 2]
    more = []
    for it in new:
        w = {'id': it.seq + '|' + it.w, 'w': it.w, 'r': it.r, 'rs': it.rs or [], 'z': round(math.log10(it.L * 1e9), 2), 'p': float('%.4g' % (it.L / ja)),
             'rank': 0, 'origin': it.origin, 'segs': [[s[0], s[1]] for s in it.segs], 'comps': it.comps, 'b': round(a + c * it.b, 3), 'bs': it.bs,
             'lv': 6, 'pos': N.pos_label(jm[it.e])}
        if it.est:
            w['est'] = True
        if it.w in N.ADULT:
            w['adult'] = True
        more.append(w)
    assert len({w['id'] for w in old + more}) == len(old) + len(more), 'word ids are not unique'

    # then the ratings, over all words
    both = [dict(w, b=b, bs=s) for w, b, s in zip(old, formula['b'], formula['bs'])] + more
    for w in both:
        w.pop('x', None)
    res = R.rate(both, R.load_sources(cache), R.load_weights())
    n = len(old)
    a, c = line(res['b'][:n], [w['b'] for w in old])
    err = sorted(abs(a + c * x - w['b']) for x, w in zip(res['b'], old))
    print('ratings: old = %.3f + %.3f new; half of the old words within %.2f, 95%% within %.2f' % (a, c, err[n // 2], err[n * 95 // 100]), flush=True)
    cols = {}
    for k in ('t', 'g', 'kg', 'kf', 'z'):
        rows = [(x[k], w['x'][k]) for x, w in zip(res['x'], old) if 'x' in w and (x[k] or w['x'][k])]
        cols[k] = line([x for x, _ in rows], [y for _, y in rows])
    cuts = [max(w['b'] for w in old if w['lv'] == l) for l in range(1, 6)]
    for w, b, s, x in zip(more, res['b'][n:], res['bs'][n:], res['x'][n:]):
        w['b'], w['bs'] = round(max(-11.9, min(11.9, a + c * b)), 3), s
        w['lv'] = 1 + sum(w['b'] > v for v in cuts)
        w['x'] = {k: round(cols[k][0] + cols[k][1] * v, 3) if v else 0 for k, v in x.items()}

    words = sorted(old + more, key=lambda w: (-w['z'], w['rank'] or 10 ** 6))
    for i, w in enumerate(words):
        w['rank'] = i + 1
    meta = doc['meta']
    meta['version'] += 1
    meta['counts']['words'], meta['sankoku'] = len(words), {'added': len(more), 'by': 'tools/add_sankoku.py', 'base': R.sha(data)}
    meta['counts']['bands'] = {str(k): v for k, v in sorted(collections.Counter(w['lv'] for w in words).items())}
    pool = round(sum(w['p'] for w in words), 4)
    meta['coverage'].update(pool=pool, outside=round(max(0.0, 1 - meta['coverage']['grammar'] - pool), 4))
    N.write_atomic(os.path.join(BUILD, 'sankoku.json'), json.dumps(number, ensure_ascii=False, separators=(',', ':')))
    text = R.dumps(doc | {'words': words})
    N.write_atomic(path, text if isinstance(text, str) else text.decode())
    print(json.dumps({'words': len(words), 'added': len(more), 'bands': meta['counts']['bands'], 'coverage': meta['coverage']}, ensure_ascii=False))


if __name__ == '__main__':
    main(sys.argv[1:])
