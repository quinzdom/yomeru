#!/usr/bin/env python3
"""Combine the formula difficulty of words.json with the user's own ratings.

Run:  python3 -I tools/rate_words.py [--words FILE] [--out DIR] [--cache DIR] [--dry-run]
      python3 -I tools/rate_words.py --undo        put the formula values back

Python 3.13 standard library only. Reads data/build/words.json as written by
build_words.py and replaces b, bs and lv, adds x, and writes data/build/RATED.
Everything else in the file stays as it was. PERSONAL BUILD: the ratings come from
lists and dictionaries that the user owns and that may not be passed on. For a
public build, do not run this step (or run it with --undo).

The model. Each word has one hidden number u, how hard the word itself is, and a
kanji cost k that follows from its spelling. Difficulty as shown is d = u + kappa*k.

    u  ~  formula + a few corrections (regression) + word-specific error
    every rating is a noisy yes/no staircase in u ("above level 1? above 2? ...")
    the teachers' level looks at d when their list shows the kanji, and at u when
        it shows kana (いす for our 椅子): kanji difficulty is then added by the model.
        Words they place in the elementary course are held to be elementary words
    school marks and dictionary stars look at u, and may lean on frequency and
        treat loanwords in their own way

All parameters are estimated together by EM: the E-step is exact on a grid, each
M-step is a small weighted logistic or linear regression. A list that does not
contain a word says nothing about it (tested: treating absence as evidence made every
other source harder to predict).

Two steps follow. (1) The spread is corrected with hidden sources: hide one, predict
it from the others, and see how wrong that is by kind of word and by how much the
visible sources disagree. (2) From intermediate words on, frequency and kanji are given
the weight that published ratings by real learners imply, because the sources lean on
what courses teach when.

b is the mean of d, bs its uncertainty, both in the formula's logits: words whose
formula values differ by 1 differ by 1 in d on average.

JLPT levels and the private Anki history are not used here at all. They serve as
checks in tools/rate_check.py.
"""
import collections
import csv
import gzip
import hashlib
import importlib.util
import json
import math
import os
import pickle
import re
import sqlite3
import sys
import tempfile
import time
import unicodedata
import zipfile
import zlib
from operator import add, mul

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOME = os.path.expanduser('~')
SRC = {
    'teachers': os.path.join(HOME, 'Documents/yomeru-private/jev.csv'),
    'school': os.path.join(HOME, 'Documents/yomu/data/dictionaries/rgko12.sqlite'),
    'sankoku': os.path.join(HOME, 'Documents/yomu/data/dictionaries/sankoku8.sqlite'),
    'shinmeikai': os.path.join(HOME, 'Downloads/Dictionaries/[Monolingual] 新明解国語辞典 第八版 (Recommended).zip'),
    'jmdict': os.path.join(HOME, 'Documents/yomu/data/raw/JMdict_e.gz'),
    'kanjidic': os.path.join(HOME, 'Documents/yomu/data/raw/kanjidic2.xml.gz'),
}

# --------------------------------------------------------------------------
# text helpers

KATA2HIRA = {c: c - 0x60 for c in range(0x30A1, 0x30F7)}


def hira(s):
    return s.translate(KATA2HIRA)


def norm(s):
    """One spelling for full-width and half-width letters; no stray spaces."""
    return re.sub(r'\s', '', unicodedata.normalize('NFKC', s))


def is_kanji(c):
    return '\u3400' <= c <= '\u9fff' or c in '々〆' or '\uf900' <= c <= '\ufaff' or '\U00020000' <= c <= '\U0003ffff'


def has_kanji(s):
    return any(is_kanji(c) for c in s)


def is_katakana_word(s):
    return not has_kanji(s) and any('\u30a1' <= c <= '\u30fa' for c in s)


# --------------------------------------------------------------------------
# sources. Every file is read as data; nothing in it is executed.

def load_jmdict():
    """[(sequence, kanji spellings, kana spellings, usually written in kana)]"""
    with gzip.open(SRC['jmdict'], 'rt', encoding='utf-8') as f:
        text = f.read()
    keb, reb = re.compile(r'<keb>([^<]+)</keb>'), re.compile(r'<reb>([^<]+)</reb>')
    out = []
    for block in text.split('<entry>')[1:]:
        q = block[block.index('<ent_seq>') + 9:block.index('</ent_seq>')]
        first = block.find('</sense>')
        out.append((q, [norm(x) for x in keb.findall(block)], [norm(x) for x in reb.findall(block)],
                    '<misc>&uk;</misc>' in block[:first]))
    return out


def load_kanjidic():
    """kanji -> (school grade or None, newspaper rank or None, old JLPT level or None)"""
    with gzip.open(SRC['kanjidic'], 'rt', encoding='utf-8') as f:
        text = f.read()
    out = {}

    def num(block, tag):
        m = re.search(r'<%s>(\d+)</%s>' % (tag, tag), block)
        return int(m.group(1)) if m else None

    for block in text.split('<character>')[1:]:
        out[re.search(r'<literal>(.)</literal>', block).group(1)] = (num(block, 'grade'), num(block, 'freq'), num(block, 'jlpt'))
    return out


AFFIX1 = ('接頭辞', '接尾辞')


def load_teachers():
    """日本語教育語彙表: [(spellings, hiragana reading, level 1-6, part-of-speech class, is it a bare affix)]"""
    out = []
    with open(SRC['teachers'], encoding='utf-8', newline='') as f:
        for r in csv.DictReader(f):
            m = re.match(r'([1-6])\.', r['語彙の難易度'])
            if not m:
                continue
            spell = [norm(x) for x in re.split(r'[/／]', r['標準的な表記']) if norm(x)]
            pos2 = [p.strip() for p in r['品詞2(詳細)'].split(' and ')]
            affix = all(p.startswith(AFFIX1) for p in pos2) and r['品詞1'].startswith(AFFIX1)
            out.append((spell, hira(norm(r['読み'])), int(m.group(1)), teacher_pos(pos2, r['品詞1']), affix))
    return out


def teacher_pos(pos2, pos1):
    """The second part-of-speech column describes the row itself; the first is
    copied between rows with the same spelling, so it is only a fallback."""
    p = pos2[0] if len(pos2) == 1 else pos1
    if p.startswith('動詞'):
        return 'verb'
    if p.startswith(('形容詞', 'イ形容詞')):
        return 'adj'
    if p.startswith(('形状詞', 'ナ形容詞')):
        return 'na'
    if p.startswith('副詞'):
        return 'adv'
    if p.startswith(('感動詞', '定型')):
        return 'intj'
    if p.startswith('接続詞'):
        return 'conj'
    if p.startswith('連体詞'):
        return 'adn'
    return 'noun'


FIT_POS = {   # which row classes suit which label in words.json
    '名詞': ('noun', 'na'), '名詞・する動詞': ('noun', 'na', 'verb'), '動詞': ('verb',), '形容動詞': ('na', 'noun', 'adv'),
    '名詞・形容動詞': ('noun', 'na'), '副詞': ('adv', 'noun', 'na'), '形容詞': ('adj',), '感動詞': ('intj',),
    '代名詞': ('noun',), '接続詞': ('conj', 'adv'), '連体詞': ('adn', 'na', 'adj'), '表現': ('intj', 'noun', 'verb', 'adv'),
}


def unpack(blob):
    return json.loads(zlib.decompress(blob, -15))


