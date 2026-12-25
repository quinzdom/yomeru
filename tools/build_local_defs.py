#!/usr/bin/env python3
"""Read the user's own Japanese dictionaries and write data/local/defs.sqlite.

Run:  python3 -I tools/build_local_defs.py [--cache DIR] [--words FILE] [--out DIR]

Python 3.13 standard library only. The dictionaries are Yomitan archives in
~/Downloads/Dictionaries. They are opened read-only, parsed as data and never
executed. This is for a personal build: what comes from them goes to data/local/.

  rg  小学館 例解学習国語辞典 第十二版   easy definitions, furigana, school year
  sk  三省堂国語辞典 第八版            standard definitions, 1st choice
  sm  新明解国語辞典 第八版            standard, 2nd
  mk  明鏡国語辞典 第二版              standard, 3rd
  dj  大辞林 第四版                    standard, 4th

load_dicts() is also used by build_words.py, which looks up which dictionaries
list a word, with which reading, spelling, part of speech and usage label.
"""
import collections
import importlib.util
import json
import os
import pickle
import re
import sqlite3
import sys
import tempfile
import unicodedata
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DICT_DIR = os.path.expanduser('~/Downloads/Dictionaries')
ARCHIVES = {
    'rg': '[JA-JA] 小学館例解学習国語 第十二版[2025-08-18].zip',
    'sk': '[JA-JA] 三省堂国語辞典\u3000第八版.zip',
    'sm': '[Monolingual] 新明解国語辞典 第八版 (Recommended).zip',
    'mk': '[Monolingual] 明鏡国語辞典 第二版 (Recommended Improved).zip',
    'dj': '[JA-JA] 大辞林\u3000第四版.zip',
}
SRC_NAME = {'rg': 'rgko12', 'sk': 'sankoku8', 'sm': 'smk8', 'mk': 'meikyo2', 'dj': 'daijirin2'}
PARSER_VERSION = 7

# --------------------------------------------------------------------------
# characters

KATA2HIRA = {c: c - 0x60 for c in range(0x30A1, 0x30F7)}


def hira(s):
    return s.translate(KATA2HIRA)


def is_kanji(c):
    return '\u3400' <= c <= '\u9fff' or c in '々〆' or '\uf900' <= c <= '\ufaff' or '\U00020000' <= c <= '\U0003ffff'


def has_kanji(s):
    return any(is_kanji(c) for c in s)


def is_kana(c):
    return '\u3041' <= c <= '\u3096' or '\u30a1' <= c <= '\u30fa' or c in 'ー・ヽヾゝゞ'


def norm(s):
    """Full-width Latin letters and digits to half-width; everything else as is."""
    return ''.join(chr(ord(c) - 0xFEE0) if '\uff10' <= c <= '\uff19' or '\uff21' <= c <= '\uff3a' or '\uff41' <= c <= '\uff5a'
                   else c for c in s)


# --------------------------------------------------------------------------
# walking structured content

def archive(key):
    want = unicodedata.normalize('NFC', ARCHIVES[key])
    for n in os.listdir(DICT_DIR):
        if unicodedata.normalize('NFC', n) == want:
            return os.path.join(DICT_DIR, n)
    raise FileNotFoundError('dictionary not found: %s' % ARCHIVES[key])


def rows_of(key):
    with zipfile.ZipFile(archive(key)) as z:
        banks = [n for n in z.namelist() if re.search(r'term_bank_\d+\.json$', n)]
        for n in sorted(banks, key=lambda s: int(re.findall(r'\d+', s)[-1])):
            yield from json.loads(z.read(n))


def kids(o):
    """Child nodes of a node or list."""
    c = o.get('content') if isinstance(o, dict) else o
    if c is None:
        return []
    return c if isinstance(c, list) else [c]


def name(o):
    return (o.get('data') or {}).get('name') if isinstance(o, dict) else None


def find(o, want, stop=()):
    """All nodes called `want` below o, outermost only."""
    out = []
    for x in kids(o):
        if isinstance(x, (dict, list)):
            n = name(x) if isinstance(x, dict) else None
            if n == want:
                out.append(x)
            elif n not in stop:
                out += find(x, want, stop)
    return out


def plain(o, drop=()):
    """Text below o. Marks above kanji (rt) and pictures are left out."""
    if isinstance(o, str):
        return o
    if isinstance(o, list):
        return ''.join(plain(x, drop) for x in o)
    if not isinstance(o, dict) or o.get('tag') in ('rt', 'img') or name(o) in drop:
        return ''
    return plain(o.get('content') or '', drop)


def latin(*texts):
    """Latin words in the printed original spelling: ['personal', 'computer']."""
    out = []
    for t in texts:
        t = re.sub(r'\((?:和製|米|英|独|仏|伊|蘭|葡|西|露|ギ|ラ|梵|中国?|朝鮮?|ド|フ|イ|オ|ポ|ス|ロ|サ)\)', ' ', norm(t))
        out += [x.lower() for x in re.findall(r"[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.-]*", t)]
    return list(dict.fromkeys(x.strip(".'’-") for x in out if len(x.strip(".'’-")) > 1))


def running(o, drop):
    """Text of an entry as a small corpus: no headword marks, no quoted classics."""
    if isinstance(o, str):
        return o
    if isinstance(o, list):
        return ''.join(running(x, drop) for x in o)
    if not isinstance(o, dict) or o.get('tag') in ('rt', 'img'):
        return ''
    n, d = name(o), o.get('data') or {}
    if n in drop or n is None and any(k in drop for k in d):
        return ' ' if n in HEADMARK or 'b' in d else ''
    if n == '用例' and find(o, '出典'):
        return ''
    t = running(o.get('content') or '', drop)
    return t + '\n' if o.get('tag') in ('div', 'li') else t


HEADMARK = ('見出相当部', '見出語省略', '語幹相当部')
RUBY = ('ルビG', 'ルビ', '見出相当部', '見出語省略', '語幹相当部', '参照語義番号G', 'ref-small', 'アクセント', 'アクセントG', '語義番号', '語義Gnum',
        '歴史仮名', '原綴', '原綴G', '返り点', '専門G', '専門', '使用域G', '品詞G', '共通ロゴ', '言換M', 'num', 'b', 'acc')


# A definition is first a list of tokens: plain strings, and ('ruby', kana) for a
# reading that stands in brackets behind the kanji it belongs to.

class Text:
    def __init__(self):
        self.t = []

    def add(self, s):
        if s:
            if self.t and isinstance(self.t[-1], str):
                self.t[-1] += s
            else:
                self.t.append(s)

    def ruby(self, s):
        s = s.strip('()（）|')
        if s:
            self.t.append(('ruby', s))

    def pair(self, base, reading):
        self.t.append(('pair', base, reading))


CIRCLED = {c: i + 1 for i, c in enumerate('①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚')}
CIRCLED.update({c: i + 1 for i, c in enumerate('㊀㊁㊂㊃㊄㊅㊆㊇㊈㊉')})
CIRCLED.update({c: i + 1 for i, c in enumerate('❶❷❸❹❺❻❼❽❾❿⓫⓬⓭⓮⓯⓰⓱⓲⓳⓴')})


def link_of(o):
    """(expression, shown text, sense numbers) of the first link below o."""
    for x in kids(o):
        if isinstance(x, dict):
            if x.get('tag') == 'a' and str(x.get('href', '')).startswith('?query='):
                q = x['href'][7:].replace('&wildcards=off', '')
                if q.startswith('【例解】'):              # the arrow itself links to the legend
                    continue
                shown = plain(x)
                nums = [CIRCLED[c] for c in shown if c in CIRCLED]
                shown = ''.join(c for c in shown if c not in CIRCLED)
                return q, shown, nums
            got = link_of(x)
            if got:
                return got
        elif isinstance(x, list):
            got = link_of(x)
            if got:
                return got
    return None


def links_of(o):
    """Every link below o, in order."""
    out = []
    for x in kids(o):
        if isinstance(x, dict) and x.get('tag') == 'a':
            got = link_of([x])
            if got:
                out.append(got)
        elif isinstance(x, (dict, list)):
            out += links_of(x)
    return out


def bare_number(out):
    """A sense number that is not attached to a word before it."""
    last = out.t[-1] if out.t else ''
    if not last or isinstance(last, str) and last[-1] in '。、（「〔・ \n':
        out.add('\x06')


