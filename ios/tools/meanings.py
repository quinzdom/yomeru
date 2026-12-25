#!/usr/bin/env python3
"""Which dictionary meaning each sentence uses, picked by Claude reading them.

  python3 -I ios/tools/meanings.py export DIR [N]   the open questions, most common words first, in N files (default 40): DIR/q01.txt ...
  python3 -I ios/tools/meanings.py import DIR       checks DIR/a01.txt ... and adds the answers to data/local/meanings.tsv
  python3 -I ios/tools/pack.py --plain data/build/pack_plain.sqlite   afterwards, puts them into the app (run it before export as well)

Question:  #12 出す（だす）
           E 1 内から外へ移す。        meanings of the easy dictionary
           S 1 中から外へやる。        meanings of the standard one
           a 耳を【出して】ください。   sentences a, b, c ...
Answer:    12 E 21 S 13                one digit per sentence, 0 = none fits
           12a （体の一部を）見えるようにする。   where E and S are both 0: a meaning in Claude's own words
           12b ×                          the word is only (part of) a name there, or another word: the sentence is dropped
"""
import os, re, sqlite3, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PACK, OUT = os.path.join(ROOT, 'data/build/pack_plain.sqlite'), os.path.join(ROOT, 'data/local/meanings.tsv')
db = sqlite3.connect('file:%s?mode=ro' % PACK, uri=True)

def questions():
    done = {tuple(l.split('\t')[:2]) for l in open(OUT, encoding='utf-8')} if os.path.exists(OUT) else set()
    defs, uses = {}, {}
    for w, easy, t in db.execute('select word, easy, text from def where source not in (select id from source where label=?) order by word, ord', ('Claude',)):
        defs.setdefault(w, {1: [], 0: []})[easy].append(t)
    for w, s, a, n, t in db.execute('select u.word, u.sent, u.start, u.len, s.text from use u join sent s on s.id=u.sent order by u.word, u.q desc, u.sent'):
        b = t.encode('utf-16-le')
        uses.setdefault(w, []).append((s, b[:2 * a].decode('utf-16-le') + '【' + b[2 * a:2 * (a + n)].decode('utf-16-le') + '】' + b[2 * (a + n):].decode('utf-16-le')))
    for ix, wid, w, r in db.execute('select ix, id, w, r from word order by z desc, ix'):
        d = defs.get(ix)
        if not d or max(map(len, d.values())) < 2: continue
        open_ = [u for u in uses.get(ix, []) if (wid, str(u[0])) not in done]
        if open_: yield wid, w, r, d[1], d[0], open_

def export(folder, files):
    os.makedirs(folder, exist_ok=True)
    rows = list(questions()); total = sum(len(x[5]) for x in rows); k, count, out = 0, 0, []
    key = open(os.path.join(folder, 'key.tsv'), 'w', encoding='utf-8')
    for n, (wid, w, r, easy, std, uses) in enumerate(rows, 1):
        out.append('#%d %s（%s）' % (n, w, r))
        out += ['%s %d %s' % (c, i, t) for c, l in (('E', easy), ('S', std)) for i, t in enumerate(l, 1)]
        out += ['%s %s' % (chr(97 + i), t) for i, (_, t) in enumerate(uses)]
        key.write('\t'.join([str(n), str(k + 1), wid, ','.join(str(s) for s, _ in uses)]) + '\n')
        count += len(uses)
        if count >= total * (k + 1) / files or n == len(rows):
            k += 1
            open(os.path.join(folder, 'q%02d.txt' % k), 'w', encoding='utf-8').write('\n'.join(out) + '\n'); out = []
    print(len(rows), 'words', total, 'sentences', k, 'files')

def load(folder):
    open_ = {wid: (e, s) for wid, _, _, e, s, _ in questions()}
    key = {}
    for l in open(os.path.join(folder, 'key.tsv'), encoding='utf-8'):
        n, k, wid, s = l.rstrip('\n').split('\t'); key[n] = (int(k), wid, s.split(','))
    lines, bad, answered, own = [], [], set(), {}
    files = sorted(f for f in os.listdir(folder) if re.fullmatch(r'a\d+\.txt', f))
    text = [l.strip() for f in files for l in open(os.path.join(folder, f), encoding='utf-8') if l.strip()]
    for l in text:
        m = re.fullmatch(r'(\d+)([a-z])\s+(.+)', l)
        if m: own[m[1], m[2]] = m[3]
    tally = dict(picks=0, names=0, first=0, none=0, own=0)
    for l in text:
        if re.match(r'\d+[a-z]\s', l): continue
        m = re.fullmatch(r'#?(\d+)(?:\s+E\s+(\d+))?(?:\s+S\s+(\d+))?', l)
        if not m or m[1] not in key or key[m[1]][1] not in open_ or m[1] in answered: bad.append(l); continue
        _, wid, sents = key[m[1]]; e, s = open_[wid]
        if any(len(l_) and (a is None or len(a) != len(sents) or max(map(int, a)) > len(l_)) for a, l_ in ((m[2], e), (m[3], s))): bad.append(l); continue
        answered.add(m[1])
        for i, sent in enumerate(sents):
            pe, ps = (int(a[i]) if a and l_ else 0 for a, l_ in ((m[2], e), (m[3], s)))
            mine = own.get((m[1], chr(97 + i)), '') if not pe and not ps else ''
            if re.search(r'名前(の一部)?。?$', mine): mine = '×'
            tally['names'] += mine == '×'; tally['picks'] += 1; tally['first'] += (pe or ps) == 1; tally['none'] += not pe and not ps; tally['own'] += mine not in ('', '×')
            lines.append('\t'.join([wid, sent, e[pe - 1] if pe else '', s[ps - 1] if ps else '', mine.replace('\t', ' ')]))
    with open(OUT, 'a', encoding='utf-8') as f: f.writelines(x + '\n' for x in lines)
    missing = sorted({key[n][0] for n in key if n not in answered and key[n][1] in open_})
    print(tally, 'unreadable lines', len(bad), bad[:5], 'words left', sum(n not in answered for n in key), 'in files', missing)

if __name__ == '__main__':
    if sys.argv[1] == 'export': export(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 40)
    else: load(sys.argv[2])