def load_school():
    """例解学習国語 第十二版: {(spelling, reading): mark}. The red number before a red
    headword is, in the dictionary's own words, 身につけたい学年: the school year by
    which a child should have the word. It is given to about 7,700 basic words.
    Marks: 1-6; 0 = listed without a number. Entries for single kanji, names and
    pure cross-references are not evidence about a word (a reference inherits)."""
    db = sqlite3.connect('file:%s?mode=ro&immutable=1' % SRC['school'], uri=True)
    heads, terms = {}, collections.defaultdict(list)
    for cid, blob in db.execute('select id, data from contents'):
        heads[cid] = unpack(blob)
    for e, r, cid in db.execute('select expression, reading, content from terms order by rowid'):
        terms[cid].append((norm(e), hira(norm(r))))
    db.close()
    mark, point = {}, {}
    for cid, segs in heads.items():
        text = ''.join(s[0] for s in segs[:40])
        m = re.match(r'([１-６])', text)
        if not m and re.search(r'】 ?(?:[1-6]年|中学|人名)', text[:60]):
            continue                                     # the entry of a kanji, not of a word
        if not m and re.match(r'[^\n]{0,40}?〈[^〉A-Za-z]*〉\s*\n', text):
            continue                                     # 〈気象庁〉: people, places, works
        v = int(unicodedata.normalize('NFKC', m.group(1))) if m else 0
        if not v:
            body = text[text.find('\n') + 1:].strip() if '\n' in text else ''
            if body.startswith('⇨'):
                point[cid] = hira(norm(re.split(r'[。\n]', body[1:].strip())[0]))
        for t in terms[cid]:
            if t not in mark or (v and (not mark[t] or v < mark[t])):
                mark[t] = v
    byread = collections.defaultdict(set)
    for (e, r), v in mark.items():
        if v:
            byread[r].add(v)
    for cid, target in point.items():
        if len(byread.get(target, ())) == 1:
            for t in terms[cid]:
                if not mark.get(t):
                    mark[t] = min(byread[target])
    return mark


def load_sankoku():
    """三省堂国語辞典 第八版: {(spelling, reading): '**' | '*' | '+' | '' | 'sub'}.
    ＊＊ and ＊ mark two groups of 1,000 basic words, ☆☆ marks about 3,100 words an
    adult should know. 'sub' is a compound without its own headword (誕生日 stands
    under 誕生)."""
    db = sqlite3.connect('file:%s?mode=ro&immutable=1' % SRC['sankoku'], uri=True)
    heads = {}
    for cid, blob in db.execute('select id, data from contents'):
        segs = unpack(blob)[:12]
        while segs and segs[0][0] in ('←', '→'):
            segs.pop(0)
        m = re.match(r'(＊＊|＊|☆☆)', ''.join(s[0] for s in segs))
        heads[cid] = ({'＊＊': '**', '＊': '*', '☆☆': '+'}[m.group(1)] if m else
                      'sub' if segs and segs[0][1] == 5 else '')
    order = {'**': 4, '*': 3, '+': 2, '': 1, 'sub': 0}
    out = {}
    for e, r, score, tags, cid in db.execute('select expression, reading, score, tags, content from terms order by rowid'):
        v = heads[cid]
        if tags in ('句', '子') or (score < 0 and v == ''):
            continue                                     # idioms and lists of compounds
        k = (norm(e), hira(norm(r)))
        if k not in out or order[v] > order[out[k]]:
            out[k] = v
    db.close()
    return out


def load_shinmeikai():
    """新明解国語辞典 第八版: {(spelling, reading): '**' | '*' | ''}"""
    out = {}
    rank = {'**': 2, '*': 1, '': 0}

    def first_text(o, left):
        """The first few characters of an entry."""
        if left[0] <= 0:
            return
        if isinstance(o, str):
            left[1].append(o)
            left[0] -= len(o)
        elif isinstance(o, list):
            for v in o:
                first_text(v, left)
        elif isinstance(o, dict):
            first_text(o.get('content', ''), left)

    with zipfile.ZipFile(SRC['shinmeikai']) as z:
        for name in sorted(x for x in z.namelist() if re.fullmatch(r'term_bank_\d+\.json', x)):
            for row in json.loads(z.read(name)):
                if row[2] == '句':
                    continue
                left = [3, []]
                first_text(row[5], left)
                m = re.match(r'＊{1,2}', ''.join(left[1]))
                v = '*' * len(m.group(0)) if m else ''
                k = (norm(row[0]), hira(norm(row[1] or row[0])))
                if k not in out or rank[v] > rank[out[k]]:
                    out[k] = v
    return out


def load_sources(cache=None):
    path = cache and os.path.join(cache, 'ratings_sources.pickle')
    if path and os.path.exists(path):
        with open(path, 'rb') as f:
            return pickle.load(f)
    out = {'jmdict': load_jmdict(), 'kanjidic': load_kanjidic(), 'teachers': load_teachers(), 'school': load_school(),
           'sankoku': load_sankoku(), 'shinmeikai': load_shinmeikai()}
    if path:
        with open(path, 'wb') as f:
            pickle.dump(out, f, protocol=5)
    return out


# --------------------------------------------------------------------------
# matching the lists to our words

class Pool:
    """Our words with every spelling and reading that JMdict gives the same entry."""

    def __init__(self, words, jmdict):
        self.words = words
        self.at = {w['w']: i for i, w in enumerate(words)}
        seq = {w['id'].split('|')[0]: i for i, w in enumerate(words)}
        self.forms = [None] * len(words)
        self.entries = collections.Counter()             # (spelling, reading) -> entries in all of JMdict
        self.usually_kana = [False] * len(words)
        for q, k, r, uk in jmdict:
            rs = {hira(x) for x in r}
            for s in set(k) | set(r):
                for x in (rs if has_kanji(s) else {hira(s)}):
                    self.entries[(s, x)] += 1
            if q in seq:
                i = seq[q]
                self.forms[i] = (list(dict.fromkeys(k)), list(dict.fromkeys(r)))
                self.usually_kana[i] = uk
        self.spelt = collections.defaultdict(list)       # any spelling -> our words
        for i, w in enumerate(words):
            if self.forms[i] is None:
                self.forms[i] = ([norm(w['w'])] if has_kanji(w['w']) else [], [norm(w['r'])])
            for s in {norm(w['w'])} | set(self.forms[i][0]) | set(self.forms[i][1]):
                self.spelt[s].append(i)

    def readings(self, i):
        w = self.words[i]
        return {hira(norm(x)) for x in [w['r']] + w['rs']}

    def lookup(self, table, i):
        """Value of our word i in a dictionary table keyed by (spelling, reading):
        its own spelling first, then other spellings of the same entry."""
        w = self.words[i]
        s, r = norm(w['w']), hira(norm(w['r']))
        if (s, r) in table:
            return table[(s, r)], 'same'
        for x in sorted(self.readings(i)):
            if (s, x) in table:
                return table[(s, x)], 'same'
        k, kana = self.forms[i]
        for a in k:
            for x in [r] + sorted(self.readings(i) - {r}):
                if (a, x) in table:
                    return table[(a, x)], 'variant'
        for a in kana:
            if hira(a) in self.readings(i) and (a, hira(a)) in table and self.entries[(a, hira(a))] == 1:
                return table[(a, hira(a))], 'variant'
        return None, None