# --------------------------------------------------------------------------
# one parser per dictionary. Each yields entries:
#   d, id      dictionary, number
#   keys       [(spelling, reading)] under which the entry is found, main one first
#   kind       word | idiom | child | bound | kanji | name
#   mark       '**' '*' '+' (sk, sm) or '1'..'6' (rg), else ''
#   forms      [(spelling, may be written in kana)] in the order printed
#   pos        [labels as printed]
#   senses     [{pos, lab, dom, forms, toks, ref, abbr, old, ex, links}]; \x06 in toks stands
#              for a bare sense number (①を用いた料理), which means the headword
#   orig       original spelling of a loanword as printed (curry), lower case
#   txt        running text of the entry (definitions and modern examples, without
#              the headword), used by build_words.py to count how often words occur

def sense(**kw):
    s = {'pos': [], 'lab': [], 'dom': [], 'forms': [], 'toks': [], 'ref': None, 'abbr': False, 'old': False, 'ex': 0, 'exs': [], 'links': []}
    s.update(kw)
    return s


# 三省堂 -------------------------------------------------------------------

def sk_forms(o):
    out = []
    for f in find(o, '表記'):
        kana_ok = bool(find(f, '仮名書き可'))
        s = plain(f, ('red',)).replace('：', '').replace('＝', '').replace('・', '').strip()
        if s:
            out.append((norm(s), kana_ok))
    return out


def sk_pos(o, stop=()):
    out = []
    for p in find(o, '品詞', stop):
        s = plain(p)
        if not s:                                   # printed as a picture: [造語成分（後）]
            def title(x):
                if isinstance(x, dict):
                    if x.get('tag') == 'img':
                        return x.get('title') or ''
                    return title(x.get('content') or '')
                return ''.join(title(y) for y in x) if isinstance(x, list) else ''
            s = title(p)
        if s:
            out.append(s)
    return out


SK_SKIP = {'分書', '参照語義番号', '使用域G', '対義語G', '専門G', '用例G', '共通ロゴ', '参照矢印', '語構成',
           'アクセント', '平板', 'カット', 'アクセント表記G', '原籍G', '参照表記G', '品詞G', '尊敬形G', '謙譲形G', '丁寧形G'}


def sk_text(o, out):
    """Definition text of 三省堂."""
    if isinstance(o, str):
        out.add(o)
        return
    if isinstance(o, list):
        for x in o:
            sk_text(x, out)
        return
    if not isinstance(o, dict) or o.get('tag') in ('rt', 'img'):
        return
    n = name(o)
    if n == '参照語義番号G':
        bare_number(out)
        return
    if n in SK_SKIP:
        return
    if n == '参照G' and find(o, '参照矢印'):          # ☞ see also
        return
    if n == '省略形':
        out.add('←')
        return
    if n == 'ルビG':
        out.ruby(plain(o))
        return
    if n in ('注記', '注解'):
        t = Text()
        for x in kids(o):
            sk_text(x, t)
        body = t.t
        if body and isinstance(body[0], str):
            body[0] = re.sub(r'^〔(?:＝|=)?', '（', body[0])
        if body and isinstance(body[-1], str):
            body[-1] = re.sub(r'〕$', '）', body[-1])
        for x in body:
            out.add(x) if isinstance(x, str) else out.t.append(x)
        return
    if n == '言換G':
        out.add('〈')
        first = True
        for x in find(o, '言換'):
            if not first:
                out.add('／')
            first = False
            for y in kids(x):
                sk_text(y, out)
        out.add('〉')
        return
    for x in kids(o):
        sk_text(x, out)


SK_EX_SKIP = SK_SKIP | {'注解', '注記', '参照G', '省略形', '語源', 'イントネーション', '電子検索キー', '専門', '使用域', '対義語', '語義番号', '出典'}


def sk_example(o, out):
    """One 用例 as pieces: text, ['ruby', kana] after the kanji it belongs to, ['w'] where the headword stands."""
    if isinstance(o, str):
        if o and out and isinstance(out[-1], str):
            out[-1] += o
        elif o:
            out.append(o)
    elif isinstance(o, list):
        for x in o:
            sk_example(x, out)
    elif isinstance(o, dict) and o.get('tag') not in ('rt', 'img') and name(o) not in SK_EX_SKIP:
        n = name(o)
        if n == '見出相当部' and '━' in plain(o):
            for i, x in enumerate(plain(o).split('━')):
                if i:
                    out.append(['w'])
                sk_example(x, out)
        elif n == 'ルビG':
            t = plain(o).strip('()（）|')
            if t:
                out.append(['ruby', t])
        elif n == '言換G':                              # 〈を／に〉: the first will do
            sk_example((find(o, '言換') or [''])[0], out)
        else:
            sk_example(o.get('content') or '', out)
    return out


def parse_sk():
    groups = collections.OrderedDict()
    for r in rows_of('sk'):
        if r[2] in ('子', '句'):                     # only a list of links
            continue
        g = groups.setdefault(r[6], {'keys': [], 'c': r[5]})
        g['keys'].append((norm(r[0]), norm(r[1] or r[0]), r[4]))
    for q, g in groups.items():
        blocks = g['c'][0]['content']
        blocks = blocks if isinstance(blocks, list) else [blocks]
        head = next((b for b in blocks if name(b) in ('見出部', '子見出部', '句見出部')), None)
        body = next((b for b in blocks if name(b) in ('解説部', '子解説部', '句解説部')), None)
        if head is None or body is None:
            continue
        kind = {'見出部': 'word', '子見出部': 'child', '句見出部': 'idiom'}[name(head)]
        mark = '**' if find(head, 'rank3') else '*' if find(head, 'rank2') else '+' if find(head, 'rank1') else ''
        pos0, forms = sk_pos(head), sk_forms(head)
        lab0 = [plain(x) for x in find(head, '使用域')]
        orig = latin(*[plain(x) for x in find(g['c'][0], '原綴')])
        senses = []
        pos0 = pos0 or [p for x in kids(body) if name(x) == '見出部要素' for p in sk_pos(x)]
        lab0 += [plain(x) for y in kids(body) if name(y) == '使用域G' for x in find(y, '使用域')]
        for big in [x for x in kids(body) if name(x) == '大語義']:
            pos1, lab1, dom1, forms1 = pos0, list(lab0), [], []
            for x in kids(big):
                n = name(x)
                if n == '見出部要素':
                    pos1 = sk_pos(x) or pos1
                    forms1 = sk_forms(x) or forms1
                    lab1 += [plain(y) for y in find(x, '使用域')]
                elif n == '使用域G':
                    lab1 = lab1 + [plain(y) for y in find(x, '使用域')]
                elif n in ('専門G', '電子検索キー'):
                    dom1 = dom1 + [plain(y) for y in find(x, '専門')]
                elif n == '語義':
                    senses += sk_sense(x, pos1, lab1, dom1, forms1)
            if not forms:
                forms = list(forms1)
            else:
                forms += [f for f in forms1 if f[0] not in [y[0] for y in forms]]
        yield {'d': 'sk', 'id': q, 'keys': g['keys'], 'kind': kind, 'mark': mark, 'forms': forms, 'pos': pos0, 'senses': senses,
               'orig': orig, 'txt': running(body, RUBY)}


def sk_sense(o, pos, lab, dom, forms, pre=()):
    lab, dom, forms = list(lab), list(dom), list(forms)
    note, text, ref, ex, exs, subs, got = Text(), Text(), None, 0, [], [], False
    note.t = list(pre)
    for x in kids(o):
        n = name(x)
        if n in ('専門G', '電子検索キー'):
            dom += [plain(y) for y in find(x, '専門')]
        elif n == '使用域G':
            lab += [plain(y) for y in find(x, '使用域')]
        elif n == '見出部要素':
            forms = [f for f in sk_forms(x)] or forms
            pos = sk_pos(x) or pos
            for y in kids(x):
                if name(y) in ('注記', '使用域G'):
                    lab += [plain(z) for z in find(y, '使用域')]
                    if name(y) == '注記' and '方言' in plain(y):
                        lab.append('方')
        elif n == '注記' and not got:
            sk_text(x, note)
        elif n == '語釈':
            got = True
            lab += [plain(y) for y in find(x, '使用域')] if re.match(r'^〔', plain(x)) else []
            sk_text(x, text)
        elif n == '用例G':
            ex += len(find(x, '用例'))
            exs += [sk_example(y.get('content') or '', []) for y in find(x, '用例')]
        elif n == '参照G' and not got and ref is None:
            ref = link_of(x)
        elif n == '副義':
            subs.append(x)
    out = []
    if text.t:
        t = ''.join(x for x in text.t if isinstance(x, str))
        abbr = t.startswith('←')
        out.append(sense(pos=pos, lab=lab, dom=dom, forms=forms, toks=note.t + text.t, abbr=abbr,
                         ref=link_of(find(o, '語釈')[0]) if abbr else None, ex=ex, exs=exs, links=links_of(find(o, '語釈')[0])))
    elif ref and not subs:
        out.append(sense(pos=pos, lab=lab, dom=dom, forms=forms, ref=ref, ex=ex, exs=exs))
    for x in subs:
        out += sk_sense(x, pos, lab, dom, forms, note.t)
    return out


