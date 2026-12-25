#!/usr/bin/env python3
"""The words of one novel, chapter by chapter, for the app: ios/Yomeru/Resources/book.json.

Run:  PYTHON tools/build_book.py ID [--ask DIR]      PYTHON has fugashi and unidic-lite; ID is in tools/books/books.json

Out: ios/Yomeru/Resources/book-ID.json. Beside the novel it reads tools/books/ID/extra.tsv and fixes.tsv (and tools/books/fixes.tsv, for all books),
data/local/novel/chance.tsv (word, reading, chance; from the app) and data/local/novel/ID/meanings.tsv.

PERSONAL BUILD: the novel is the user's own copy and is quoted in full sentences; the file never leaves the Mac and the phone.
Every word written with kanji gets the chapter it first stands in, how often it comes, and up to three sentences of the novel
(long ones cut at a comma around the word). The furigana printed in the book go before the reading of the analyser.
A spelling that is not in the word list becomes a word of its own, with the meaning of the same word in the list where JMdict
knows it (撲り殺す: 殴り殺す), else the one in --extra (tab-separated: spelling and reading as the
analyser gives them, meaning or "-" to leave it out, then the spelling and reading to show, if others). No meaning: left out and listed.
"""
import collections, glob, html, json, os, re, sqlite3, sys, zipfile
import fugashi

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))) if 'tools' in os.path.abspath(__file__) else os.path.expanduser('~/Documents/yomeru')
JM = os.path.expanduser('~/Documents/yomu/Yomu/Resources/dict.sqlite')
KJ = re.compile('[㐀-鿿々〆ヶ豈-﫿]'); T = fugashi.Tagger()
hira = lambda s: ''.join(chr(ord(c) - 96) if 'ァ' <= c <= 'ヶ' and c != 'ヶ' else c for c in s or '')
BIG = str.maketrans('ゃゅょっぁぃぅぇぉ', 'やゆよつあいうえお')
def small(r):
    r = re.sub('([きしちにひみりぎじびぴ])([やゆよ])', lambda m: m[1] + m[2].translate(str.maketrans('やゆよ', 'ゃゅょ')), r)
    return r

def load(path):
    """Chapters as lists of (text, [(start, length, ruby)])."""
    if os.path.isdir(path): names, read = [os.path.join(d, x) for d, _, f in os.walk(path) for x in f], lambda n: open(n, 'rb').read()
    else: z = zipfile.ZipFile(path); names, read = z.namelist(), z.read
    out = []
    for n in sorted(x for x in names if x.endswith(('.html', '.xhtml')) and 'nav' not in x):
        s = re.sub(r'(?s)<head.*?</head>|<rp\b.*?</rp>', '', read(n).decode('utf8'))
        s = re.sub(r'\s*[\r\n]+\s*', '', s) # a line break in the file is no line of the book
        s = re.sub(r'(?s)<ruby[^>]*>(.*?)</ruby>', lambda m: '\ue000' + re.sub(r'(?s)<rt[^>]*>(.*?)</rt>', lambda k: '\ue001' + re.sub('<[^>]+>', '', k[1]) + '\ue002', m[1]) + '\ue003', s)
        s = html.unescape(re.sub('<[^>]+>', '', re.sub('<br[^>]*>|</p>|</div>|</h[1-6]>', '\n', s)))
        lines = []
        for l in s.split('\n'):
            l = l.strip(); text = ''; rubies = []; i = 0; start = 0
            while i < len(l):
                c = l[i]
                if c == '\ue000': start = len(text)
                elif c == '\ue001':
                    j = l.index('\ue002', i); rubies.append((start, len(text) - start, hira(l[i + 1:j]))); start = len(text); i = j
                elif c != '\ue003' and not c.isspace(): text += c
                elif c.isspace(): text += '　' if c == '　' else ''
                i += 1
            if text: lines.append((text, rubies))
        if sum(len(t) for t, _ in lines) > 2000: out.append(lines)
    return out

def split_reading(surface, kana):
    """[(text, reading)], the reading only over kanji; None if they do not fit."""
    runs = re.findall('[㐀-鿿々〆ヶ豈-﫿0-9０-９]+|[^㐀-鿿々〆ヶ豈-﫿0-9０-９]+', surface)
    m = re.fullmatch(''.join('(.+?)' if KJ.search(r) else '(%s)' % re.escape(hira(r)) for r in runs), hira(kana))
    return [(r, g if KJ.search(r) else '') for r, g in zip(runs, m.groups())] if m else None