def match_teachers(pool, rows, log=None):
    """{our word: (level, 'kanji' or 'kana' spelling in the list, kind of match)}

    A row is tied to a word by spelling and reading, then by another spelling of
    the same JMdict entry. A kana row (いす) can fit several of our words (なす is
    茄子 or 成す), so the part of speech decides, and a word that has its own row in
    kanji is not also given the kana row of a homophone."""
    log = log if log is not None else collections.Counter()
    words = pool.words
    found = collections.defaultdict(list)                 # word -> [(quality, level, kanji?, kind)]
    later = []
    for n, (spell, read, level, pos, affix) in enumerate(rows):
        if affix:
            log['bare affix, left out'] += 1
            continue
        best = []
        for s in spell:
            for i in pool.spelt.get(s, ()):
                w = words[i]
                own = norm(w['w']) == s
                rs = pool.readings(i)
                allr = {hira(x) for x in pool.forms[i][1]}
                fits = pos in FIT_POS.get(w['pos'], (pos,))
                if read in rs:
                    best.append(((0 if own else 1), 0 if fits else 1, i, s, 'same' if own else 'variant'))
                elif read in allr and not own:
                    best.append((2, 0 if fits else 1, i, s, 'variant'))
                elif own and has_kanji(s) and read not in {hira(norm(x)) for x in w.get('hr', [])} \
                        and pool.entries[(s, read)] == 0:
                    best.append((3, 0 if fits else 1, i, s, 'odd reading'))
        if not best:
            log['not among our words'] += 1
            continue
        kana_row = not any(has_kanji(s) for s in spell)
        if kana_row and len({b[2] for b in best}) > 1:
            later.append((n, best, level))
            continue
        q, bad, i, s, kind = min(best, key=lambda b: (b[0], b[1], -words[b[2]]['z']))
        found[i].append((q, bad, level, has_kanji(s), kind))
    for n, best, level in later:                          # kana rows that fit several words
        good = [b for b in best if b[1] == 0] or best
        free = [b for b in good if b[2] not in found or b[4] == 'same'] or None
        if free is None:
            log['kana row of a homophone, left out'] += 1
            continue
        q, bad, i, s, kind = min(free, key=lambda b: (b[0], not pool.usually_kana[b[2]], -words[b[2]]['z']))
        found[i].append((q, bad, level, has_kanji(s), kind))
    out = {}
    for i, rowsi in found.items():
        ok = [r for r in rowsi if r[1] == 0] or rowsi     # rows whose part of speech fits
        bestq = min(r[0] for r in ok)
        ok = [r for r in ok if r[0] == bestq]
        level = min(r[2] for r in ok)                     # several senses: people know the easiest one
        if len({r[2] for r in rowsi}) > 1:
            log['words with rows of different level'] += 1
        pick = next(r for r in ok if r[2] == level)
        out[i] = (level, 'kanji' if pick[3] else 'kana', pick[4])
        log['match: ' + pick[4]] += 1
    log['our words with a level'] = len(out)
    return out


# --------------------------------------------------------------------------
# what we know about each word

def load_weights():
    """W, the expert weights of the formula, straight from build_words.py."""
    spec = importlib.util.spec_from_file_location('build_words', os.path.join(ROOT, 'tools', 'build_words.py'))
    mod = importlib.util.module_from_spec(spec)
    keep, sys.dont_write_bytecode = sys.dont_write_bytecode, True
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.dont_write_bytecode = keep
    return mod.W


def kanji_of(w):
    return [c for c in w if is_kanji(c) and c not in '々〆']


def kanji_cost(words, kd, W):
    """The formula's cost of reading the spelling: school and JLPT level of the kanji,
    their rarity, irregular and rare readings. Zero for words without kanji."""
    use = collections.defaultdict(collections.Counter)
    for w in words:
        for c in w['comps']:
            k, r = c.split(':', 1)
            use[k][r] += 1
    out = []
    for w in words:
        ks = kanji_of(w['w'])
        if not ks:
            out.append(0.0)
            continue
        info = [kd.get(k, (None, None, None)) for k in ks]
        g = [0.5 * W['grade'].get(a, W['grade'][None]) + 0.5 * W['jlpt'].get(c, W['jlpt'][None]) for a, b, c in info]
        cost = 0.7 * max(g) + 0.3 * sum(g) / len(g)
        cost += W['kanji_freq'] * min(1, max(0, (max(b or 2600 for a, b, c in info) - 300) / 2200))
        if any('=' in c for c in w['comps']):
            cost += W['irregular']
        rare = 0
        for c in w['comps']:
            k, r = c.split(':', 1)
            n, tot = use[k][r], sum(use[k].values())
            if '=' not in r and tot >= 5:
                rare = max(rare, min(1, max(0, (0.25 - n / tot) / 0.2)))
        out.append(cost + W['rare_reading'] * rare)
    return out


def step(x, size):
    return round(round(x / size) * size, 6)


class Facts:
    """Everything the model needs, one entry per word."""

    def __init__(self, words, formula, src, W, log=None):
        n = len(words)
        self.words, self.formula, self.n = words, formula, n
        pool = Pool(words, src['jmdict'])
        self.teacher = match_teachers(pool, src['teachers'], log)
        self.school = [pool.lookup(src['school'], i)[0] for i in range(n)]
        self.sankoku = [pool.lookup(src['sankoku'], i)[0] for i in range(n)]
        self.shinmeikai = [pool.lookup(src['shinmeikai'], i)[0] for i in range(n)]
        self.pool = pool
        self.kd = src['kanjidic']
        self.level = [self.teacher[i][0] if i in self.teacher else None for i in range(n)]
        self.kana_row = [i in self.teacher and self.teacher[i][1] == 'kana' and has_kanji(words[i]['w']) for i in range(n)]
        self.cost = [min(4.0, c) for c in kanji_cost(words, src['kanjidic'], W)]
        self.loan = [float(w['origin'] == 'gairaigo') for w in words]
        nk = [len(kanji_of(w['w'])) for w in words]
        z = [min(3.0, max(-1.5, w['z'] - 4)) for w in words]
        self.z = z
        hira_only = [not k and not is_katakana_word(w['w']) for k, w in zip(nk, words)]
        # corrections to the proportions of the formula
        self.phi_names = ['frequency', 'frequency squared', 'kanji cost', 'loanword', '3+ kanji', 'guessed frequency',
                          'hiragana word', 'adverb or connective', 'Sino-Japanese', 'one character']
        self.phi = [[z[i], z[i] ** 2, self.cost[i], self.loan[i], float(nk[i] >= 3), float(bool(w.get('est'))), float(hira_only[i]),
                     float(w['pos'] in ('副詞', '接続詞')), float(w['origin'] == 'kango'), float(len(w['w']) == 1)] for i, w in enumerate(words)]
        # how far a word can be from the formula differs by kind of word
        self.kind = ['loanword' if self.loan[i] else 'guessed frequency' if w.get('est') else 'hiragana' if not nk[i] else
                     'one character' if len(w['w']) == 1 else 'rare' if w['z'] < 3 else 'other' for i, w in enumerate(words)]


# --------------------------------------------------------------------------
# the model: one hidden difficulty per word, estimated by EM on a grid

LO, HI, H = -13.0, 11.0, 0.4
GRID = [round(LO + H * j, 6) for j in range(int(round((HI - LO) / H)) + 1)]
GRID2 = [g * g for g in GRID]
MID, SC = -1.0, 3.0                                      # only for numerically tame regressions
NU = 5.0                                                 # tails of the word-specific error (Student t): now and
                                                         # then the formula is badly wrong (三月, 女の人)