# 新明解 -------------------------------------------------------------------

SM_SKIP = {'言換M', 'アクセント', 'アクセント組M', '品詞G', '用例G', '造語成分項目参照', '四分', '二分',
           '大語義番号', '語義番号', '副義番号', '本文項目M', '反意語M', '歴史仮名', '用例細義番号'}


def sm_text(o, out):
    if isinstance(o, str):
        out.add(o)
        return
    if isinstance(o, list):
        for x in o:
            sm_text(x, out)
        return
    if not isinstance(o, dict) or o.get('tag') == 'rt':
        return
    if o.get('tag') == 'img':
        if len(o.get('title') or '') == 1:           # a rare character drawn as a picture
            out.add(o['title'])
        return
    n = name(o)
    if n in ('ref', 'ref-small'):
        bare_number(out)
        return
    if n in SM_SKIP:
        return
    if n == 'ルビG':
        out.ruby(plain(o, ('ルビ区切',)))
        return
    if n == '同意語M':
        out.add('=')
        return
    for x in kids(o):
        sm_text(x, out)


def sm_forms(o, stop=()):
    out = []
    for f in find(o, '標準表記', stop):
        s = plain(f)
        full = re.sub(r'[（）]', '', s)
        for v in (full, re.sub(r'（[^）]*）', '', s)):
            v = norm(v.strip())
            if v and v not in [x[0] for x in out]:
                out.append((v, False))
    return out


def sm_pos(o, stop=()):
    out = []
    for g in find(o, '品詞G', stop):
        out.append(''.join(plain(p) for p in find(g, '品詞M')))
    t = plain(o)
    if '━な' in t or '━に' in t and not out:
        out.append('形動')
    if '━する' in t:
        out.append('サ変')
    return [p for p in out if p]


def parse_sm():
    groups = collections.OrderedDict()
    for r in rows_of('sm'):
        if r[2] in ('子', '句'):
            continue
        g = groups.setdefault(r[6], {'keys': [], 'c': r[5], 'tag': r[2]})
        g['keys'].append((norm(r[0]), norm(r[1] or r[0]), r[4]))
    for q, g in groups.items():
        blocks = g['c'][0]['content']
        blocks = blocks if isinstance(blocks, list) else [blocks]
        head = next((b for b in blocks if name(b) in ('見出部', '子見出部', '句見出部')), None)
        body = next((b for b in blocks if name(b) in ('解説部', '子解説部', '句解説部')), None)
        if head is None or body is None:
            continue
        kind = {'見出部': 'word', '子見出部': 'child', '句見出部': 'idiom'}[name(head)]
        if g['tag'] == '造':
            kind = 'bound'
        t = plain(head)
        mark = '**' if t.startswith('＊＊') else '*' if t.startswith('＊') else ''
        forms, senses = sm_forms(head), []
        pos0, lab0 = sm_pos(head), sm_labels(body)
        for x in kids(body):
            if name(x) == '見出要素':
                pos0 = sm_pos(x) or pos0
                forms += [f for f in sm_forms(x) if f[0] not in [y[0] for y in forms]]
        for big in [x for x in kids(body) if name(x) == '大語義']:
            pos1, forms1, lab1, pre = pos0, [], lab0 + sm_labels(big), []
            for x in kids(big):
                n = name(x)
                if n == '見出要素':
                    pos1 = sm_pos(x) or pos1
                    forms1 = sm_forms(x) or forms1
                elif n == '語義':
                    senses += sm_sense(x, pos1, lab1, forms1)
            forms += [f for f in forms1 if f[0] not in [y[0] for y in forms]]
        t = plain(g['c'][0], ('用例G', '語釈'))
        orig = latin(*re.findall(r'〔([^〕]{0,40}[A-Za-z]{2}[^〕]{0,40})〕', t)[:2]) if '\u30a1' <= (g['keys'][0][1] or 'あ')[0] <= '\u30fa' else []
        yield {'d': 'sm', 'id': q, 'keys': g['keys'], 'kind': kind, 'mark': mark, 'forms': forms, 'pos': pos0, 'senses': senses,
               'orig': orig, 'txt': running(body, RUBY)}


def sm_labels(o):
    """〔雅〕 and 〔古〕 before the definition."""
    out = []
    for x in kids(o):
        if name(x) == '補足':
            if find(x, '雅語M'):
                out.append('雅')
            if find(x, '古語M'):
                out.append('古')
            t = plain(x)
            if '方言' in t and len(t) < 14:
                out.append('方')
    return out


def sm_note(o):
    """〔人体に有害な物が〕 before a definition limits it: keep as （…）."""
    t = Text()
    sm_text(o, t)
    s = ''.join(x for x in t.t if isinstance(x, str))
    if find(o, '雅語M') or find(o, '古語M') or not re.search(r'(?:で|に|が|を|の|は|と|て|から|ば|て言う|場合|時|使って|伴って|など|として|、)〕$', s.rstrip('」')) \
            or re.search(r'の意|もと[「、]|の変化|の短縮|の略|の字|当て字|から出た|の形で|語源', s):
        return []
    if t.t and isinstance(t.t[0], str):
        t.t[0] = re.sub(r'^〔', '（', t.t[0])
    if t.t and isinstance(t.t[-1], str):
        t.t[-1] = re.sub(r'〕$', '）', t.t[-1])
    return t.t


def sm_sense(o, pos, lab, forms, pre=()):
    note, text, ref, ex, subs, got = list(pre), Text(), None, 0, [], False
    lab, forms = lab + sm_labels(o), list(forms)
    for x in kids(o):
        n = name(x)
        if n == '見出要素':
            pos = sm_pos(x) or pos
            forms = sm_forms(x) or forms
        elif n == '補足' and not got:
            note += sm_note(x)
        elif n == '語釈':
            if not got:
                sm_text(x, text)
            got = True
        elif n == '用例G':
            ex += len(find(x, '用例'))
        elif n in ('refitem', '本文項目参照', '造語成分項目参照') and not got and ref is None:
            ref = link_of([x])
        elif n == '副義':
            subs.append(x)
    out = []
    if text.t:
        out.append(sense(pos=pos, lab=lab, forms=forms, toks=note + text.t, ex=ex))
    elif ref and not subs:
        out.append(sense(pos=pos, lab=lab, forms=forms, ref=ref, ex=ex))
    for x in subs:
        out += sm_sense(x, pos, lab, forms, note)
    return out


# 大辞林 -------------------------------------------------------------------

DJ_SKIP = {'語義Gnum', '選択表記G', '対義語G', '季語G', '生没年', '専門', 'カットG', '用例', '副義num', '中語義num', 'class',
           '返り点', '期間', 'アクセントG', '品詞G', '典拠', '用例注釈'}


def dj_text(o, out):
    if isinstance(o, str):
        out.add(o)
        return
    if isinstance(o, list):
        for x in o:
            dj_text(x, out)
        return
    if not isinstance(o, dict) or o.get('tag') in ('rt', 'img'):
        return
    n = name(o)
    if n == 'ref' and re.fullmatch(r'[\s①-⑳㉑-㉟㋐-㋾❶-❿・]*', plain(o)):
        bare_number(out)
        return
    if n in DJ_SKIP or n == '参照G' and re.match(r'^\s*[→⇒]', plain(o)):
        return
    if n == 'ルビG':
        out.ruby(plain(o))
        return
    for x in kids(o):
        dj_text(x, out)


def dj_forms(o):
    out = []
    for f in find(o, '標準表記'):
        s = plain(f).replace('〈', '').replace('〉', '').replace('—', '')
        for v in (re.sub(r'[（）]', '', s), re.sub(r'（[^）]*）', '', s)):
            v = norm(v.strip())
            if v and v not in [x[0] for x in out]:
                out.append((v, False))
    return out