DICTS = (('sankoku8', 'S', '三省堂国語辞典 第八版'), ('smk8', 'N', '新明解国語辞典 第八版'), ('meikyo2', 'M', '明鏡国語辞典 第二版'), ('daijirin2', 'D', '大辞林 第四版'), ('rgko12', 'R', '例解学習国語辞典 第十二版'))

def meanings(items, new, words):
    """Which meaning each word has in its sentence. --known FILE (word, reading, chance; from the app) says which words are worth
    asking about; --ask DIR writes the questions; --answers FILE holds, for each word id, the code of the
    meaning and of a second one where it adds something."""
    opt = lambda k: {'--known': os.path.join(ROOT, 'data/local/novel/chance.tsv'), '--answers': os.path.join(ROOT, 'data/local/novel', sys.argv[1], 'meanings.tsv')}.get(k) or (sys.argv[sys.argv.index(k) + 1] if k in sys.argv else None)
    db = sqlite3.connect('file:%s?mode=ro' % os.path.join(ROOT, 'data/local/defs.sqlite'), uri=True)
    P = {tuple(l.split('\t')[:2]): (float(l.split('\t')[2]), l.strip().split('\t')[4]) for l in open(opt('--known'))} if opt('--known') else {}
    W, asked, wrong = {w['id']: (w['w'], w['r']) for w in words}, [], []
    for it in items.values():
        n = new.get(it['id']); base = n['like'] if n else it['id']
        if n and n['def']: it['d'] = [[n['def'], 'よめる']]; continue
        d = {}
        for src, text in db.execute('select src, text from defs where word_id = ? order by ord', (base,)): d.setdefault(src, []).append(text)
        codes = [(c + str(i), t, label) for src, c, label in DICTS for i, t in enumerate(d.get(src, []), 1)]
        if not codes: wrong.append((it['id'], 'no meaning')); continue
        p, known = P.get(W[base], (0, ''))
        if n: it['d'] = [list(codes[0][1:])]
        if (n and n['ask']) or (p < .9 and known != 'known'):
            if len(d.get('sankoku8', next(iter(d.values())))) > 1: it['s'] = it['s'][:1] # the meaning belongs to this sentence
            asked.append((it, n['w'] if n else W[base][0], n['r'] if n else W[base][1], codes))
    if opt('--ask'):
        k = 6
        open(os.path.join(opt('--ask'), 'key.txt'), 'w').write('\n'.join(x[0]['id'] for x in asked)) # line n: the word of question n
        for i in range(k):
            with open(os.path.join(opt('--ask'), 'q%d.txt' % (i + 1)), 'w') as f:
                for j in range(i * len(asked) // k, (i + 1) * len(asked) // k):
                    it, w, r, codes = asked[j]; s = it['s'][0]; t = ''.join(x[0] for x in s['f'])
                    few = [c for c in codes if c[0][0] in 'SNM'] or codes
                    f.write('#%d %s（%s） %s【%s】%s\n%s\n' % (j + 1, w, r, t[:s['a']], t[s['a']:s['a'] + s['n']], t[s['a'] + s['n']:], '\n'.join(c[0] + ' ' + c[1] for c in few)))
    if os.path.exists(opt('--answers')): # word id, codes; "=" and a meaning in Claude's own words
        said = dict(l.rstrip('\n').split('\t', 1) for l in open(opt('--answers')))
        for it, w, r, codes in asked:
            f = said.get(it['id'], '').split(None, 1); by = {c[0]: list(c[1:]) for c in codes}
            if not f: it['d'] = [list(codes[0][1:])]
            elif f[0] == '=': it['d'] = [[f[1], 'よめる']]
            elif f[0] in by: it['d'] = [by[f[0]]] + ([by[f[1]]] if len(f) > 1 and f[1] in by else [])
            else: it['d'] = [list(codes[0][1:])]
    for it in items.values(): # the rest of the entry, after the meaning it has here
        rest = [t for t, in db.execute("select text from defs where word_id = ? and src = 'sankoku8' order by ord", ((new[it['id']]['like'] if it['id'] in new else it['id']),))]
        if 'd' in it:
            rest = [t for t in rest if t != it['d'][0][0]]
            if rest: it['d'] = [it['d'][0]] + [[t, DICTS[0][2]] for t in rest]
    print(len(asked), 'asked,', sum('d' in x[0] for x in asked), 'with a meaning,', len(wrong), 'wrong'); return wrong

def main():
    about, extra = json.load(open(os.path.join(ROOT, 'tools/books/books.json')))[sys.argv[1]], {}
    book, own = glob.glob(os.path.expanduser(about['file']))[0], os.path.join(ROOT, 'tools/books', sys.argv[1])
    for l in open(os.path.join(own, 'extra.tsv')):
        f = l.rstrip('\n').split('\t')
        if len(f) >= 3: extra[(f[0], f[1])] = f[2:]
    words = json.load(open(os.path.join(ROOT, 'data/build/words.json')))['words']
    by, seq = collections.defaultdict(list), collections.defaultdict(list)
    for i, w in enumerate(words):
        by[w['w']].append(w); seq[w['id'].split('|')[0]].append(w)
    jm = sqlite3.connect('file:%s?mode=ro' % JM, uri=True)
    def same(o, r):
        """The word of the list that JMdict holds under this spelling."""
        for (e,) in jm.execute('select entry from keys where key = ? order by rank', (o,)):
            for w in seq.get(str(e), []):
                if hira(w['r']) == r or r in map(hira, w['rs']): return w
        return None
    def find(o, r):
        got = [w for w in by.get(o, []) if hira(w['r']) == hira(r) or hira(r) in map(hira, w['rs'])]
        return got[0] if got else same(o, hira(r))
    # Mistakes of the analyser that a reader found: its word and reading, then the right ones ("-": no card) and a meaning if no dictionary has one.
    fixes = {}
    for l in [*open(os.path.join(ROOT, 'tools/books/fixes.tsv')), *open(os.path.join(own, 'fixes.tsv'))]:
        f = l.rstrip('\n').split('\t'); fixes[(f[0], f[1])] = f[2:]
    grade = dict(sqlite3.connect('file:%s?mode=ro' % os.path.join(ROOT, 'ios/Yomeru/Resources/pack.sqlite'), uri=True).execute('select c, grade from kanji'))
    items, new, unsure, away = {}, {}, collections.Counter(), {}
    chapters = load(book); names = []; size = [0] * len(chapters) # running words of each chapter
    for c, lines in enumerate(chapters):
        names.append(lines[0][0].replace('　', ' '))
        for text, rubies in lines:
            toks, at = [], 0
            for w in T(text):
                a = text.index(w.surface, at); b = a + len(w.surface); at = b; f = w.feature
                if f.pos1 in ('補助記号', '空白', '記号'): continue
                kana, base, own = hira(f.kana or ''), f.orthBase or w.surface, hira(f.kanaBase or f.kana or '')
                rub = [x for x in rubies if a <= x[0] and x[0] + x[1] <= b]
                furi = split_reading(w.surface, kana) if kana else None
                if rub:
                    pieces, p = [], a # the book's own furigana over the analyser's
                    guess = {}
                    if furi:
                        q = a
                        for t, r in furi: guess[(q, len(t))] = r; q += len(t)
                    said = {} # one reading for each run of kanji: the book prints one over each kanji
                    joined = []
                    for s, n, r in rub:
                        if joined and joined[-1][0] + joined[-1][1] == s: joined[-1] = (joined[-1][0], joined[-1][1] + n, joined[-1][2] + r)
                        else: joined.append((s, n, r))
                    rub = joined
                    for s, n, r in rub:
                        g = guess.get((s, n))
                        said[(s, n)] = g if g and g.translate(BIG) == r.translate(BIG) else small(r)
                    if all(guess.get(k) == v for k, v in said.items()): pass
                    else:
                        whole = ''.join(said.get((a + m.start(), len(m[0])), hira(m[0]) if not KJ.search(m[0]) else '\0') for m in re.finditer('[㐀-鿿々〆ヶ豈-﫿]+|[^㐀-鿿々〆ヶ豈-﫿]+', w.surface))
                        if '\0' not in whole:
                            kana = whole; furi = split_reading(w.surface, kana)
                            runs = re.findall('[㐀-鿿々〆ヶ豈-﫿]+|[^㐀-鿿々〆ヶ豈-﫿]+', base); k = [v for _, v in sorted(said.items())]
                            if sum(1 for x in runs if KJ.search(x)) == len(k):
                                it = iter(k); own = ''.join(next(it) if KJ.search(x) else hira(x) for x in runs)
                        else: unsure[(w.surface, str(rub))] += 1
                toks.append(dict(a=a, n=b - a, s=w.surface, furi=furi, base=base, r=own, ruby=bool(rub), lemma=f.lemma or '', pos1=f.pos1, name=f.pos2 == '固有名詞', num=f.pos2 == '数詞'))
            for t in toks:
                t['w'] = None
                if not KJ.search(t['s']) or t['num'] or not t['r'] or t['pos1'] in ('助動詞', '助詞'): continue
                if len(t['base']) == 1 and t['pos1'] in ('接頭辞', '接尾辞'): continue
                o, r = t['base'], t['r']; got = [w for w in by.get(o, []) if hira(w['r']) == r or r in map(hira, w['rs'])]
                if not got and not t['ruby'] and o in by: got = [max(by[o], key=lambda w: w['p'])] # the analyser's reading is the less sure one
                key = (got[0]['w'], got[0]['r']) if got else (o, r)
                if key in fixes or (o, r) in fixes:
                    f = fixes.get(key) or fixes[(o, r)]
                    whole = ''.join(KJ.findall(f[0]))
                    there = whole in ''.join(KJ.findall(text[max(0, t['a'] - len(f[0])):t['a'] + t['n'] + len(f[0])]))
                    if f[0] == '-': continue
                    # A part of a longer word only where the longer word stands: 杯 is 力一杯 only there. (The first book was read with every fix applied everywhere.)
                    if not about.get('fixEverywhere') and len(whole) > len(KJ.findall(key[0])) and not there: f = [key[0], key[1]]
                    o, r, got = f[0], f[1], [w for w in by.get(f[0], []) if hira(w['r']) == hira(f[1])]
                    if len(f) > 2: extra[(o, r)] = [f[2]]
                    x = text.find(o, max(0, t['a'] - len(o) + 1), t['a'] + t['n'] + len(o) - 1)
                    if x >= 0 and x <= t['a'] and x + len(o) >= t['a'] + t['n']: t['mark'] = (x, len(o)) # the whole word is marked
                if got: t['w'] = got[0]['id']
                elif (o, r) in extra and extra[(o, r)][0] == '-': continue
                else:
                    b, e = find(o, r), extra.get((o, r))
                    if not b:
                        l = [w for w in by.get(t['lemma'], []) if hira(w['r']) == r]; b = l[0] if l else None
                    if not b and not e and t['pos1'] == '動詞' and re.search('[えけげせてねべめれ]る$', o): # 喰える is 喰う
                        z = dict(zip('えけげせてねべめれ', 'うくぐすつぬぶむる'))[o[-2]]
                        b = find(o[:-2] + z, r[:-2] + z)
                        if b: t['w'] = b['id']; continue
                    if e: b = None
                    elif not b:
                        away.setdefault((o, r), [0, t['pos1'], text[max(0, t['a'] - 15):t['a'] + 15]])[0] += 1
                        continue
                    if b and set(KJ.findall(o)) <= set(KJ.findall(b['w'])): t['w'] = b['id']; continue # 黙りこむ is 黙り込む
                    if e and len(e) > 2: o, r = e[1], e[2]
                    if e and o in by and find(o, r): t['w'] = find(o, r)['id']; continue # the list has the whole word after all
                    k = '90%s|%s' % (r, o)
                    if k not in new:
                        # A kanji that the word in the list does not have, learned after the third school year: the estimate of that word says nothing.
                        new[k] = {'id': k, 'w': o, 'r': r, 'like': b['id'] if b else None, 'def': e[0] if e else None,
                                  'ask': 1 if not b or any(grade.get(c, 8) > 3 for c in KJ.findall(o) if c not in b['w']) else 0}
                    t['w'] = k
            size[c] += len(toks)
            for i, t in enumerate(toks):
                if not t['w']: continue
                it = items.setdefault(t['w'], {'id': t['w'], 'c': c, 'n': 0, 'k': collections.Counter(), 'o': size[c] - len(toks) + i, 's': []}); it['n'] += 1; it['k'][c] += 1
                left, right = (t['mark'][0], sum(t['mark'])) if 'mark' in t else (t['a'], t['a'] + t['n'])
                lo = max(text.rfind(x, 0, t['a']) for x in '。！？「」『』') + 1
                hi = min([k + 1 for k in (text.find(x, t['a'] + t['n']) for x in '。！？') if k >= 0] + [k for k in (text.find(x, t['a'] + t['n']) for x in '「」『』') if k >= 0] + [len(text)])
                cuts = [lo] + [k + 1 for k in range(lo, hi) if text[k] == '、'] + [hi]
                a = max(k for k in cuts if k <= left); b = min(k for k in cuts if k >= right)
                while b < hi and min(k for k in cuts if k > b) - a <= 46: b = min(k for k in cuts if k > b)
                while a > lo and b - max(k for k in cuts if k < a) <= 46: a = max(k for k in cuts if k < a)
                part = [x for x in toks if a <= x['a'] and x['a'] + x['n'] <= b]
                if b - a < 6 or b - a > 80: 
                    if it['s']: continue
                furi, p = [], a
                for x in part:
                    if x['a'] > p: furi.append([text[p:x['a']], ''])
                    furi += [[s, r] for s, r in x['furi']] if x['furi'] and KJ.search(x['s']) else [[x['s'], '']]
                    p = x['a'] + x['n']
                if p < b: furi.append([text[p:b], ''])
                merged = []
                for s, r in furi:
                    if merged and not r and not merged[-1][1]: merged[-1][0] += s
                    else: merged.append([s, r])
                hard = sum(1 for x in part if KJ.search(x['s']) and x is not t)
                it['s'].append((abs(b - a - 24) + 2 * hard + (0 if a == lo and b == hi else 6) + 3 * (it['c'] != c), {'f': merged, 'a': (t.get('mark') or (t['a'],))[0] - a, 'n': t['mark'][1] if 'mark' in t else t['n'], 't': ['%d,%d,%d,%s' % (x['a'] - a, x['n'], 3 if x['name'] else 4 if x['pos1'] in ('助詞', '助動詞') else 0, x['w'] or '') for x in part if KJ.search(x['s'])]}))
    for it in items.values():
        seen, keep = set(), []
        for _, s in sorted(it['s'], key=lambda x: x[0]):
            k = ''.join(f[0] for f in s['f'])
            if k not in seen: seen.add(k); keep.append(s)
            if len(keep) == 3: break
        it['s'] = keep; it['o'] = 1000 * it['o'] // size[it['c']]; it['k'] = sorted(it['k'].items())
    wrong = meanings(items, new, words)
    usual = {} # the most common word with each kanji
    for w in words:
        for c in set(KJ.findall(w['w'])):
            if c not in usual or w['p'] > usual[c]['p']: usual[c] = w
    for n in new.values():
        k = [c for c in KJ.findall(n['w']) if c in usual]
        if k: n['as'] = min((usual[c] for c in k), key=lambda w: w['p'])['id']
    for w in wrong: print('WRONG', *w)
    out = {'title': about['title'], 'source': about['source'], 'chapters': names, 'size': size, 'new': [{k: v for k, v in w.items() if k in ('id', 'w', 'r', 'like', 'as', 'ask') and v} for w in new.values()], 'words': list(items.values())}
    json.dump(out, open(os.environ.get('OUT', os.path.join(ROOT, 'ios/Yomeru/Resources/book-%s.json' % sys.argv[1])), 'w'), ensure_ascii=False, separators=(',', ':'))
    print(names); print(len(items), 'words,', len(new), 'not in the list,', len(away), 'left out for want of a meaning; furigana of the book that did not fit:', len(unsure))
    with open(os.environ.get('LEFT', '/dev/stdout'), 'w') as f:
        for k, v in sorted(away.items(), key=lambda x: -x[1][0]): f.write('\t'.join(map(str, [*k, *v])) + '\n')
    print(collections.Counter(it['c'] for it in items.values()))
main()