XS = [(g - MID) / SC for g in GRID]


def logistic(x):
    return 1 / (1 + math.exp(-x)) if x > -700 else 0.0


def solve(A, b):
    """Linear equations by elimination with pivoting."""
    n = len(b)
    M = [list(r) + [v] for r, v in zip(A, b)]
    for a in range(n):
        p = max(range(a, n), key=lambda r: abs(M[r][a]))
        M[a], M[p] = M[p], M[a]
        if abs(M[a][a]) < 1e-12:
            M[a][a] = 1e-12
        for r in range(a + 1, n):
            q = M[r][a] / M[a][a]
            if q:
                M[r] = [x - q * y for x, y in zip(M[r], M[a])]
    x = [0.0] * n
    for a in range(n - 1, -1, -1):
        x[a] = (M[a][n] - sum(M[a][c] * x[c] for c in range(a + 1, n))) / M[a][a]
    return x


class Source:
    """One list of ratings as a staircase of yes/no questions.

    steps: (categories the question applies to, categories that answer yes, curved?,
    covariate columns). Each is a logistic curve in u with its own slope, so the
    steps need not be equally sharp. shift: covariate column that is added to u
    after multiplication by kappa (the kanji cost for the teachers). omit: steps that
    ask "does it have a mark?", with the share of words that deserve one but were left
    out by the editors; without it, a missing mark would count as proof of difficulty."""

    def __init__(self, name, values, covariates, steps, shift=None, omit=()):
        self.name, self.steps, self.shift, self.kappa = name, steps, shift, 0.4 if shift is not None else 0.0
        self.omit = {s: 0.05 for s in omit}
        self.key = [None if v is None else (v, c) for v, c in zip(values, covariates)]
        self.cells = sorted({k for k in self.key if k is not None}, key=lambda k: (str(k[0]), k[1]))
        self.par = []
        for asked, yes, curved, cols in steps:           # start: half of the asked answer yes where the mean word is
            a = sum(1 for k in self.key if k and k[0] in asked)
            y = sum(1 for k in self.key if k and k[0] in yes)
            q = min(0.98, max(0.02, y / max(1, a)))
            self.par.append([math.log(q / (1 - q)), 0.5] + [0.0] * (curved + len(cols)))

    def curve(self, s, cov):
        """P(yes) of step s over the grid"""
        asked, yes, curved, cols = self.steps[s]
        p = self.par[s]
        off = p[0] + sum(a * cov[j] for a, j in zip(p[2 + curved:], cols))
        if self.shift is not None:
            off += p[1] * self.kappa * cov[self.shift] / SC
        q = [logistic(off + p[1] * x + p[2] * x * x) for x in XS] if curved else [logistic(off + p[1] * x) for x in XS]
        return [(1 - self.omit[s]) * a for a in q] if s in self.omit else q

    def likelihood(self, value, cov, memo=None):
        """P(this category | u, covariates) over the grid"""
        L = [1.0] * len(GRID)
        for s, (asked, yes, curved, cols) in enumerate(self.steps):
            if value in asked:
                k = (s, cov)
                q = memo.get(k) if memo is not None else None
                if q is None:
                    q = self.curve(s, cov)
                    if memo is not None:
                        memo[k] = q
                L = list(map(mul, L, q)) if value in yes else [a * (1 - b) for a, b in zip(L, q)]
        return L

    def update(self, mass):
        """M-step. mass: cell -> expected number of words at each grid point"""
        gk = hk = 0.0
        for s, (asked, yes, curved, cols) in enumerate(self.steps):
            n1, n0, left_out, marked = {}, {}, 0.0, 0.0
            for (v, c) in self.cells:
                if v in asked and (v, c) in mass:
                    key = (tuple(c[j] for j in cols), c[self.shift] if self.shift is not None else 0.0)
                    parts = [(n1 if v in yes else n0, mass[(v, c)])]
                    if s in self.omit:
                        if v in yes:
                            marked += sum(mass[(v, c)])
                        else:                            # which of the unmarked words were only left out?
                            e = self.omit[s]
                            r = [e * q / (1 - e) / (1 - q) for q in self.curve(s, c)]      # q already holds (1 - e)
                            got = list(map(mul, mass[(v, c)], r))
                            left_out += sum(got)
                            parts = [(n1, got), (n0, [a - b for a, b in zip(mass[(v, c)], got)])]
                    for d, a in parts:
                        d[key] = list(map(add, d[key], a)) if key in d else a
            if s in self.omit:
                self.omit[s] = min(0.5, max(1e-4, left_out / (left_out + marked)))
            keys = sorted(n1.keys() | n0.keys())
            p, m = self.par[s], len(self.par[s])
            for _ in range(3):
                A = [[(1e-3 if a == b else 0.0) for b in range(m)] for a in range(m)]
                g = [-1e-3 * x for x in p]
                for key in keys:
                    y1, y0 = n1.get(key), n0.get(key)
                    off = p[0] + sum(a * x for a, x in zip(p[2 + curved:], key[0]))
                    sh = self.kappa * key[1] / SC
                    for j, x in enumerate(XS):
                        a1 = y1[j] if y1 else 0.0
                        t = a1 + (y0[j] if y0 else 0.0)
                        if t < 1e-7:
                            continue
                        x += sh
                        q = logistic(off + p[1] * x + (p[2] * x * x if curved else 0.0))
                        r, v = a1 - t * q, t * q * (1 - q)
                        row = (1.0, x, x * x) + key[0] if curved else (1.0, x) + key[0]
                        for a in range(m):
                            g[a] += r * row[a]
                            va = v * row[a]
                            for b in range(a, m):
                                A[a][b] += va * row[b]
                for a in range(m):
                    for b in range(a):
                        A[a][b] = A[b][a]
                d = solve(A, g)
                big = max(abs(x) for x in d)
                f = min(1.0, 2.0 / big) if big > 0 else 1.0
                p = [a + f * b for a, b in zip(p, d)]
                if big < 1e-4:
                    break
            self.par[s] = p
            if self.shift is not None:                   # one kappa for all steps
                for key in keys:
                    if not key[1]:
                        continue
                    y1, y0 = n1.get(key), n0.get(key)
                    off = p[0] + sum(a * x for a, x in zip(p[2 + curved:], key[0])) + p[1] * self.kappa * key[1] / SC
                    dk = p[1] * key[1] / SC
                    for j, x in enumerate(XS):
                        a1 = y1[j] if y1 else 0.0
                        t = a1 + (y0[j] if y0 else 0.0)
                        q = logistic(off + p[1] * x)
                        gk += (a1 - t * q) * dk
                        hk += t * q * (1 - q) * dk * dk
        if self.shift is not None and hk > 0:
            self.kappa += max(-0.3, min(0.3, gk / hk))