CLASSICAL = re.compile(r'万葉集|古事記|日本書紀|源氏|枕草子|平家|徒然草|古今|伊勢物語|竹取|今昔|宇津保|落窪|更級|大和物語|土左|蜻蛉|'
                       r'栄花|大鏡|方丈|太平記|宇治拾遺|浄瑠璃|浮世草子|狂言|謡曲|滑稽本|人情本|洒落本|歌舞伎|咄本|黄表紙|仮名草子|'
                       r'日葡|和英語林|名義抄|和名抄|霊異記|続紀|祝詞|催馬楽|新撰|拾遺|後撰|千載|新古今|山家|風土記|三代|令義解|'
                       r'保元|平治|義経|曽我|御伽|史記抄|四河|正法眼蔵|愚管|十訓|沙石|著聞|折たく柴|玉勝間|雨月|椿説|八犬伝|膝栗毛|'
                       r'浮世風呂|浮世床|梅児誉美|好色|日本永代|世間胸算用|奥の細道|去来抄|猿蓑|俳諧|誹風|柳多留|狭衣|浜松|夜の寝覚|とはずがたり')


def parse_dj():
    groups = collections.OrderedDict()
    for r in rows_of('dj'):
        if r[2] in ('子', '句'):
            continue
        g = groups.setdefault(r[6], {'keys': [], 'c': r[5]})
        g['keys'].append((norm(r[0]), norm(r[1] or r[0]), r[4]))
    for q, g in groups.items():
        blocks = g['c'][0]['content']
        blocks = blocks if isinstance(blocks, list) else [blocks]
        head = next((b for b in blocks if name(b) == '見出部'), None)
        body = next((b for b in blocks if name(b) == '解説部'), None)
        if head is None or body is None:
            continue
        kind = 'kanji' if find(head, '漢字見出G') else 'idiom' if find(head, '句表記') else \
            'person' if find(head, '人名') else 'place' if find(head, '地名') else 'word'
        forms, senses = dj_forms(head), []
        for big in [x for x in kids(body) if name(x) == '大語義']:
            pos = []
            for x in kids(big):
                if name(x) == '品詞G':
                    p = [plain(y) for y in find(x, '品詞')]
                    pos += p + (['サ変'] if any('スル' in plain(y) for y in find(x, '用法')) else [])
            for mid in find(big, '中語義'):
                sel1 = [norm(plain(y)) for x in kids(mid) if name(x) == '選択表記G' for y in find(x, '選択表記')]
                for x in kids(mid):
                    if name(x) == '語義G':
                        senses += dj_sense(x, pos, sel1)
        yield {'d': 'dj', 'id': q, 'keys': g['keys'], 'kind': kind, 'mark': '', 'forms': forms,
               'pos': senses[0]['pos'] if senses else [], 'senses': senses,
               'orig': latin(*[plain(x) for n in ('原語表記', '原綴G') for x in find(head, n)]), 'txt': running(body, RUBY)}


def dj_sense(o, pos, forms, pre=()):
    text, ref, dom, subs, ex, old, got = Text(), None, [], [], 0, 0, False
    text.t = []
    for x in kids(o):
        n = name(x)
        if n == '選択表記G':
            forms = [norm(plain(y)) for y in find(x, '選択表記')] or forms
        elif n == '専門':
            dom.append(plain(x).strip('〘〙'))
        elif n == '語釈':
            dom += [plain(y).strip('〘〙') for y in find(x, '専門')]
            dj_text(x, text)
            got = True
            if ref is None:
                m = re.match(r'^(?:〘[^〙]*〙)?\s*(?:→|⇒|に同じ|「[^」]{1,24}」(?:に同じ|の略)。?$)', plain(x).strip())
                if m:
                    ref = link_of(x)
        elif n == '用例':
            ex += 1
            src = ''.join(plain(y) for y in find(x, '出典'))
            old += bool(src and CLASSICAL.search(src)) or bool(re.search(r'／[^」]*（', src))
        elif n == '参照G' and not got and ref is None:
            ref = link_of(x)
        elif n == '補説G' and '古く' in plain(x)[:4]:
            pass
        elif n == '副義':
            subs.append(x)
    out = []
    s = ''.join(x for x in text.t if isinstance(x, str)).strip(' 。\n')
    if s or not ref:
        if text.t and s:
            out.append(sense(pos=pos, dom=dom, forms=[(f, False) for f in forms], toks=list(pre) + text.t, ref=None,
                             old=bool(ex and old == ex), ex=ex, links=[y for x in find(o, '語釈')[:1] for y in links_of(x)]))
    elif ref:
        out.append(sense(pos=pos, dom=dom, forms=[(f, False) for f in forms], ref=ref, old=bool(ex and old == ex), ex=ex))
    for x in subs:
        out += dj_sense(x, pos, forms)
    return out


# 明鏡 (plain lines) --------------------------------------------------------

MK_SUB = '㋐㋑㋒㋓㋔㋕㋖㋗㋘㋙'


def mk_flat(o, out):
    if isinstance(o, str):
        out.add(o)
    elif isinstance(o, list):
        for x in o:
            mk_flat(x, out)
    elif isinstance(o, dict):
        t = o.get('tag')
        if t == 'img':
            title = o.get('title') or os.path.basename(o.get('path', '')).split('.')[0]
            m = re.fullmatch(r'B15([0-9A-F])', title)
            out.add('\x02' if m else '\x01%s\x01' % title)
        elif t == 'rt':
            return
        elif (o.get('data') or {}).get('meikyo') == 'furigana':
            out.ruby(plain(o))
        elif t == 'a':
            q = o.get('href', '')[7:].replace('&wildcards=off', '')
            out.add('\x03%s\x04' % q)
            mk_flat(o.get('content'), out)
            out.add('\x05')
        else:
            mk_flat(o.get('content'), out)


def mk_lines(toks):
    """Split the token list at line breaks."""
    line, out = [], []
    for x in toks:
        if isinstance(x, str):
            parts = x.split('\n')
            for i, p in enumerate(parts):
                if i:
                    out.append(line)
                    line = []
                if p:
                    line.append(p)
        else:
            line.append(x)
    out.append(line)
    return [x for x in out if x]


def parse_mk():
    groups = collections.OrderedDict()
    for r in rows_of('mk'):
        g = groups.setdefault(r[6], {'keys': [], 'c': r[5]})
        g['keys'].append((norm(r[0]), norm(r[1] or r[0]), r[4]))
    for q, g in groups.items():
        t = Text()
        mk_flat([x.get('content') if isinstance(x, dict) else x for x in g['c']], t)
        lines = mk_lines(t.t)
        if not lines:
            continue
        s0 = ''.join(x for x in lines[0] if isinstance(x, str))
        s0 = re.sub(r'\x03[^\x04]*\x04|[\x01\x02\x05]', '', s0)
        m = re.search(r'【(.*?)】', s0)
        forms = []
        if m:
            kana_ok = m.group(1).startswith('（') and m.group(1).endswith('）')
            for part in re.split(r'[・]', re.sub(r'[〈〉]', '', m.group(1))):
                part = part.strip('（）')
                for v in (re.sub(r'[（）]', '', part), re.sub(r'（[^）]*）', '', part)):
                    v = norm(v.strip())
                    if v and v not in [x[0] for x in forms]:
                        forms.append((v, kana_ok))
        orig = latin(*re.findall(r'\[([^\]]*)\]', s0))
        senses, pos, cur, note = [], [], None, []
        for ln in lines[1:]:
            head = ln[0] if isinstance(ln[0], str) else ''
            if re.match(r'^(?:「|『|⇔|◆|◇|→|⛋|\x01|⑴|⑵|⑶|⑷|⑸|⑹|＊|・|〔)', head) and not re.match(r'^「[^」]{1,30}」(?:の|に|と|を|は|が)', head):
                if head.startswith('「') and cur is not None:
                    cur['ex'] += 1
                if head.startswith(('⛋',)):
                    break
                cur = None if head.startswith(('◆', '\x01')) else cur
                continue
            ln = list(ln)
            num = False
            while ln and isinstance(ln[0], str):
                h = ln[0]
                m = re.match(r'^\s*(?:([❶-❿⓫-⓴])|(\x02|[㋐-㋙])|〘([^〙]*)〙|（(造|接頭|接尾|[^）]{1,8}サ変|[^）]{1,4}[一二三四五]|形動|副|名|形|感|代|連体|接)）|(《[^》]*》)|(〔[^〕]*〕))\s*', h)
                if not m:
                    break
                if m.group(1):
                    num, note = True, []
                elif m.group(2):
                    num = True
                elif m.group(3) is not None or m.group(4):
                    p = [x for x in re.split(r'[・、]', m.group(3) or m.group(4)) if x]
                    if num:
                        pos_here = p
                    pos = p
                elif m.group(5):
                    note = ['（' + m.group(5)[1:-1] + '）'] if len(m.group(5)) < 40 else []
                ln[0] = h[m.end():]
                if not ln[0]:
                    ln.pop(0)
            if not ln:
                continue
            txt = ''.join(x for x in ln if isinstance(x, str))
            if cur is not None and not num and cur['toks']:
                continue                             # further remarks under the same sense
            ref = None
            m = re.match(r'^\s*(?:→|⇒)?\s*\x03([^\x04]*)\x04([^\x05]*)\x05。?\s*$', txt)
            if m:
                ref = (m.group(1), re.sub(r'[（(].*', '', m.group(2)), [CIRCLED[c] for c in m.group(2) if c in CIRCLED])
            clean = []
            for x in ln:
                if isinstance(x, str):
                    x = re.sub(r'\x03[^\x04]*\x04|[\x02\x05]|\x01[^\x01]*\x01', '', x)
                    if not x:
                        continue
                clean.append(x)
            cur = sense(pos=list(pos), toks=[] if ref else note + clean, ref=ref)
            senses.append(cur)
        txt = '\n'.join(''.join(x for x in ln if isinstance(x, str)) for ln in lines[1:])
        txt = re.sub(r'\x03[^\x04]*\x04|[\x02\x05]|\x01[^\x01]*\x01|〘[^〙]*〙', '', txt).replace('━', ' ')
        yield {'d': 'mk', 'id': q, 'keys': g['keys'], 'kind': 'word', 'mark': '', 'forms': forms,
               'pos': senses[0]['pos'] if senses else [], 'senses': senses, 'orig': orig, 'txt': txt}


# 例解学習国語 --------------------------------------------------------------

def rg_has(o, *want):
    d = o.get('data') or {} if isinstance(o, dict) else {}
    return any(w in d for w in want)


def rg_find(o, *want):
    out = []
    for x in kids(o):
        if isinstance(x, (dict, list)):
            if rg_has(x, *want):
                out.append(x)
            else:
                out += rg_find(x, *want)
    return out


def rg_text(o, out):
    if isinstance(o, str):
        out.add(o)
        return True
    if isinstance(o, list):
        for x in o:
            if not rg_text(x, out):
                return False
        return True
    if not isinstance(o, dict) or o.get('tag') in ('img', 'table'):
        return True
    d = o.get('data') or {}
    if 'ruby' in d:
        base = plain(rg_find(o, 'rb'))
        rt = [x for x in kids(o) if isinstance(x, dict) and x.get('tag') == 'rt']
        out.pair(base, plain(kids(rt[0])) if rt else '')
        return True
    if 'num' in d or 'acc' in d or not out.t and ('POS' in d or 'ws' in d and re.fullmatch('[一二三四五六]', plain(o).strip())):
        return True                                         # 一 副 ガリガリ: heading of a section
    if 'ex' in d or 'bc' in d or 'bs' in d or 'POS' in d:   # 例, 対, 類: the definition ends here
        return False
    if 'xref' in d and 'ref' not in d and re.match(r'^[⇨➡]', plain(o)):
        return False
    for x in kids(o):
        if not rg_text(x, out):
            return False
    return True


RG_NOT = {'熟語', '成句', '参考', '活用', '関連', '敬語', '別読み', '挿絵', 'コラム', '使い分け', '漢字', '筆順', '注意', '語源', '表現',
          '囲み', '類語', '対語', '図', '表'}


def parse_rg():
    groups = collections.OrderedDict()
    for r in rows_of('rg'):
        k = json.dumps(r[5], ensure_ascii=False)
        groups.setdefault(k, r[5])
    q = 0
    for root in groups.values():
        q += 1
        head = rg_find(root, 'head2')
        body = rg_find(root, 'main')
        if not head or not body:
            continue
        head = head[0]
        rank = plain(rg_find(head, 'rank-num', 'rank_num'))
        kind = 'word'
        if rg_find(head, '固有名詞'):
            kind = 'name'
        elif rg_find(head, '配当学年', '部首', '総画数') and not rank:
            kind = 'kanji'
        forms = []
        for key, kana_ok in (('標準表記', False), ('参考表記', True)):
            for f in rg_find(head, key):
                for s in re.split(r'[・／]', plain(f).strip('【】［］〈〉')):
                    s = norm(re.sub(r'[（）()]', '', s).strip())
                    if s and s not in [x[0] for x in forms]:
                        forms.append((s, kana_ok))
        # The search keys of this archive are partly wrong (型 is filed under 熟成句タイプ),
        # so the keys are taken from the printed headword.
        read = ''
        for x in rg_find(head, 'headword'):
            if not any(rg_has(x, w) for w in ('標準表記', '参考表記', '原綴', '固有名詞', 'アクセント', '使い分け')):
                read = re.sub(r'^[１-６]', '', plain(x)).replace('・', '').replace('-', '').strip()
                break
        for f in rg_find(head, '固有名詞'):
            s = norm(plain(f).strip('〈〉').strip())
            if s:
                forms.append((s, False))
        if not read:
            continue
        keys = [(f, read, 0) for f, _ in forms]
        if not forms or all(k for _, k in forms) or not has_kanji(''.join(f for f, _ in forms)) or '\u30a1' <= read[0] <= '\u30fa':
            keys.append((read, read, 0))
        pos = [plain(x).strip() for x in rg_find(head, 'POS')]
        senses, every = [], list(pos)
        for main in body:
            for m in rg_find(main, 'meaning'):
                d = m.get('data') or {}
                if '参照' in d:
                    ref = link_of(m)
                    if ref:
                        senses.append(sense(pos=pos, ref=ref))
                    continue
                if any(k in RG_NOT for k in d) or 'image' in d:
                    continue
                pos = [plain(x).strip() for x in rg_find(m, 'POS')][:1] or pos      # 一《名》 ... 二《副》
                every += [x for x in pos if x not in every]
                t = Text()
                rg_text(kids(m), t)
                if t.t:
                    senses.append(sense(pos=pos, toks=t.t, ex=len(rg_find(m, 'ex'))))
        pos = every
        yield {'d': 'rg', 'id': q, 'keys': keys, 'kind': kind, 'mark': unicodedata.normalize('NFKC', rank), 'forms': forms,
               'pos': pos, 'senses': senses, 'orig': latin(*[plain(x) for x in rg_find(head, '原綴')]),
               'txt': '\n'.join(running(m, RUBY) for m in body)}


PARSERS = {'sk': parse_sk, 'sm': parse_sm, 'mk': parse_mk, 'dj': parse_dj, 'rg': parse_rg}


def load_dicts(cache=None, which=('sk', 'sm', 'mk', 'dj', 'rg')):
    """{dictionary: [entries]}, parsed once and kept in the cache folder."""
    out = {}
    for d in which:
        path = cache and os.path.join(cache, 'dict_%s_v%d.pickle' % (d, PARSER_VERSION))
        if path and os.path.exists(path):
            with open(path, 'rb') as f:
                out[d] = pickle.load(f)
            continue
        out[d] = list(PARSERS[d]())
        if path:
            with open(path, 'wb') as f:
                pickle.dump(out[d], f, protocol=5)
    return out


# --------------------------------------------------------------------------
# from tokens to a clean definition with furigana

def sibling(name):
    """Load another script of this folder as a module (python -I hides the folder)."""
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, 'tools', name + '.py'))
        sys.modules[name] = importlib.util.module_from_spec(spec)
        keep, sys.dont_write_bytecode = sys.dont_write_bytecode, True
        try:
            spec.loader.exec_module(sys.modules[name])
        finally:
            sys.dont_write_bytecode = keep
    return sys.modules[name]