class Model:
    def __init__(self, facts, sources):
        self.f, self.sources = facts, sources
        self.w = [0.0] * len(facts.phi_names)
        self.tau = {k: 1.2 for k in sorted(set(facts.kind))}
        self.set_mean()

    def set_mean(self):
        self.mean = [f + sum(map(mul, self.w, p)) for f, p in zip(self.f.formula, self.f.phi)]

    @property
    def kappa(self):
        return next((s.kappa for s in self.sources if s.shift is not None), 0.0)

    def halves(self):
        """Where the teachers' levels meet, on the scale of u"""
        t = next(s for s in self.sources if s.name == 'teachers')
        return [MID - SC * p[0] / p[1] for p in t.par]

    def syllabus(self, srcs):
        """Levels 1 and 2 are the elementary course. That a word is taught there is a fact, not a
        noisy opinion, so neither a frequency guess nor a missing mark may overrule it by much: as a word
        it is at most about one level harder (soft edge). Kanji difficulty still comes on top."""
        at = next((j for j, s in enumerate(srcs) if s.name == 'teachers'), None)
        if at is None:
            return None
        h = self.halves()
        return at, {k: [logistic(-4 * (g - h[k])) for g in GRID] for k in (1, 2)}

    def posterior(self, index=None, use=None):
        """P(u | everything known) over the grid for each word, and the log likelihood.
        use: names of the sources to look at (all by default)."""
        srcs = [s for s in self.sources if use is None or s.name in use]
        tables = []
        for s in srcs:
            memo = {}
            tables.append({k: s.likelihood(k[0], k[1], memo) for k in s.cells})
        prior, joint, out, ll = {}, {}, [], 0.0
        const = H * math.exp(math.lgamma((NU + 1) / 2) - math.lgamma(NU / 2)) / math.sqrt(NU * math.pi)
        kind, mean, tau = self.f.kind, self.mean, self.tau
        limit = self.syllabus(srcs)
        for i in (range(self.f.n) if index is None else index):
            q = round(mean[i] * 50)
            k = (q, kind[i])
            p = prior.get(k)
            if p is None:
                m, t = q / 50, tau[kind[i]]
                p = prior[k] = [(1 + ((g - m) / t) ** 2 / NU) ** (-(NU + 1) / 2) / t for g in GRID]
            k = tuple(s.key[i] for s in srcs)
            L = joint.get(k)
            if L is None:
                L = [1.0] * len(GRID)
                for t, c in zip(tables, k):
                    if c is not None:
                        L = list(map(mul, L, t[c]))
                if limit and k[limit[0]] is not None and k[limit[0]][0] in limit[1]:
                    L = list(map(mul, L, limit[1][k[limit[0]][0]]))
                joint[k] = L
            post = list(map(mul, p, L))
            total = sum(post)
            ll += math.log(total * const)
            total = 1 / total
            out.append([x * total for x in post])
        return out, ll

    def maximise(self, post):
        f = self.f
        for s in self.sources:
            group = collections.defaultdict(list)
            for k, p in zip(s.key, post):
                if k is not None:
                    group[k].append(p)
            s.update({k: list(map(sum, zip(*group[k]))) for k in s.cells})
        # Student t = a bell curve whose precision differs from word to word. e0 is the expected
        # relative precision of a word, e1 and e2 the first two moments of u weighted with it
        pull, e0, e1, e2 = {}, [], [], []
        for i, p in enumerate(post):
            q = round(self.mean[i] * 50)
            k = (q, f.kind[i])
            v = pull.get(k)
            if v is None:
                m, t = q / 50, self.tau[f.kind[i]]
                v = pull[k] = [(NU + 1) / (NU + ((g - m) / t) ** 2) for g in GRID]
            p = list(map(mul, p, v))
            e0.append(sum(p))
            e1.append(sum(map(mul, p, GRID)))
            e2.append(sum(map(mul, p, GRID2)))
        # regression of u on the formula and the corrections. The formula's own slope and an
        # offset are left free here and then taken out again by a change of units: the
        # likelihood does not depend on them, and EM converges several times faster
        m = len(self.w) + 2
        A = [[(1.0 if a == b and a > 1 else 0.0) for b in range(m)] for a in range(m)]
        b = [0.0] * m
        for i in range(f.n):
            iv = 1 / self.tau[f.kind[i]] ** 2
            nz = [(0, 1.0), (1, f.formula[i])] + [(a + 2, x) for a, x in enumerate(f.phi[i]) if x]
            y, iv = e1[i] * iv, e0[i] * iv
            for a, x in nz:
                b[a] += x * y
                row, vx = A[a], iv * x
                for c, v in nz:
                    row[c] += vx * v
        off, slope, *w = solve(A, b)
        tot, cnt = collections.defaultdict(float), collections.Counter()
        for i in range(f.n):
            mu = off + slope * f.formula[i] + sum(map(mul, w, f.phi[i]))
            tot[f.kind[i]] += e2[i] - 2 * mu * e1[i] + mu * mu * e0[i]
            cnt[f.kind[i]] += 1
        self.w = [x / slope for x in w]
        for k in self.tau:
            self.tau[k] = math.sqrt(max(0.04, tot[k] / cnt[k])) / slope
        e = (off + slope * MID - MID) / SC               # x = slope * x' + e
        for s in self.sources:
            for (asked, yes, curved, cols), q in zip(s.steps, s.par):
                c2 = q[2] if curved else 0.0
                q[0], q[1] = q[0] + q[1] * e + c2 * e * e, slope * (q[1] + 2 * c2 * e)
                if curved:
                    q[2] = c2 * slope * slope
            s.kappa /= slope
        self.set_mean()

    def fit(self, rounds=80, tol=3e-6, say=None):
        last = -math.inf
        for it in range(rounds):
            post, ll = self.posterior()
            if say and it % 10 == 0:
                say('  round %d: log likelihood per word %.5f, kappa %.3f' % (it, ll / self.f.n, self.kappa))
            if it > 8 and (ll - last) / self.f.n < tol:
                break
            last = ll
            self.maximise(post)
        self.rounds, self.ll = it, ll
        return self

    def moments(self, post):
        out = []
        for p in post:
            m = sum(map(mul, p, GRID))
            out.append((m, math.sqrt(max(1e-9, sum(map(mul, p, GRID2)) - m * m))))
        return out

    def shown(self, post):
        """(mean, sd) of the difficulty as shown, in the model's own units"""
        ka = self.kappa
        return [(m + ka * k, s) for (m, s), k in zip(self.moments(post), self.f.cost)]


LEVELS = (1, 2, 3, 4, 5, 6)


def staircase(cols=()):
    return [({j for j in LEVELS if j >= k}, {j for j in LEVELS if j > k}, 0, list(cols)) for k in LEVELS[:-1]]


def make_sources(f):
    n = f.n
    zb = [step(z, 0.5) for z in f.z]
    out = []
    # teachers: 1-6. The kanji cost counts only where their list shows the kanji
    out.append(Source('teachers', f.level, [(0.0 if f.kana_row[i] else step(f.cost[i], 0.25),) for i in range(n)], staircase(), shift=0))
    # school year: first "is it one of the basic words with a mark at all?", then which year. Not
    # listed = unknown. Loanwords and long compounds are marked less often for reasons of their own
    every = {0} | set(LEVELS)
    out.append(Source('school', f.school, [(f.loan[i], float(len(kanji_of(f.words[i]['w'])) >= 3)) for i in range(n)],
                      [(every, set(LEVELS), 0, [0, 1])] + staircase([0]), omit=(0,)))
    # 三省堂: ＊＊, ＊, ☆☆ or nothing; compounds without their own headword cannot carry a mark
    own = {'**', '*', '+', ''}
    out.append(Source('sankoku', [v if v in own else None for v in f.sankoku], [(f.loan[i], zb[i]) for i in range(n)],
                      [(own, {'**'}, 0, [0, 1]), (own - {'**'}, {'*'}, 0, [0, 1]), ({'+', ''}, {'+'}, 1, [0, 1])]))
    # 新明解: ＊＊, ＊ or nothing. Same publisher, so its stars count only for what the 三省堂 mark did not already say
    s = f.sankoku
    out.append(Source('shinmeikai', f.shinmeikai, [(f.loan[i], zb[i], float(s[i] == '**'), float(s[i] == '*'), float(s[i] == '+')) for i in range(n)],
                      [({'**', '*', ''}, {'**'}, 0, [0, 1, 2, 3, 4]), ({'*', ''}, {'*'}, 0, [0, 1, 2, 3, 4])], omit=(1,)))
    return out