class Rich:
    """Text with readings over parts of it. Edits keep the readings in place."""

    def __init__(self, text='', spans=()):
        self.t, self.s = text, [list(x) for x in spans]          # spans: [start, end, reading]
        self.sense = 0                                           # which meaning of the entry it explains

    def __add__(self, other):
        n = len(self.t)
        return Rich(self.t + other.t, self.s + [[a + n, b + n, r] for a, b, r in other.s])

    def cut(self, a, b, new=''):
        d = len(new) - (b - a)
        self.t = self.t[:a] + new + self.t[b:]
        self.s = [[x, y, r] if y <= a else [x + d, y + d, r] for x, y, r in self.s if y <= a or x >= b]

    def sub(self, pattern, new='', flags=0):
        """Like re.sub; `new` may use groups. Readings inside unchanged groups are lost
        only when the match itself covers them, so patterns match marks, not words."""
        for m in reversed(list(re.finditer(pattern, self.t, flags))):
            if m.end() > m.start():
                self.cut(m.start(), m.end(), m.expand(new))
        return self

    def furi(self):
        out, i = [], 0
        for a, b, r in sorted(self.s):
            if a < i or b <= a:
                continue
            if a > i:
                out.append([self.t[i:a], ''])
            out.append([self.t[a:b], r])
            i = b
        if i < len(self.t):
            out.append([self.t[i:], ''])
        return out


class Renderer:
    def __init__(self, dicts, kanjidic, align):
        self.dicts, self.kd, self.align = dicts, kanjidic, align
        self.index = {}
        for d, es in dicts.items():
            at = collections.defaultdict(list)
            for i, e in enumerate(es):
                for a in dict.fromkeys(k[0] for k in e['keys']):
                    at[a].append(i)
                for b in dict.fromkeys(k[1] for k in e['keys']):
                    if b not in at or i not in at[b]:
                        at[b].append(i)
            self.index[d] = at
        self.stats = collections.Counter()
        self.memo = {}

    # -- readings --------------------------------------------------------
    def base(self, text, reading):
        """How many of the kanji before (reading) belong to it: 大型昆虫(こんちゅう) -> 2."""
        n = 0
        while n < len(text) and (is_kanji(text[-1 - n]) or text[-1 - n] in 'ヶヵ'):
            n += 1
        if n == 0:
            return 0
        key = (text[-n:], reading)
        if key not in self.memo:
            best = (1e9, n)
            for k in range(1, n + 1):
                a = self.align(text[len(text) - k:], reading, self.kd)
                if a:
                    # an irregular reading (梅雨 つゆ) covers the whole run, unless a part fits
                    best = min(best, (a[1] + (0 if a[1] < 5 else 3 - 0.1 * k), k))
            self.memo[key] = best[1]
        return self.memo[key]

    def rich(self, toks, w):
        out = Rich()
        for x in toks:
            if isinstance(x, str):
                out.t += x
            elif x[0] == 'pair':
                a = len(out.t)
                out.t += x[1]
                if x[2]:
                    out.s.append([a, len(out.t), hira(x[2])])
            else:
                r = hira(re.sub(r'[\s|・-]', '', x[1]))
                if not r or not all(is_kana(c) for c in r):
                    continue
                n = self.base(out.t, r)
                if n and not any(b > len(out.t) - n for _, b, _ in out.s):
                    out.s.append([len(out.t) - n, len(out.t), r])
        return out

    # -- cleaning --------------------------------------------------------
    def clean(self, x, d, w):
        """Marks of the dictionary out, plain sentences left."""
        x.sub(r'[ \t\r\n\u3000\xa0]+', ' ')
        x.sub('\x06', w)
        x.sub(r'(?<=[\u30a1-\u30faー])[‐‑-](?=[\u30a1-\u30fa])')                 # カレー‐ライス
        if '━' in x.t or '—' in x.t and d == 'dj':
            x.sub(r'（[^（）]*[━—][・･][^（）]*）|[「『][━—][・･][^」』]*[」』]の形で、?')      # (「━・きた」の形で): inflected
            x.sub(r'[━]', w)
        x.sub(r'^\s*[①-⑳㉑-㉟㊀-㊉❶-❿⓫-⓴ⓐ-ⓩⒶ-Ⓩ㋐-㋾]+')
        x.sub(r'[①-⑳㉑-㉟㊀-㊉❶-❿⓫-⓴ⓐ-ⓩⒶ-Ⓩ㋐-㋾]')
        x.sub(r'〘[^〙]*〙|《[^》]*》|〈(?=[^〉]*$)|\[[^\]]*\]')
        x.sub(r'（\s*(?:⇨|☞|→|↔|⇔|＝|=)?\s*[^（）]{0,30}(?:参照|を見よ)\s*）|（\s*[⇨☞→↔⇔][^（）]*）')
        x.sub(r'\s*[⇨☞→⇒↔⇔➡].*$', '', re.S)
        x.sub(r'〔\s*(?:=|＝)?', '（').sub(r'〕', '）')
        x.sub(r'（\s*(?:=|＝)', '（').sub(r'[△▽▼×︿︽◆◇◎○●■□☆★†※]', '')
        x.sub(r'例(?:、|えば、?)(?=「)[^。]*。?$')                         # 例、「行かせる」の「せる」。
        x.sub(r'（例、[^（）]*(?:（[^（）]*）[^（）]*)*）')
        x.sub(r'(?<=。)例、[^。]*。?$')                                   # 例、製鉄業・機械製造工業。
        if d == 'sk':
            x.sub(r'〈([^〈〉／]{1,8})／([^〈〉／]{1,8})〉(?=。|$)', r'\1・\2')      # すぐれている〈こと／人〉。
            x.sub(r'〈([^〈〉／]{1,8})／([^〈〉／]{1,8})／([^〈〉／]{1,8})〉(?=。|$)', r'\1・\2・\3')
        if d == 'dj':
            x.sub(r'・(こと|さま|もの|人|所|時|状態|行為|言葉|語|場所|気持ち)（(こと|さま|もの|人|所|時|状態|行為|言葉|語|場所|気持ち|その[^（）]{1,6})）(?=。|$)', r'\1。また、その\2')
            x.sub(r'また、そのその', 'また、その')
            x.sub(r'(?<=[\u3041-\u3096\u4e00-\u9fff])・(?=[^・、。（）]{1,14}（[^（）]{1,16}）)', '')
        x.sub(r'(?<=[^\x00-\x7f]) +(?=[^\x00-\x7f])').sub(r' {2,}', ' ')
        x.sub(r'（\s*）|「\s*」|『\s*』')
        x.sub('，', '、').sub('［', '（').sub('］', '）').sub('[\xad⦅⦆]').sub('･', '・')
        x.sub(r'^[\s、。・，,;；:：]+').sub(r'[\s、・，,;；:：]+$')
        x.sub(r'。{2,}', '。').sub(r'、(?=。)', '')
        t = ''.join(norm(c) for c in x.t)                            # ＪＲ -> JR
        x.t = t
        if x.t and x.t[-1] not in '。！？」』）':
            x.t += '。'
        elif x.t and x.t[-1] in '」』）' and not x.t.endswith('。）'):
            x.t += '。'
        return x

    def shorten(self, x, limit):
        """Whole sentences up to the limit; at least one."""
        if len(x.t) <= limit:
            return x
        end = 0
        for m in re.finditer(r'[^。]*。[」』）]?', x.t):
            if end and m.end() > limit:
                break
            end = m.end()
        if end and end < len(x.t):
            x.cut(end, len(x.t))
        return x

    def good(self, t, w, r):
        core = re.sub(r'[。、・\s「」『』（）]', '', t)
        if len(core) < 1 or not re.search(r'[\u3041-\u3096\u30a1-\u30fa\u3400-\u9fff]', core):
            return False
        if core == w or hira(core) == hira(r) or re.fullmatch(r'（[^（）]*）。?', t):
            return False
        for a, b in ('「」', '『』', '（）'):
            if t.count(a) != t.count(b):
                return False
        return not re.search(r'[⇨☞→⇒↔⇔➡←━⤵〘〙《》〔〕【】｟｠①-⑳㊀-㊉ⓐ-ⓩ_\x01-\x08]|https?:', t)

    # -- references ------------------------------------------------------
    def target(self, d, ref, reads):
        """The entry a link points to: right spelling, and the reading shown in the link."""
        q, shown, nums = ref
        shown = self.tidy(shown)
        es = self.dicts[d]
        cand = self.index[d].get(norm(q), []) or self.index[d].get(norm(shown), [])
        cand = [i for i in cand if es[i]['senses'] and es[i]['kind'] not in ('kanji', 'bound')]
        if not cand:
            return None

        def fit(i):
            ks = es[i]['keys']
            return (any(hira(b) == hira(shown) or a == shown for a, b, _ in ks), any(a == q for a, _, _ in ks),
                    any(hira(b) in reads for _, b, _ in ks), -i)
        return max(cand, key=fit)

    @staticmethod
    def tidy(name_):
        """The name of an entry without the marks that dictionaries add to it."""
        name_ = re.sub(r'\([^)]*\)|（.*|｟.*', '', name_)
        name_ = re.sub(r'(?<=[\u30a1-\u30faー])[‐‑-](?=[\u30a1-\u30fa])', '', name_)
        return re.sub(r'[①-⑳㉑-㉟㊀-㊉❶-❿⓫-⓴ⓐ-ⓩⒶ-Ⓩ㋐-㋾・･\s]+$', '', name_).strip()

    def certain(self, d, q):
        """A word taken from running text: is only one entry meant? にくい is 憎い or 難い."""
        es, q = self.dicts[d], norm(q)
        cand = [i for i in self.index[d].get(q, []) if es[i]['senses'] and es[i]['kind'] not in ('kanji', 'bound')]
        if has_kanji(q):
            cand = [i for i in cand if any(a == q for a, _, _ in es[i]['keys'])]
        return len(cand) == 1

    def follow(self, d, ref, w, reads, depth):
        """[definition of the target] for the senses that the link names."""
        i = self.target(d, ref, reads)
        if i is None or depth > 2:
            return [], None
        e = self.dicts[d][i]
        ss = [e['senses'][n - 1] for n in ref[2] if n <= len(e['senses'])] or e['senses'][:1]
        out = []
        for s in ss[:3]:
            out += [x for x in self.sense(d, s, ref[0], e['keys'][0][1], reads, depth + 1) if x][:1]
        return out, e

    SAME = re.compile(r'^「?([^「」。、]{1,20}?)」?(?:に同じ|と同じ|に同義)。?$')
    SHORT = re.compile(r'^「?([^「」。、]{2,24}?)」?の(略|略称|略語|略記|省略|省略形|短縮形|異称|別称|別名|異名|旧称|俗称|俗語的表現|雅称|美称|尊称|敬称|丁寧語|尊敬語|謙譲語|'
                       r'幼児語|女房詞|古称|古い言い方|やや古風な言い方|古風な言い方|くだけた言い方|口頭語的表現|口頭語形|丁寧な言い方|改まった言い方|強調表現|強調形|転|変化|音便形|新しい言い方|'
                       r'美化語|新字体|文語形|口語形)。?$')

    def sense(self, d, s, w, r, reads, depth=0):
        """[Rich] for one sense; more than one only when a link names several senses."""
        if not s['toks'] and s['ref']:
            got, e = self.follow(d, s['ref'], w, reads, depth)
            if not got:
                self.stats['reference without target'] += 1
                return []
            self.stats['reference followed'] += 1
            name_ = self.tidy(s['ref'][1]) or s['ref'][0]
            if any(a == w for a, _, _ in e['keys']) or hira(name_) == hira(r):
                return got                                          # にほん -> にっぽん
            return [Rich('「%s」と同じ。' % norm(name_)) + x for x in got]
        x = self.clean(self.rich(s['toks'], w), d, w)
        if s['abbr']:
            x.sub(r'←\s*')
            m = re.match(r'^((?:（[^（）]*）)?)([^。（）]{1,24})。', x.t)
            if m:
                rest = x.t[m.end():]
                head = Rich('%s「%s」の略。%s' % (m.group(1), m.group(2), rest))
                got, e = self.follow(d, s['ref'] or (m.group(2), m.group(2), []), w, reads, depth) if s['ref'] or self.certain(d, m.group(2)) else ([], None)
                if got and not rest:
                    self.stats['abbreviation followed'] += 1
                    head = head + got[0]
                return [head]
        x.sub(r'←')
        m = self.SAME.match(x.t) or self.SHORT.match(x.t)
        if m and depth < 2:
            q = self.tidy(m.group(1))
            link = next((y for y in s['links'] if re.sub(r'\([^)]*\)|（.*', '', y[1]) == q or y[0] == q), None)
            got, e = self.follow(d, link or (q, q, []), w, reads, depth) if link or self.certain(d, q) else ([], None)
            if got and got[0].t != x.t and (q != w or m.re is self.SHORT):
                self.stats['same-as followed'] += 1
                if m.re is self.SAME:
                    if any(a == w for a, _, _ in e['keys']):
                        return got
                    x = Rich('「%s」と同じ。' % q)
                return [x + got[0]]
        if not self.good(x.t, w, r):
            self.stats['unusable definition'] += 1
            return []
        return [x]

    # -- one entry -------------------------------------------------------
    def entry(self, d, e, w, r, reads, limit, most=5, depth_ok=True):
        """Clean definitions of one dictionary entry, main sense first."""
        w0 = norm(w)
        rows, seen = [], set()
        for n, s in enumerate(e['senses']):
            low = 0
            fs = [f for f, _ in s['forms']]
            if fs and has_kanji(w0):
                ks = {c for f in fs for c in f if is_kanji(c)}
                if not ks & set(w0):
                    low += 2                                        # からい in the sense of 鹹い, not 辛い
            cls = [sibling('build_words').dict_class(p) for p in s['pos']]
            if cls and all(c in ('bound', 'func') for c in cls):
                low += 1.5
            if any(re.search('古|方|雅', x) for x in s['lab']) or s['old'] or cls and all(c == 'old' for c in cls):
                low += 1
            rows.append((low, n, s))
        rows.sort(key=lambda x: (x[0] if x[0] >= 1 else 0, x[1]))
        if rows and rows[0][0] >= 1:
            rows.sort(key=lambda x: x[1])                           # all alike: keep the dictionary's order
        out = []
        for low, n, s in rows:
            if low >= 1 and out and rows[0][0] < 1:
                break                                               # old, dialect or another word's senses: only when alone
            for x in self.sense(d, s, w, r, reads):
                x = self.shorten(x, limit)
                key = re.sub(r'[、。・\s]', '', x.t)
                if key and key not in seen and self.good(x.t, w, r):
                    seen.add(key)
                    x.sense = n
                    out.append(x)
            if len(out) >= most:
                break
        if len(out) == 1 and depth_ok and re.fullmatch(r'[^。、（）「」・]{1,9}。', out[0].t):
            q = out[0].t[:-1]
            here = [i for i in self.index[d].get(q, []) if any(a == w0 for a, _, _ in self.dicts[d][i]['keys'])]
            if here and self.dicts[d][here[0]] is not e:            # にほん: にっぽん。
                got = self.entry(d, self.dicts[d][here[0]], w, r, reads, limit, most, False)
                if got:
                    self.stats['other reading followed'] += 1
                    return got
            if self.certain(d, q):
                got, t = self.follow(d, (q, q, []), w, reads, 1)
                if got and t is not e and hira(got[0].t[:-1]) not in (hira(w0), hira(r)):
                    self.stats['synonym followed'] += 1
                    out = [out[0] + self.shorten(got[0], limit)]
        return out[:most]