# --------------------------------------------------------------------------
# how far off is it really? Hide one source, predict it from the others

GROUPS = (('teachers',), ('school',), ('sankoku', 'shinmeikai'))   # the stars come from one publisher
HIDE = {'teachers': (LEVELS, lambda v: v), 'school': (LEVELS + (0,), lambda v: v or 7)}


def group_views(model, index, groups):
    """Mean of u for each word as each group of sources alone would put it; None where silent."""
    by = {s.name: s for s in model.sources}
    out = []
    for g in groups:
        known = [any(by[x].key[i] is not None for x in g) for i in index]
        out.append([m if k else None for (m, _), k in zip(model.moments(model.posterior(index, set(g))[0]), known)])
    return out


def disagreement(model, i, views):
    """Mean squared difference between the groups' views, in units of the word's own
    spread; None if fewer than two groups know the word."""
    v = [x for x in views if x is not None]
    if len(v) < 2:
        return None
    t2 = model.tau[model.f.kind[i]] ** 2
    d = [(a - b) ** 2 / t2 for k, a in enumerate(v) for b in v[k + 1:]]
    return min(4.0, sum(d) / len(d))


def hidden_errors(model, hidden):
    """[(word, squared error / predicted variance, disagreement of the visible groups,
    mean of u, sd of u, probability of each category, category)] with one source hidden."""
    cats, value = HIDE[hidden]
    src = next(s for s in model.sources if s.name == hidden)
    rest = [g for g in GROUPS if hidden not in g]
    index = [i for i in range(model.f.n) if src.key[i] is not None and src.key[i][0] in cats]
    names = {s.name for s in model.sources} - {hidden}
    post = model.posterior(index, names)[0]
    views = group_views(model, index, rest)
    memo, tab, out = {}, {}, []
    for n, i in enumerate(index):
        y, c = src.key[i]
        if c not in tab:
            tab[c] = [src.likelihood(v, c, memo) for v in cats]
        p = [sum(map(mul, post[n], L)) for L in tab[c]]
        z = sum(p)
        p = [a / z for a in p]
        e = sum(value(v) * q for v, q in zip(cats, p))
        var = sum((value(v) - e) ** 2 * q for v, q in zip(cats, p))
        m = sum(map(mul, post[n], GRID))
        out.append((i, (value(y) - e) ** 2 / var, disagreement(model, i, [v[n] for v in views]), m,
                    math.sqrt(max(1e-9, sum(map(mul, post[n], GRID2)) - m * m)), p, y))
    return out


def calibrate(model):
    """Two corrections of the posterior spread, measured on hidden sources: a factor per
    kind of word, and how much larger errors get when the visible sources disagree."""
    f = model.f
    per = collections.defaultdict(list)
    kinds = sorted(model.tau)
    rows = []
    for hidden in HIDE:
        for i, r, d, *_ in hidden_errors(model, hidden):
            per[(hidden, f.kind[i])].append(min(25.0, r))
            if d is not None:
                rows.append((hidden, f.kind[i], d, min(25.0, r)))
    factor = {k: sum(sum(per[(h, k)]) / len(per[(h, k)]) for h in HIDE) / len(HIDE) for k in kinds}
    cells = sorted({(h, k) for h, k, _, _ in rows})      # slope on disagreement within test and kind
    mean = {c: [0, 0.0, 0.0] for c in cells}
    for h, k, d, r in rows:
        a = mean[(h, k)]
        a[0] += 1
        a[1] += d
        a[2] += r
    sxx = sxy = 0.0
    for h, k, d, r in rows:
        n, sd, sr = mean[(h, k)]
        sxx += (d - sd / n) ** 2
        sxy += (d - sd / n) * r
    slope = sxy / sxx
    base = sum(r for *_, r in rows) / len(rows) - slope * sum(d for _, _, d, _ in rows) / len(rows)
    resid = sum((r - mean[(h, k)][2] / mean[(h, k)][0] - slope * (d - mean[(h, k)][1] / mean[(h, k)][0])) ** 2 for h, k, d, r in rows)
    return {'kind': factor, 'disagreement': max(0.0, slope / base), 'disagreement_se': math.sqrt(resid / len(rows) / sxx) / base, 'tests': len(rows)}


# --------------------------------------------------------------------------
# b, bs, lv, x

def spread(model, shown, cal):
    """Posterior sd of each word after the two measured corrections."""
    f = model.f
    views = group_views(model, range(f.n), GROUPS)
    dis = [disagreement(model, i, [v[i] for v in views]) for i in range(f.n)]
    c = cal['disagreement']
    by = collections.defaultdict(list)
    for i, d in enumerate(dis):
        if d is not None:
            by[f.kind[i]].append(1 + c * d)
    mean = {k: sum(v) / len(v) for k, v in by.items()}
    out = []
    for i, (_, s) in enumerate(shown):
        g = cal['kind'][f.kind[i]] * ((1 + c * dis[i]) / mean[f.kind[i]] if dis[i] is not None else 1.0)
        out.append(s * math.sqrt(g))
    return out, dis


# Correlations of real learners' difficulty ratings (570 words in sentences, each rated by ten proficient
# learners whose first language is neither Chinese nor Korean) with the teachers' level, with this
# frequency list and with the rarity of the rarest character: Nohejl et al. 2025 (arXiv 2410.18567,
# table 3, words present in the source) and 2024 (arXiv 2410.03240, table 5, wordfreq).
LEARNERS = (0.63, 0.605, 0.37)
RELIABILITY = 0.85      # of a mean of ten raters who agree about as well as is usual for this task (0.35)


def slope_on_formula(d, F):
    mf, md = sum(F) / len(F), sum(d) / len(d)
    return sum((a - md) * (b - mf) for a, b in zip(d, F)) / sum((b - mf) ** 2 for b in F)