# --------------------------------------------------------------------------
# which dictionary entry is this word?

STANDARD = ('sk', 'sm', 'mk', 'dj')


def loose(r):
    """A reading without the choices of spelling that loanwords and sounds leave open."""
    r = hira(r)
    for a, b in (('ゔぁ', 'ば'), ('ゔぃ', 'び'), ('ゔぇ', 'べ'), ('ゔぉ', 'ぼ'), ('ゔ', 'ぶ'), ('ぃ', 'い'), ('ぇ', 'え'), ('ぉ', 'お'), ('ぁ', 'あ')):
        r = r.replace(a, b)
    out = ''
    for c in r:
        v = next((x for x in 'aiueo' if out and out[-1] in ROW[x]), '')
        out += 'ー' if c == 'ー' or v and c == {'a': 'あ', 'i': 'い', 'u': 'う', 'e': 'い', 'o': 'う'}[v] or v == 'e' and c == 'え' else c
    return out.rstrip('ー')


ROW = {'a': 'あかがさざただなはばぱまやゃらわ', 'i': 'いきぎしじちぢにひびぴみり', 'u': 'うくぐすずつづぬふぶぷむゆゅる',
       'e': 'えけげせぜてでねへべぺめれ', 'o': 'おこごそぞとどのほぼぽもよょろを'}


def head_class(N, h, d):
    """Word classes of a dictionary entry (from build_words.head_info)."""
    return N.head_info(h, d)[0]


class Matcher:
    """Choose one entry of each dictionary for a word: same spelling, same reading,
    a part of speech that fits, and for loanwords the same original spelling."""

    def __init__(self, N, heads, jm):
        self.N, self.heads, self.jm = N, heads, jm
        self.at = {}
        for d, hs in heads.items():
            at = collections.defaultdict(list)
            for i, h in enumerate(hs):
                for a, b in h['keys']:
                    at[a, hira(b)].append(i)
            self.at[d] = at
        self.stats = collections.Counter()

    def score(self, d, i, e, w, r, rs, english):
        N, h = self.N, self.heads[d][i]
        exprs = {a for a, _ in h['keys']} | {f for f, _ in h['forms']}
        reads = {hira(b) for _, b in h['keys']}
        s = 0.0
        if hira(r) in reads:
            s += 4
        elif reads & {hira(x) for x in rs}:
            s += 1
        elif {loose(x) for x in reads} & {loose(x) for x in [r] + rs}:
            s += 2                                                  # シェイク: シェーク, ヴィーナス: ビーナス
        else:
            return None
        if w in exprs:
            s += 3
        elif has_kanji(w) and any(has_kanji(x) for x in exprs):
            same = {c for x in exprs for c in x if is_kanji(c)} & set(w)
            s += 1 if same else -1
        cl = head_class(N, h, d)
        first = {x for p in e['s'][0]['pos'] for x in N.jm_classes({'s': [{'pos': [p]}]})}
        s += 2 if first & cl else 0.5 if N.jm_classes(e) & cl else 0
        if not cl - {'bound', 'func', 'old'} and not first & cl:
            s -= 3
        s += {'word': 0.3, 'child': 0.2, 'idiom': 0.1, 'name': 0, 'bound': -2, 'kanji': -4, 'person': -3, 'place': -1}.get(h['kind'], 0)
        s += 0.4 if h['mark'] else 0
        s -= 1.5 if h['sen'] and all(x[3] or any(re.search('古|方', y) for y in x[1]) for x in h['sen']) else 0
        if w and '\u30a1' <= r[0] <= '\u30fa':
            s += 2 * N.spelling_fit(h['orig'], english)
        return s - 1e-7 * i                    # ties: the first entry of the dictionary

    def find(self, ev, e, w, r, rs):
        """{dictionary: entry index}"""
        w, out = norm(w), {}
        english = self.N.meaning_words(e)
        by = collections.defaultdict(list)
        for d, i, _, _ in ev.hits:
            by[d].append(i)
        for d in self.heads:
            cand = by.get(d) or []
            if not cand and not ev.hits:
                # JMdict's entry was tied to nothing: look the word up directly
                cand = [i for x in dict.fromkeys([r] + rs) for i in self.at[d].get((w, hira(x)), [])]
                if cand:
                    self.stats['direct lookup'] += 1
            best = None
            for i in dict.fromkeys(cand):
                if not self.heads[d][i]['sen']:
                    continue
                s = self.score(d, i, e, w, r, rs, english)
                if s is not None and (best is None or s > best[0]):
                    best = (s, i)
            if best and best[0] >= 3:
                out[d] = best[1]
            elif best:
                self.stats['no good entry'] += 1
        return out


def build(words, cache=None, log=None):
    """[(word id, source, kind, text, furi, ord)] for every word."""
    N = sibling('build_words')
    dicts = load_dicts(cache)
    heads, _ = N.load_heads(cache)
    if cache:
        d = N.load_open(cache)
        jm, kd = d['jm'], d['kd']
        del d
    else:
        jm, kd = N.load_jmdict()[0], N.load_kanjidic()
    ev = N.evidence(jm, heads)
    at = {e['seq']: i for i, e in enumerate(jm)}
    with open(os.path.join(ROOT, 'data', 'build', 'sankoku.json'), encoding='utf-8') as f:
        added = json.load(f)                                    # the words of tools/add_sankoku.py
    entry_of = {k: {e['id']: i for i, e in enumerate(v)} for k, v in dicts.items()}
    more = os.path.join(ROOT, 'data', 'build', 'more.json')     # the words of tools/add_more.py: {dictionary: entry}
    more = json.load(open(more, encoding='utf-8')) if os.path.exists(more) else {}
    R, M = Renderer(dicts, kd, N.align), Matcher(N, heads, jm)
    rows, examples, log = [], [], log if log is not None else {}
    have = {}
    for x in words:
        ei = at.get(x['id'].split('|')[0])                      # None: only 三省堂 has the word
        w, r = x['w'], x['r']
        reads = {hira(y) for y in [r] + x['rs']}
        hit = M.find(ev[ei], jm[ei], w, r, x['rs']) if ei is not None else {}
        if x['id'] in added:
            hit['sk'] = entry_of['sk'][added[x['id']][0]]
        for k, i in more.get(x['id'], {}).items():
            if k in entry_of:
                hit[k] = entry_of[k][i]
        have[x['id']] = set()
        for kind, ds, limit in (('easy', ('rg',), 200), ('standard', STANDARD, 160)):
            n = 0
            for d in ds:
                if d not in hit:
                    continue
                for t in R.entry(d, dicts[d][hit[d]], w, r, reads, limit):
                    if d == 'sk' and t.sense < len(dicts[d][hit[d]]['senses']):
                        examples += [{'id': x['id'], 'def': t.t, 'ex': y} for y in dicts[d][hit[d]]['senses'][t.sense]['exs']]
                    fu = [[x, r.strip()] for x, r in t.furi()]
                    rows.append((x['id'], SRC_NAME[d], kind, t.t, json.dumps(fu, ensure_ascii=False, separators=(',', ':')), n))
                    n += 1
                    have[x['id']].add(kind)
    log['render'], log['match'] = dict(R.stats), dict(M.stats)
    log['have'], log['examples'] = have, examples
    return rows


def write(path, rows):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix='.tmp')
    os.close(fd)
    os.unlink(tmp)
    db = sqlite3.connect(tmp)
    db.execute('create table defs(word_id text not null, src text not null, kind text not null, text text not null, furi text not null, ord integer not null)')
    db.executemany('insert into defs values (?,?,?,?,?,?)', rows)
    db.execute('create index defs_word on defs(word_id, kind, ord)')
    db.execute('create table meta(key text primary key, value text)')
    db.executemany('insert into meta values (?,?)', [
        ('notice', 'Personal build: text from dictionaries that the user owns. Do not distribute.'),
        ('sources', json.dumps({SRC_NAME[d]: os.path.splitext(ARCHIVES[d])[0] for d in ARCHIVES}, ensure_ascii=False)),
        ('made by', 'tools/build_local_defs.py')])
    db.commit()
    db.execute('vacuum')
    db.close()
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def main(argv):
    def opt(name, default):
        return argv[argv.index(name) + 1] if name in argv else default
    cache = opt('--cache', None)
    path = opt('--words', os.path.join(ROOT, 'data', 'build', 'words.json'))
    outdir = opt('--out', os.path.join(ROOT, 'data', 'local'))
    os.makedirs(outdir, exist_ok=True)
    with open(path, encoding='utf-8') as f:
        words = json.load(f)['words']
    log = {}
    rows = build(words, cache, log)
    write(os.path.join(outdir, 'defs.sqlite'), rows)
    # 三省堂's own examples, each with the definition it stands under; tools/build_sentences.mjs reads them
    with open(os.path.join(outdir, 'sankoku_examples.jsonl'), 'w', encoding='utf-8') as f:
        f.writelines(json.dumps(x, ensure_ascii=False, separators=(',', ':')) + '\n' for x in log['examples'])
    by = {}
    for x in words:
        k = by.setdefault(x['lv'], [0, 0, 0, 0])
        h = log['have'][x['id']]
        k[0] += 1
        k[1] += 'easy' in h
        k[2] += 'standard' in h
        k[3] += not h
    print(json.dumps({'words': len(words), 'rows': len(rows), 'easy': sum(v[1] for v in by.values()), 'standard': sum(v[2] for v in by.values()),
                      'none': sum(v[3] for v in by.values()), 'byLevel': {str(k): v for k, v in sorted(by.items())},
                      'render': log['render'], 'match': log['match']}, ensure_ascii=False))
    return rows, log


if __name__ == '__main__':
    main(sys.argv[1:])