def rebalance(model, shown):
    """From the consensus d of the sources to b, in logits.

    The sources agree with each other mostly on what a course teaches when, so d leans
    on the teachers' level more, and on frequency and kanji less, than real learners do.
    The published correlations, with the correlations among our words, fix the ratio of
    the three weights: frequency and kanji cost are added to d until the ratio is right.

    But those raters had passed N2 or N1. They know every elementary word, so their
    ratings say nothing about the order in which beginners meet them. So the consensus
    is kept up to the middle of the teachers' level 2, the learners' balance is used from
    the middle of level 4, and in between b moves smoothly from one to the other.

    Both scales are put in the formula's units first: a word one logit harder by the
    formula is one logit harder on average. Returns b, logits per unit of d for each
    word, and what was done."""
    f = model.f
    F, n = f.formula, f.n
    d = [x for x, _ in shown]
    index = [i for i in range(n) if f.level[i]]
    rarity = [-min(6.0, w['z']) for w in f.words]
    rarest = [math.log(max([30] + [f.kd.get(k, (None, None, None))[1] or 2600 for k in kanji_of(w['w'])])) for w in f.words]

    def std(v):
        v = [v[i] for i in index]
        m = sum(v) / len(v)
        s = math.sqrt(sum((x - m) ** 2 for x in v) / len(v))
        return [(x - m) / s for x in v]

    X = [std(v) for v in (f.level, rarity, rarest)]
    C = [[sum(map(mul, a, b)) / len(a) for b in X] for a in X]

    def weights(v):                                      # regression of v on the three, over rated words
        v = [v[i] for i in index]
        m = sum(v) / len(v)
        return solve(C, [sum((a - m) * b for a, b in zip(v, x)) / len(v) for x in X])

    goal = solve(C, list(LEARNERS))
    now, r, k = weights(d), weights(rarity), weights(f.cost)
    extra_rarity, extra_kanji, _ = solve([[r[j], k[j], -goal[j]] for j in range(3)], [-a for a in now])
    e = [a + extra_rarity * b + extra_kanji * c for a, b, c in zip(d, rarity, f.cost)]
    half = model.halves()
    lo, hi = (half[0] + half[1]) / 2, (half[2] + half[3]) / 2     # middle of level 2, middle of level 4
    w = [min(1.0, max(0.0, (x - lo) / (hi - lo))) for x in d]
    ud, ue = slope_on_formula(d, F), slope_on_formula(e, F)
    zone = [i for i in range(n) if 0 < w[i] < 1]         # the two scales meet here
    md, me = sum(d[i] for i in zone) / len(zone), sum(e[i] for i in zone) / len(zone)
    b = [(1 - q) * (x - md) / ud + q * (y - me) / ue for q, x, y in zip(w, d, e)]
    # where the teachers' list has kana they did not judge the kanji at all: its cost counts in full at every level
    gk, usual = extra_kanji / ue, sum(f.cost[i] for i in zone) / len(zone)
    b = [x + (gk * ((1 - q) * c + q * usual) if kana else 0.0) for x, q, c, kana in zip(b, w, f.cost, f.kana_row)]
    per = [(1 - q) / ud + q / ue for q in w]
    return b, per, {'rarity': extra_rarity / ue, 'kanji': gk, 'unit': ud, 'explained': sum(map(mul, goal, LEARNERS)),
                    'goal': goal, 'learners': e, 'from': lo, 'to': hi, 'share': w}


def to_logits(model, b, sd, explained, share):
    """Median 0, and an honest spread.

    sd is only the doubt about what the sources agree on. How far that is from real
    learners follows, roughly, from the published correlations: they leave
    sd(b) * sqrt(reliability / explained - 1) open. That study covers 570 words and
    proficient learners only, so bs is set half way between the two (in variance), by
    one factor. Like the learners' balance it counts from the middle of level 4 on, and
    not for elementary words, about which the study says nothing."""
    mid = sorted(b)[len(b) // 2]
    b = [x - mid for x in b]
    rated = [i for i in range(len(b)) if model.f.level[i]]
    m = sum(b[i] for i in rated) / len(rated)            # sd of b over all of them, doubt where the study applies
    var_b = sum((b[i] - m) ** 2 for i in rated) / len(rated)
    upper = [i for i in rated if share[i] == 1]
    inner = sum(sd[i] ** 2 for i in upper) / len(upper)
    outer = var_b * max(0.0, RELIABILITY / explained - 1)
    factor = math.sqrt(max(1.0, (inner + outer) / 2 / inner))
    bs = [s * (1 + q * (factor - 1)) for s, q in zip(sd, share)]
    return ([round(x, 3) for x in b], [round(min(1.5, max(0.5, x)), 2) for x in bs],
            {'sources': math.sqrt(inner), 'learners': math.sqrt(outer), 'factor': factor, 'capped': sum(x > 1.5 for x in bs)})


LEARNER_FILE = os.path.join(ROOT, 'data', 'local', 'learners', 'word_corrections.json')

def from_learners(words, b, bs, path=LEARNER_FILE, least=20, carried=0.46, slope=0.73):
    """Move b towards what real learners missed (research/learners_difficulty.md).

    The file holds, per word, how much more often than b says 105 people missed it at
    first sight (logits), and how many of them met it. 46% of that carries over to other
    decks (0.85 of 1.25 logits, squared); one unit of b is worth 0.73 logits. What all
    loanwords or all other kana words have in common is left out: that differs between
    people, and the estimator learns it for each person."""
    if not os.path.exists(path):
        return b, bs, 0
    with open(path, encoding='utf-8') as fh:
        seen = {(w, r): v for w, r, _, v, n in json.load(fh) if n >= least}
    kind = lambda w: 'loan' if w['origin'] == 'gairaigo' else 'kana' if not kanji_of(w['w']) else 'kanji'
    rows = collections.defaultdict(list)
    for w in words:
        v = seen.get((w['w'], w['r']))
        if v is not None:
            rows[kind(w)].append(v)
    usual = {k: sum(v) / len(v) for k, v in rows.items()}
    out, doubt, n = list(b), list(bs), 0
    for i, w in enumerate(words):
        v = seen.get((w['w'], w['r']))
        if v is not None:
            out[i] = b[i] + carried * (v - usual[kind(w)]) / slope
            doubt[i] = round(max(0.5, bs[i] * 0.85), 2)
            n += 1
    mid = sorted(out)[len(out) // 2]
    return [round(x - mid, 3) for x in out], doubt, n


def bands(f, b):
    """Cut b so that, among words the teachers list in our spelling, every band is as
    large as the teachers' level; then use the same cuts for all words."""
    have = sorted((b[i], f.level[i]) for i in range(f.n) if f.level[i] and not f.kana_row[i])
    count = collections.Counter(v for _, v in have)
    cuts, at = [], 0
    for k in LEVELS[:-1]:
        at += count[k]
        cuts.append(round((have[at - 1][0] + have[at][0]) / 2, 4))
    return [1 + sum(x > c for c in cuts) for x in b], cuts


def columns(f):
    """x: every rating by itself, standardised over the pool; higher = harder; 0 = unknown.
      t   teachers' level (unknown for words they do not list)
      g   school year 1-6 for the basic words of the school dictionary, 7 = listed there but not
          a basic word. Unknown: not listed, and loanwords without a mark (it rarely marks them)
      kg  school grade of the hardest kanji: 0 = no kanji, 1-6 primary, 8 secondary, 10 beyond
      kf  log newspaper rank of the rarest kanji; 30 = no kanji, 2600 = not ranked
      z   rarity, minus the Zipf frequency"""
    raw = {k: [] for k in ('t', 'g', 'kg', 'kf', 'z')}
    for i, w in enumerate(f.words):
        info = [f.kd.get(k, (None, None, None)) for k in kanji_of(w['w'])]
        g = f.school[i]
        raw['t'].append(f.level[i])
        raw['g'].append(None if g is None or (g == 0 and f.loan[i]) else g or 7)
        raw['kg'].append(max([0] + [min(a or 10, 10) for a, _, _ in info]))
        raw['kf'].append(math.log(max([30] + [b or 2600 for _, b, _ in info])))
        raw['z'].append(-w['z'])
    out, scale = [{} for _ in f.words], {}
    for k, v in raw.items():
        known = [x for x in v if x is not None]
        m = sum(known) / len(known)
        s = math.sqrt(sum((x - m) ** 2 for x in known) / len(known))
        scale[k] = {'mean': round(m, 4), 'sd': round(s, 4), 'known': len(known)}
        for o, x in zip(out, v):
            o[k] = 0 if x is None else round((x - m) / s, 3)
    return out, scale


# --------------------------------------------------------------------------
# files

RATING_SOURCES = {
    '日本語教育語彙表': 'levels 1-6 given by teachers of Japanese. Supplied by the user; research and education use, no redistribution',
    '例解学習国語辞典 第十二版': 'school year of its 7,700 basic words. Shogakukan; the user\'s own copy, no redistribution',
    '三省堂国語辞典 第八版': 'marks ＊＊, ＊, ☆☆. Sanseido; the user\'s own copy, no redistribution',
    'anki-revlogs-10k': 'first answers of 105 learners; open-spaced-repetition, research use, no redistribution',
    '新明解国語辞典 第八版': 'marks ＊＊, ＊. Sanseido; the user\'s own copy, no redistribution',
}


def sha(data):
    return hashlib.sha256(data).hexdigest()[:16]


def dumps(doc):
    return json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def write_atomic(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix='.tmp')
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def read_unrated(path, rated_path):
    """(document with the formula's values, its bytes, hash of the file as found).
    A file that was already rated is first taken back to the formula's values, which
    are kept in RATED, so running this step twice gives the same result as once."""
    with open(path, 'rb') as f:
        data = f.read()
    doc = json.loads(data)
    if 'ratings' not in doc['meta']:
        return doc, data, sha(data)
    try:
        with open(rated_path, encoding='utf-8') as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = None
    if not old or old.get('words.json') != sha(data):
        sys.exit('words.json is already rated, but %s does not belong to it. Rebuild with tools/build_words.py first.' % rated_path)
    for w, b, s, l in zip(doc['words'], old['formula']['b'], old['formula']['bs'], old['formula']['lv'], strict=True):
        w['b'], w['bs'], w['lv'] = b, s, l
        w.pop('x', None)
    doc['meta'] = old['formula']['meta']
    plain = dumps(doc)
    if sha(plain) != old['input']:
        sys.exit('could not restore the formula values exactly; rebuild with tools/build_words.py')
    return doc, plain, sha(data)


def rate(words, src, W, say=None):
    """All results for a list of words that carry the formula's b and bs."""
    log = collections.Counter()
    f = Facts(words, [w['b'] for w in words], src, W, log)
    model = Model(f, make_sources(f)).fit(say=say)
    shown = model.shown(model.posterior()[0])
    cal = calibrate(model)
    sd, dis = spread(model, shown, cal)
    b, per, balance = rebalance(model, shown)
    sd = [s * p for s, p in zip(sd, per)]
    b, bs, gap = to_logits(model, b, sd, balance['explained'], balance['share'])
    # Marks reach a few rare homophones of basic words (海松 for 見る). Without a teacher's level no word gets more than
    # 3 units easier than the formula says.
    mid = sorted(w['b'] for w in words)[len(words) // 2]
    b = [max(x, w['b'] - mid - 3) if not t else x for x, w, t in zip(b, words, f.level)]
    b, bs, learned = from_learners(words, b, bs)
    b = [max(-11.9, min(11.9, x)) for x in b]
    lv, cuts = bands(f, b)
    x, scale = columns(f)
    return {'facts': f, 'model': model, 'b': b, 'bs': bs, 'lv': lv, 'x': x, 'cuts': cuts, 'scale': scale, 'learned': learned, 'unit': balance['unit'],
            'cal': cal, 'disagreement': dis, 'balance': balance, 'gap': gap, 'sd': sd,
            'consensus': [d for d, _ in shown], 'log': log}


def main(argv):
    if '--help' in argv or '-h' in argv:
        print(__doc__)
        return None

    def opt(name, default=None):
        return argv[argv.index(name) + 1] if name in argv else default

    path = opt('--words', os.path.join(ROOT, 'data', 'build', 'words.json'))
    outdir = opt('--out', os.path.dirname(os.path.abspath(path)))
    target, rated_path = os.path.join(outdir, 'words.json'), os.path.join(outdir, 'RATED')
    t0 = time.time()
    doc, plain, found = read_unrated(path, os.path.join(os.path.dirname(os.path.abspath(path)), 'RATED'))

    def unchanged():
        with open(path, 'rb') as f:
            if sha(f.read()) != found:
                sys.exit('words.json changed while this was running; nothing written. Run again.')

    if '--undo' in argv:
        unchanged()
        write_atomic(target, plain)
        if os.path.exists(rated_path):
            os.unlink(rated_path)
        print('formula values restored')
        return None
    words = doc['words']
    src = load_sources(opt('--cache'))
    res = rate(words, src, load_weights(), say=print if '--verbose' in argv else None)
    keep = {'b': [w['b'] for w in words], 'bs': [w['bs'] for w in words], 'lv': [w['lv'] for w in words],
            'meta': json.loads(json.dumps(doc['meta']))}
    for w, b, bs, lv, x in zip(words, res['b'], res['bs'], res['lv'], res['x'], strict=True):
        w['b'], w['bs'], w['lv'], w['x'] = b, bs, lv, x
    m, f, meta = res['model'], res['facts'], doc['meta']
    meta['version'] = keep['meta'].get('version', 1) + 1
    meta['counts']['bands'] = {str(k): v for k, v in sorted(collections.Counter(res['lv']).items())}
    meta['sources'] = list(meta['sources']) + list(RATING_SOURCES)
    meta['licences'] = dict(meta['licences'], **RATING_SOURCES)
    meta['ratings'] = {
        'by': 'tools/rate_words.py', 'personal': True,
        'notice': 'b, bs, lv and x use lists and dictionaries owned by the user. Do not distribute; undo with tools/rate_words.py --undo.',
        'known': {'teachers': len(f.teacher), 'school': sum(1 for v in f.school if v is not None), 'schoolMarked': sum(1 for v in f.school if v),
                  'sankoku': sum(1 for v in f.sankoku if v is not None), 'shinmeikai': sum(1 for v in f.shinmeikai if v is not None)},
        'learners': res['learned'],
        'columns': res['scale'], 'bandCuts': res['cuts'],
        'spread': {k: round(v / res['unit'], 2) for k, v in m.tau.items()}, 'unit': round(res['unit'], 4),
        'kanji': {'teachers': round(m.kappa / res['unit'], 3), 'learners': round(res['balance']['kanji'], 3)},
        'rarityLearners': round(res['balance']['rarity'], 3),
        'uncertainty': {k: round(v, 3) for k, v in res['gap'].items()},
        'disagreement': round(res['cal']['disagreement'], 3), 'kindFactor': {k: round(v, 2) for k, v in res['cal']['kind'].items()},
    }
    data = dumps(doc)
    summary = {'words': len(words), 'rounds': m.rounds, 'logLikelihoodPerWord': round(m.ll / f.n, 5), 'bands': meta['counts']['bands'],
               'cuts': res['cuts'], 'seconds': round(time.time() - t0)}
    print(json.dumps(dict(summary, matching=dict(sorted(res['log'].items()))), ensure_ascii=False))
    if '--dry-run' not in argv:
        unchanged()
        write_atomic(target, data)
        write_atomic(rated_path, dumps({'by': 'tools/rate_words.py', 'version': meta['version'], 'input': sha(plain), 'words.json': sha(data), 'formula': keep}))
        print('written: %s, %s' % (target, rated_path))
    return res


if __name__ == '__main__':
    main(sys.argv[1:])
