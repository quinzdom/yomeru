#!/usr/bin/env python3
"""Build data/build/words.json, data/build/defs.sqlite and data/build/report.md.

Run:  python3 -I tools/build_words.py [--cache DIR] [--out DIR]
then  python3 -I tools/build_local_defs.py [--cache DIR]
then  python3 -I tools/rate_words.py

Python 3.13 standard library only. Every source is read as data and never
executed. The pipeline:

  1. parse JMdict, KANJIDIC2, wordfreq, Japanese Wiktionary, Japanese WordNet,
     and (through build_local_defs.py) the headwords of the user's dictionaries
  2. tie every JMdict entry to the dictionary entries that are the same word:
     which dictionaries list it, as what, with which spelling and reading
  3. share out wordfreq's MeCab tokens over JMdict entries (a Poisson mixture:
     each spelling of each entry is a component with an inflection profile)
  4. choose the written form and the main reading, merge spelling variants
  5. guess a frequency for words the tokeniser never leaves whole
  6. align every kanji with its part of the reading (dynamic programming)
  7. collect and clean open Japanese definitions, tied to the right homograph
  8. compute the prior difficulty b, its uncertainty bs and the band lv
"""
import collections
import bz2
import gzip
import importlib.util
import json
import math
import os
import pickle
import re
import sqlite3
import struct
import sys
import tarfile
import tempfile
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'data', 'raw')
YOMU = os.path.expanduser('~/Documents/yomu/data/raw')
SRC = {
    'wordfreq': os.path.join(RAW, 'wordfreq', 'large_ja.msgpack.gz'),
    'wnja': os.path.join(RAW, 'wnja', 'wnjpn.db.gz'),
    'jawiktionary': os.path.join(RAW, 'jawiktionary', 'raw.jsonl.gz'),
    'jmdict': os.path.join(YOMU, 'JMdict_e.gz'),
    'kanjidic': os.path.join(YOMU, 'kanjidic2.xml.gz'),
    'tatoeba': os.path.join(RAW, 'tatoeba', 'jpn_sentences_detailed.tsv.bz2'),
    'jmnedict': os.path.expanduser('~/Documents/yomu/data/dictionaries/JMnedict.sqlite'),
}


def sibling(name):
    """Load another script of this folder as a module (python -I hides the folder)."""
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(os.path.abspath(__file__)), name + '.py'))
        sys.modules[name] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sys.modules[name])
    return sys.modules[name]

# --------------------------------------------------------------------------
# kana helpers

KATA2HIRA = {c: c - 0x60 for c in range(0x30A1, 0x30F7)}
HIRA2KATA = {c - 0x60: c for c in range(0x30A1, 0x30F7)}


def hira(s):
    return s.translate(KATA2HIRA)


def kata(s):
    return s.translate(HIRA2KATA)


def is_kanji(c):
    return '\u3400' <= c <= '\u9fff' or c in '々〆' or '\uf900' <= c <= '\ufaff' or '\U00020000' <= c <= '\U0003ffff'


def has_kanji(s):
    return any(is_kanji(c) for c in s)


def is_hira(c):
    return '\u3041' <= c <= '\u3096'


def is_kata(c):
    return '\u30a1' <= c <= '\u30fa'


def is_kana(c):
    return is_hira(c) or is_kata(c) or c in 'ー・ヽヾゝゞ'


def all_kana(s):
    return bool(s) and all(is_kana(c) for c in s)


# --------------------------------------------------------------------------
# sources

def unpack_msgpack(b):
    """The subset of msgpack that wordfreq uses (maps, arrays, strings, ints)."""
    pos = 0

    def take(fmt, n):
        nonlocal pos
        v = struct.unpack_from(fmt, b, pos)[0]
        pos += n
        return v

    def text(n):
        nonlocal pos
        s = b[pos:pos + n].decode('utf-8')
        pos += n
        return s

    def read():
        c = take('>B', 1)
        if c < 0x80:
            return c
        if c <= 0x8f:
            return {read(): read() for _ in range(c & 15)}
        if c <= 0x9f:
            return [read() for _ in range(c & 15)]
        if c <= 0xbf:
            return text(c & 31)
        if c == 0xd9:
            return text(take('>B', 1))
        if c == 0xda:
            return text(take('>H', 2))
        if c == 0xdc:
            return [read() for _ in range(take('>H', 2))]
        if c == 0xdd:
            return [read() for _ in range(take('>I', 4))]
        if c == 0xcc:
            return take('>B', 1)
        if c == 0xcd:
            return take('>H', 2)
        raise ValueError('unexpected msgpack type %#x' % c)

    value = read()
    if pos != len(b):
        raise ValueError('trailing msgpack data')
    return value


def load_wordfreq():
    """token -> share of running text. Bucket i holds words of 10^(-i/100)."""
    with gzip.open(SRC['wordfreq']) as f:
        d = unpack_msgpack(f.read())
    if d[0].get('format') != 'cB':
        raise ValueError('unknown wordfreq format %r' % (d[0],))
    out = {}
    for i, words in enumerate(d[1:]):
        for w in words:
            out[w] = 10 ** (-i / 100)
    return out


def load_jmdict():
    with gzip.open(SRC['jmdict'], 'rt', encoding='utf-8') as f:
        text = f.read()
    # keep the short entity names (&n; -> "n") instead of their long English text
    text = re.sub(r'<!ENTITY (\S+) "[^"]*">', r'<!ENTITY \1 "\1">', text)
    date = re.search(r'JMdict created: ([\d-]+)', text)
    entries = []
    parser = ET.XMLPullParser(['end'])
    parser.feed(text)
    del text
    lang = '{http://www.w3.org/XML/1998/namespace}lang'
    for _, e in parser.read_events():
        if e.tag != 'entry':
            continue
        ks = [(k.findtext('keb'), {x.text for x in k.findall('ke_inf')},
               {x.text for x in k.findall('ke_pri')}) for k in e.findall('k_ele')]
        rs = [(r.findtext('reb'), {x.text for x in r.findall('re_inf')},
               {x.text for x in r.findall('re_pri')},
               [x.text for x in r.findall('re_restr')],
               r.find('re_nokanji') is not None) for r in e.findall('r_ele')]
        senses, pos = [], []
        for s in e.findall('sense'):
            p = [x.text for x in s.findall('pos')]
            pos = p or pos
            senses.append({
                'pos': pos,
                'misc': {x.text for x in s.findall('misc')},
                'field': [x.text for x in s.findall('field')],
                'dial': [x.text for x in s.findall('dial')],
                'stagk': [x.text for x in s.findall('stagk')],
                'stagr': [x.text for x in s.findall('stagr')],
                'ls': [(x.get(lang, 'eng'), x.get('ls_wasei') == 'y', x.text or '')
                       for x in s.findall('lsource')],
                'inf': [x.text for x in s.findall('s_inf')],
                'xref': [x.text for x in s.findall('xref')],
                'gloss': [g.text or '' for g in s.findall('gloss')],
                'gtype': [g.get('g_type') for g in s.findall('gloss')],
            })
        entries.append({'seq': e.findtext('ent_seq'), 'k': ks, 'r': rs, 's': senses})
        e.clear()
    return entries, date.group(1) if date else None


def load_kanjidic():
    """kanji -> grade, newspaper frequency rank, on and kun readings."""
    with gzip.open(SRC['kanjidic'], 'rt', encoding='utf-8') as f:
        root = ET.parse(f).getroot()
    out = {}
    for c in root.findall('character'):
        g, fr = c.findtext('misc/grade'), c.findtext('misc/freq')
        on = [r.text for r in c.iter('reading') if r.get('r_type') == 'ja_on']
        kun = [r.text for r in c.iter('reading') if r.get('r_type') == 'ja_kun']
        st, jl = c.findtext('misc/stroke_count'), c.findtext('misc/jlpt')
        out[c.findtext('literal')] = {
            'grade': int(g) if g else None, 'freq': int(fr) if fr else None,
            'strokes': int(st) if st else None, 'jlpt': int(jl) if jl else None, 'on': on, 'kun': kun}
    return out


def load_jawiktionary():
    """word -> its Japanese sections, reduced to what this script needs; and all
    Japanese running text of the dump (definitions and examples of every
    language), used as a small corpus for words MeCab never leaves whole."""
    out = collections.defaultdict(list)
    seen, text = set(), []
    with gzip.open(SRC['jawiktionary'], 'rt', encoding='utf-8') as f:
        for line in f:
            d = json.loads(line)
            for s in d.get('senses', []):
                for g in s.get('glosses', []) + [x.get(k) or '' for x in s.get('examples', [])
                                                 for k in ('text', 'translation')]:
                    h = hash(g)
                    if g and h not in seen:
                        seen.add(h)
                        text.append(g)
            if d.get('lang_code') != 'ja':
                continue
            forms = d.get('forms', [])
            out[d['word']].append({
                'pos': d.get('pos'), 'title': d.get('pos_title'),
                'cats': d.get('categories', []),
                'tags': d.get('tags', []),
                'read': [x['form'] for x in forms if 'transliteration' in x.get('tags', [])
                         and not {'go-on', 'kan-on', 'kun', 'to-on', 'ko-kun', 'kanyo-on', 'on'} & set(x['tags'])],
                'kanji': [x['form'] for x in forms if 'kanji' in x.get('tags', [])
                          or 'alternative' in x.get('tags', [])],
                'ety': d.get('etymology_texts', []),
                'senses': [{'g': s.get('glosses', []), 'tags': s.get('tags', []),
                            'raw': s.get('raw_tags', []), 'topics': s.get('topics', []),
                            'of': [x.get('word') for x in s.get('form_of', [])],
                            'ex': ' '.join((x.get('text') or '')[:120] for x in s.get('examples', [])[:4])}
                           for s in d.get('senses', [])]})
    return dict(out), text


def load_wnja():
    """Japanese lemma -> senses; synset -> Japanese definitions and English lemmas."""
    fd, path = tempfile.mkstemp(suffix='.db')
    try:
        with os.fdopen(fd, 'wb') as o, gzip.open(SRC['wnja']) as f:
            while chunk := f.read(1 << 20):
                o.write(chunk)
        db = sqlite3.connect('file:%s?mode=ro' % path, uri=True)
        defs = collections.defaultdict(list)
        for s, t in db.execute("select synset, def from synset_def where lang='jpn' order by synset, cast(sid as int)"):
            defs[s].append(t)
        endef = {}
        for s, t in db.execute("select synset, def from synset_def where lang='eng' order by synset, cast(sid as int)"):
            endef.setdefault(s, t)
        sense = collections.defaultdict(dict)
        jacount = collections.Counter()
        for s, w, src in db.execute("select s.synset, w.lemma, s.src from sense s join word w on w.wordid=s.wordid where s.lang='jpn'"):
            sense[w.replace('_', ' ')].setdefault(s, set()).add(src)
        for w in sense:
            for s in sense[w]:
                jacount[s] += 1
        eng = collections.defaultdict(list)
        for s, w, rank, freq in db.execute("select s.synset, w.lemma, s.rank, s.freq from sense s join word w on w.wordid=s.wordid where s.lang='eng'"):
            def num(x):
                try:
                    return int(x)
                except (TypeError, ValueError):
                    return 0
            eng[s].append((w.replace('_', ' ').lower(), num(rank), num(freq)))
        inst = {s for (s,) in db.execute("select distinct synset1 from synlink where link in ('inst')")}
        ex = [x for (x,) in db.execute("select def from synset_ex where lang='jpn'")]
        hype = collections.defaultdict(list)
        for a, b in db.execute("select synset1, synset2 from synlink where link in ('hype','inst')"):
            hype[a].append(b)
        db.close()
    finally:
        os.unlink(path)
    return {'defs': dict(defs), 'endef': endef, 'sense': dict(sense), 'eng': dict(eng),
            'inst': inst, 'hype': dict(hype), 'n': jacount, 'ex': ex}


def load_all(cache=None):
    """Everything that is read from disk. With a cache folder, parsed files are kept there."""
    d = load_open(cache)
    d['heads'], texts = load_heads(cache)
    texts['tatoeba'] = load_tatoeba()
    d['texts'] = texts
    d['ev'] = evidence(d['jm'], d['heads'])
    return d


def load_open(cache=None):
    path = cache and os.path.join(cache, 'sources.pickle')
    if path and os.path.exists(path):
        with open(path, 'rb') as f:
            return pickle.load(f)
    jm, date = load_jmdict()
    jaw, text = load_jawiktionary()
    wn = load_wnja()
    text += [t for v in wn['defs'].values() for t in v] + wn.pop('ex')
    data = {'wf': load_wordfreq(), 'jm': jm, 'jmdate': date, 'kd': load_kanjidic(),
            'jaw': jaw, 'wn': wn, 'text': '\n'.join(text)}
    if path:
        with open(path, 'wb') as f:
            pickle.dump(data, f, protocol=5)
    return data


# --------------------------------------------------------------------------
# evidence from the user's dictionaries
#
# 三省堂 (sk), 新明解 (sm), 明鏡 (mk) and 大辞林 (dj) are the general dictionaries.
# 例解学習国語 (rg) is a school dictionary; it marks 7,700 basic words with the
# school year by which a child should have them.

GENERAL = ('sk', 'sm', 'mk', 'dj')
HEADS_VERSION = 5


def load_heads(cache=None):
    """What selection needs from each dictionary entry, without its definitions,
    and the running text of the dictionaries as a corpus."""
    path = cache and os.path.join(cache, 'heads_v%d_%d.pickle' % (HEADS_VERSION, sibling('build_local_defs').PARSER_VERSION))
    if path and os.path.exists(path):
        with open(path, 'rb') as f:
            return pickle.load(f)
    heads, text = {}, {}
    for d in ('rg',) + GENERAL:
        es = sibling('build_local_defs').load_dicts(cache, (d,))[d]
        heads[d] = [{'id': e['id'], 'keys': [k[:2] for k in e['keys']], 'kind': e['kind'], 'mark': e['mark'], 'forms': e['forms'],
                     'orig': e['orig'],
                     'sen': [(tuple(x['pos']) or (('名',) if e['mark'] else ('接頭',) if len(e['keys'][0][0]) == 1 else ()) if d == 'rg'
                              else tuple(x['pos']), tuple(x['lab']),
                              tuple(x['dom']), x['old'], bool(x['toks']), x['ref'] and x['ref'][0])
                             for x in e['senses']]} for e in es]
        text[d] = '\n'.join(e['txt'] for e in es)
        del es
    if path:
        with open(path, 'wb') as f:
            pickle.dump((heads, text), f, protocol=5)
    return heads, text


def dict_class(p):
    """One set of word classes for the labels of five dictionaries."""
    if p.startswith(('[造', '[接', '造語', '接尾', '接頭')) or p in ('造', '略'):
        return 'bound'
    if '枕詞' in p or re.search(r'四$|[上下]二|形ク|形シク|ナリ|ラ変|ナ変|四型|二型', p) and '五' not in p:
        return 'old'
    if '助' in p or p.startswith('補'):
        return 'func'
    if '感' in p:
        return 'int'
    if p in ('接', '接続'):
        return 'conj'
    if p in ('代', '代名'):
        return 'pn'
    if '連体' in p:
        return 'adn'
    if '連語' in p:
        return 'exp'
    if '副' in p:
        return 'adv'
    if 'トタル' in p or 'とたる' in p or 'タリ' in p:
        return 'taru'
    if '形動' in p or p == 'ダナ':
        return 'na'
    if p.startswith('形'):
        return 'adj'
    if 'サ' in p or 'する' in p:
        return 'vs'
    if re.search(r'動|五|下一|上一|カ|マス|特活|型|ラ$|ナ$', p):
        return 'v'
    return 'n'


JM_CLASS = {'n': 'n', 'vs': 'vs', 'adj-i': 'adj', 'adj-ix': 'adj', 'adj-na': 'na', 'adj-no': 'n', 'adj-f': 'n', 'adj-pn': 'adn',
            'adj-t': 'taru', 'adv': 'adv', 'adv-to': 'adv', 'int': 'int', 'conj': 'conj', 'pn': 'pn', 'exp': 'exp', 'num': 'n',
            'n-suf': 'bound', 'suf': 'bound', 'pref': 'bound', 'n-pref': 'bound', 'ctr': 'bound', 'prt': 'func', 'aux': 'func',
            'aux-v': 'func', 'aux-adj': 'func', 'cop': 'func', 'unc': 'exp', 'n-pr': 'n'}


def jm_classes(e):
    out = set()
    for s in e['s']:
        for p in s['pos']:
            out.add('v' if p[0] == 'v' and p not in ('vs', 'vi', 'vt') else JM_CLASS.get(p, 'n'))
    return out


def same_kind(j, c):
    """Can a JMdict entry with classes j be a dictionary entry with classes c?"""
    if j & c or 'exp' in j | c:
        return True
    verb = {'v', 'vs'} if 'v' in j or 'v' in c else {'v'}
    if bool(j & verb) != bool(c & verb):
        return False
    return ('adj' in j) == ('adj' in c)


OLD_LABEL = re.compile('古|方')


def head_info(h, d):
    """(word classes, is every sense old or dialect?, does it say anything?)"""
    cl, old, says = set(), True, False
    for pos, lab, dom, isold, text, ref in h['sen']:
        cs = {dict_class(p) for p in pos} or {'n' if d in ('sm', 'dj') else 'exp'}
        cl |= cs
        if not (isold or 'old' in cs or any(OLD_LABEL.search(x) and x != '文／方' for x in lab)):
            old = False
        says = says or text or bool(ref)
    return cl, old and bool(h['sen']), says


class Evidence:
    """What the dictionaries say about one JMdict entry."""
    __slots__ = ('hits', 'free', 'any', 'old', 'poetic', 'rg', 'mark', 'kana', 'form', 'read', 'script', 'name', 'place', 'dom', 'says')

    def __init__(self):
        self.hits = []            # (dictionary, index, JMdict spelling, JMdict reading)
        self.free = self.any = self.old = self.poetic = self.rg = self.mark = self.kana = self.says = 0
        self.form, self.read = collections.Counter(), collections.Counter()
        self.script = set()       # its kana exactly as the dictionaries print it
        self.name = self.dom = None
        self.place = False


def meaning_words(e):
    """English words of an entry's glosses and its source words, to compare with the
    original spelling that dictionaries print for loanwords."""
    t = ' '.join([re.sub(r'\([^)]*\)', ' ', g) for s in e['s'][:3] for g in s['gloss'][:6]] + [x[2] for s in e['s'] for x in s['ls']])
    return set(re.findall(r"[a-zà-ÿ]{2,}", t.lower()))


def spelling_fit(orig, words):
    """+1.5 when the printed original (lock) is among the English words, -1 when not."""
    if not orig or not words:
        return 0.0
    if any(o in words or o + 's' in words or o.rstrip('s') in words for o in orig):
        return 1.5
    return -1.0


def evidence(entries, heads):
    """Tie every JMdict entry to the dictionary entries that are the same word.

    Same word: one of its spellings with one of its readings is a headword and
    the parts of speech do not clash. A match by kana alone counts only when the
    dictionary entry has no kanji and JMdict has none either, or says that the
    word is usually written in kana: そう (so) is not 僧.
    """
    out = [Evidence() for _ in entries]
    classes = [jm_classes(e) for e in entries]
    flags = [entry_flags(e) for e in entries]
    kana_word = [any('uk' in s['misc'] for s in e['s'][:2]) or all(k[1] & {'ateji', 'rK', 'sK', 'oK', 'iK'} for k in e['k'])
                 for e in entries]
    for d, es in heads.items():
        at, kanji = collections.defaultdict(list), []
        info = [head_info(h, d) for h in es]
        for i, h in enumerate(es):
            kanji.append({a for a, _ in h['keys'] if has_kanji(a)} | {f for f, _ in h['forms'] if has_kanji(f)})
            ks = dict.fromkeys((a if has_kanji(a) else hira(a), hira(b)) for a, b in h['keys'])
            r0 = h['keys'][0][1]
            if r0 and is_kata(r0[0]):
                ks[hira(r0), hira(r0)] = None          # a loanword is also found under its kana
            for k in ks:
                at[k].append(i)
        nrm = sibling('build_local_defs').norm
        found, rival = {}, collections.defaultdict(list)
        for ei, e in enumerate(entries):
            hits = {}
            K = {nrm(k[0]) for k in e['k']}
            for k in e['k']:
                kn = nrm(k[0])
                kn = kn if has_kanji(kn) else hira(kn)
                for r in e['r']:
                    if r[4] or r[3] and k[0] not in r[3]:
                        continue
                    for i in at.get((kn, hira(r[0])), ()):
                        x = (k[0], r[0], True, priority_weight(k[2] | r[2]) + (0 if k[1] & BAD_FORM or r[1] & BAD_FORM else 0.5))
                        if i not in hits or hits[i][3] < x[3]:
                            hits[i] = x
            for r in e['r']:
                rh = hira(r[0])
                if K and not kana_word[ei] and not is_kata(r[0][0]):
                    continue
                for i in at.get((rh, rh), ()):
                    if i not in hits and not (K and kanji[i] and not is_kata(r[0][0])) and is_kata(r[0][0]) == is_kata(es[i]['keys'][0][1][:1] or 'あ'):
                        hits[i] = (r[0], r[0], False, priority_weight(flags[ei]) + (0.2 if flags[ei] else 0))
            good = {i: h for i, h in hits.items() if same_kind(classes[ei], info[i][0])}
            if not good and len(hits) == 1 and list(hits.values())[0][2]:
                good = hits
            if good:
                found[ei] = good
                for i, h in good.items():
                    # これ is the pronoun, not the interjection これ or the rare 維;
                    # 妻 is the wife, not the 妻 of 切妻 (edge)
                    first = {x for p in e['s'][0]['pos'] for x in jm_classes({'s': [{'pos': [p]}]})}
                    fit = 2 if first & info[i][0] else 1 if classes[ei] & info[i][0] else 0
                    if is_kata(h[1][0]) and es[i]['orig']:
                        fit += spelling_fit(es[i]['orig'], meaning_words(e))      # ロック: lock or rock
                    rival[i].append((h[2] and bool(kanji[i]), round(fit + h[3], 2), ei))
        for i, rs in rival.items():
            top = max(rs)[:2]
            for strong, x, ei in rs:
                if (strong, x) < top:
                    del found[ei][i]
        for ei, good in found.items():
            if not good:
                continue
            e = entries[ei]
            K = {nrm(k[0]) for k in e['k']}
            ev = out[ei]
            for i in sorted(good):
                ev.hits.append((d, i, good[i][0], good[i][1]))
            if d == 'rg':
                words = [i for i in good if es[i]['kind'] in ('word', 'child', 'idiom', 'name') and info[i][0] - {'bound', 'func'}]
                if words:
                    ev.rg = min((int(es[i]['mark']) for i in words if es[i]['mark']), default=9)
            else:
                ev.any += 1
                cur = [i for i in good if not info[i][1] and info[i][0] - {'bound', 'func', 'old'}
                       and es[i]['kind'] not in ('bound', 'kanji', 'person', 'place')]
                ev.free += bool(cur)
                ev.old += all(info[i][1] for i in good)
                ev.mark = max([ev.mark] + [{'**': 3, '*': 2, '+': 1}.get(es[i]['mark'], 0) for i in good if info[i][0] - {'bound', 'func', 'old'}])
                ev.poetic += all(any('雅' in x for x in sn[1]) for i in good for sn in es[i]['sen'])
                if d == 'dj' and all(es[i]['kind'] in ('person', 'place') for i in good):
                    ev.name = es[sorted(good)[0]]['kind']
                if d == 'sk':
                    doms = [set(x[2]) for i in good for x in es[i]['sen']]
                    if doms and all(doms):
                        ev.dom = set.union(*doms)
                        ev.place = all('地名' in x for x in doms)
            ev.says += any(info[i][2] for i in good)
            # votes: usual spelling, kana or kanji, usual reading
            best = sorted(good, key=lambda i: (not good[i][2], not es[i]['mark'], i))[0]
            fs = [f for f, _ in es[best]['forms']]
            for f in fs:
                if f in K:
                    ev.form[next(k[0] for k in e['k'] if nrm(k[0]) == f)] += 1
                    break
            if d in ('sk', 'rg', 'mk'):
                ok = [k for _, k in es[best]['forms']]
                ev.kana += 1 if not ok or all(ok) else -1
            for i in good:
                ev.read[hira(good[i][1])] += 1
                ev.script.add(es[i]['keys'][0][1])
    return out


# --------------------------------------------------------------------------
# running text: Tatoeba, the five dictionaries, Wiktionary

def load_tatoeba():
    out = []
    with bz2.open(SRC['tatoeba'], 'rt', encoding='utf-8') as f:
        for line in f:
            c = line.split('\t')
            if len(c) > 2:
                out.append(c[2])
    return '\n'.join(out)


AFTER_NOUN = 'をがはのにでともへや、。」』）・！？\n'


def free_shares(texts, wf):
    """kanji -> how often it stands alone as a word when the tokeniser gives it as
    one token. 王 0.7, 客 0.8, but 員 0.05 and 系 0.03 (会社員, 太陽系).

    Alone: no kanji, digit, Latin letter or katakana before it, and a particle or
    a mark after it. Bound: a single token inside a longer run of kanji, or right
    after a digit or a foreign word."""
    runs, free = collections.Counter(), collections.Counter()
    pat = re.compile(r'([0-9０-９A-Za-zＡ-Ｚａ-ｚ一二三四五六七八九十百千万億ァ-ヺー]*)([㐀-鿿々]+)(.?)', re.S)
    for t in texts:
        for m in pat.finditer(t):
            pre, k, post = m.groups()
            if pre and len(k) == 1 or len(k) > 1:
                runs[k] += 1
            elif len(k) == 1 and post in AFTER_NOUN:
                free[k] += 1
    bound = collections.Counter()
    for k, c in runs.items():
        if len(k) == 1:
            bound[k] += c
        elif len(k) <= 14:
            for t in kanji_split(k, wf):
                if len(t) == 1:
                    bound[t] += c
    out = {}
    for k in set(free) | set(bound):
        n = free[k] + bound[k]
        out[k] = ((free[k] + 1.0) / (n + 3.0), n)       # rare kanji stay near 1/3
    return out


def kanji_split(s, wf):
    """Most probable split of a run of kanji into wordfreq tokens."""
    n = len(s)
    best = [(0.0, 0)] + [None] * n
    for i in range(1, n + 1):
        for j in range(max(0, i - 6), i):
            f = wf.get(s[j:i])
            c = best[j][0] + (-math.log(f) if f else 25.0 + 5 * (i - j))
            if best[i] is None or c < best[i][0]:
                best[i] = (c, j)
    out = []
    while n:
        out.append(s[best[n][1]:n])
        n = best[n][1]
    return out[::-1]


def noun_shares(stems, nouns, verbs, texts):
    """For nouns that look like a verb stem (思い, 示し): which part of the token is
    the noun? を, が, は, の follow a noun; ます, た, て, ない follow a verb. How often
    they do is measured on plain nouns and on stems that are never nouns, and each
    shared stem is read as a mixture of the two."""
    want = stems | nouns | verbs
    first = collections.defaultdict(set)
    for w in want:
        first[w[:2]].add(len(w))
    n, a, b = collections.Counter(), collections.Counter(), collections.Counter()
    for t in texts:
        for i in range(len(t) - 2):
            ls = first.get(t[i:i + 2])
            if ls:
                for k in ls:
                    w = t[i:i + k]
                    if w in want:
                        x = t[i + k:i + k + 1]
                        n[w] += 1
                        a[w] += x in 'をがはの'
                        b[w] += x in 'またてずそやられ'

    def rate(c, ws):
        r = sorted(c[w] / n[w] for w in ws if n[w] >= 30)
        return r[len(r) // 2] if r else 0.3
    na, vb = rate(a, nouns), rate(b, verbs)
    out = {}
    for w in stems:
        x, y = (a[w] + 0.2) / na, (b[w] + 0.2) / vb
        out[w] = (x / (x + y), n[w])
    return out, (round(na, 3), round(vb, 3))


# --------------------------------------------------------------------------
# inflection: the surface pieces that MeCab (ipadic) cuts a predicate into

GODAN = {  # dictionary ending -> (role, replacement) pairs
    'う': 'わおいっうえ', 'く': 'かこきいくけ', 'ぐ': 'がごぎいぐげ', 'す': 'さそし すせ',
    'つ': 'たとちっつて', 'ぬ': 'なのにんぬね', 'ぶ': 'ばぼびんぶべ', 'む': 'まもみんむめ',
    'る': 'らろりっるれ'}
ROLES = ('neg', 'vol', 'cont', 'past', 'dict', 'cond')


def conjugate(spelling, pos):
    """[(role, surface)] of the ipadic tokens of a dictionary-form predicate."""
    st, end = spelling[:-1], spelling[-1:]
    if pos in ('v5k-s',):  # 行く
        return [('neg', st + 'か'), ('vol', st + 'こ'), ('cont', st + 'き'),
                ('past', st + 'っ'), ('dict', spelling), ('cond', st + 'け')]
    if pos in ('v5aru',):  # くださる
        return [('neg', st + 'ら'), ('vol', st + 'ろ'), ('cont', st + 'り'), ('cont', st + 'い'),
                ('past', st + 'っ'), ('dict', spelling), ('cond', st + 'れ')]
    if pos.startswith('v5') and end in GODAN:
        out = [(r, st + c) for r, c in zip(ROLES, GODAN[end]) if c != ' ']
        # potential form (読める) belongs to the verb unless JMdict lists it as a word
        e = GODAN[end][5]
        out += [('pot', st + e), ('potd', st + e + 'る')]
        return out
    if pos in ('v1', 'v1-s') and end == 'る':
        return [('cont', st), ('dict', spelling), ('cond', st + 'れ'), ('vol', st + 'よ'), ('imp', st + 'ろ')]
    if pos == 'vk':
        if st.endswith('く'):
            a = st[:-1]
            return [('cont', a + 'き'), ('neg', a + 'こ'), ('dict', spelling), ('cond', a + 'くれ'),
                    ('vol', a + 'こよ'), ('imp', a + 'こい')]
        return [('cont', st), ('dict', spelling), ('cond', st + 'れ'), ('vol', st + 'よ'), ('imp', st + 'い')]
    if pos in ('vs-i', 'vs-s') and spelling.endswith('する'):
        a = spelling[:-2]
        return [('cont', a + 'し'), ('neg', a + 'さ'), ('neg', a + 'せ'), ('dict', spelling),
                ('dict', a + 'す'), ('cond', a + 'すれ'), ('vol', a + 'しよ'), ('imp', a + 'しろ'), ('imp', a + 'せよ')]
    if pos == 'vz' and spelling.endswith('ずる'):
        a = spelling[:-2]
        return [('dict', spelling), ('cond', a + 'ずれ'), ('neg', a + 'ぜ'), ('cont', a + 'じ')]
    if pos in ('adj-i',) and end == 'い' and len(spelling) > 1:
        return [('cont', st + 'く'), ('dict', spelling), ('past', st + 'かっ'), ('cond', st + 'けれ'),
                ('stem', st), ('vol', st + 'かろ')]
    if pos == 'adj-ix' and end == 'い':
        a = st[:-1]
        out = [('dict', spelling)]
        if spelling[-2:] == 'よい':
            out += [('cont', a + 'よく'), ('past', a + 'よかっ'), ('cond', a + 'よけれ')]
        elif has_kanji(spelling[-2]):
            out += [('cont', st + 'く'), ('past', st + 'かっ'), ('cond', st + 'けれ')]
        return out
    return None


INFLECT = ('v1', 'v1-s', 'vk', 'vs-i', 'vs-s', 'vz', 'adj-i', 'adj-ix')


def inflecting_pos(entry):
    for s in entry['s']:
        for p in s['pos']:
            if p in INFLECT or p.startswith('v5'):
                return p
    return None


# Default share of each role, used until the profile is learned from the data.
ROLE_START = {'neg': .1, 'vol': .02, 'cont': .35, 'past': .2, 'dict': .3, 'cond': .03, 'pot': .02,
              'potd': .02, 'imp': .01, 'stem': .05}

# --------------------------------------------------------------------------
# sharing out the running text

# Kana spellings shared by several words: the kanji form of the one that is meant.
# Read by eye from the list of all such spellings above Zipf 3.
KANA_WANT = dict(x.split(':') for x in '''ある:有る カバ:河馬 アジ:鯵 バラ:薔薇 コマ:齣 クズ:屑 セリフ:台詞 モチ:餅 リス:栗鼠 ポンド:听 とる:取る つく:付く
まく:巻く まめ:豆 くせ:癖 さら:皿 すず:鈴 ひる:昼 かく:書く とじる:閉じる かむ:噛む あい:愛 タカ:鷹 ワシ:鷲'''.split())

BAD_FORM = {'sK', 'sk', 'iK', 'ik', 'oK', 'ok', 'rK', 'rk', 'io'}
AFFIX = {'suf', 'pref', 'n-suf', 'n-pref', 'ctr', 'aux', 'aux-v', 'aux-adj', 'prt', 'cop'}
NAME_MISC = {'organization', 'work', 'company', 'product', 'place', 'person', 'surname', 'given', 'char',
             'serv', 'ev', 'station', 'group', 'dei', 'fict', 'leg', 'myth', 'obj', 'unclass', 'ship', 'doc',
             'creat', 'relig'}
OLD = {'arch', 'obs'}
PRI1 = {'ichi1', 'news1', 'spec1', 'gai1'}
PRI2 = {'ichi2', 'news2', 'spec2', 'gai2'}


def priority_weight(pri):
    w = 0.03
    if pri & PRI2:
        w = 0.3
    if pri & PRI1:
        w = 1.0
    return w


def verb_stems(entries, ev):
    """連用形 of verbs in use: a noun of the same shape shares its token (思い)."""
    out = set()
    for ei, e in enumerate(entries):
        ip = inflecting_pos(e)
        if ip and ip[0] == 'v' and (entry_flags(e) or ev[ei].free >= 2):
            out.update(t for k in e['k'] if not k[1] & BAD_FORM for role, t in conjugate(k[0], ip) or [] if role == 'cont' and len(t) > 1)
    return out


def kana_crowd(entries, ev):
    """How many words in use share each kana spelling."""
    crowd = collections.Counter()
    for ei, e in enumerate(entries):
        if entry_flags(e) or ev[ei].free >= 2:
            crowd.update({hira(r[0]) for r in e['r'] if not r[1] & BAD_FORM})
    return crowd


def components(entries, wf, ev):
    """One component per written form of each entry: its tokens and prior weight."""
    comps = []
    stems = verb_stems(entries, ev)
    crowd = kana_crowd(entries, ev)
    for ei, e in enumerate(entries):
        ip = inflecting_pos(e)
        sen, v = e['s'], ev[ei]
        entry_w = 1.0
        if all(s['misc'] & OLD for s in sen) or v.any and v.old == v.any and not entry_flags(e):
            entry_w *= 0.01
        elif all(s['misc'] & (OLD | {'rare', 'dated'}) or s['dial'] for s in sen):
            entry_w *= 0.05
        if all(s['misc'] & NAME_MISC for s in sen):
            entry_w *= 0.2
        uk = any('uk' in s['misc'] for s in sen[:2])
        if ip is None and 'n' in sen[0]['pos'] and any(k[0] in stems for k in e['k']):
            entry_w *= 0.6 if 'ichi1' in entry_flags(e) else 0.3    # 示し is mostly 示す
        kforms = [k for k in e['k'] if 'sK' not in k[1]]
        rk_only = bool(kforms) and all(k[1] & {'rK', 'oK', 'iK'} for k in kforms)
        top = v.form.most_common(1)[0][0] if v.form else None
        known = 1.0 if v.mark >= 2 or 1 <= v.rg <= 6 else 0.3 if v.free >= 3 else 0.1 if v.free == 2 else 0
        for kind, forms in (('k', e['k']), ('r', e['r'])):
            for fi, f in enumerate(forms):
                s, inf, pri = f[0], f[1], f[2]
                w = priority_weight(pri)
                # the dictionaries are a second opinion on how common a word is; it goes
                # to the spelling they print first, or to the kana when they prefer it
                alone = crowd[hira(s)] <= 1
                if s == top or kind == 'r' and (not e['k'] or v.kana > 0 and alone) and s in v.script:
                    w = max(w, known)
                w *= entry_w
                other = s in KANA_WANT and all(k[0] != KANA_WANT[s] for k in e['k'])
                if inf & {'sK', 'sk', 'ik', 'iK', 'ok', 'oK', 'rK', 'rk', 'io'}:
                    w *= 0.05
                if kind == 'k' and uk:
                    w *= 0.3
                sup = {}
                if s in FRAGMENT or s in NAME_DROP:
                    continue
                if ip:
                    for role, t in conjugate(s, ip) or []:
                        if t in wf:
                            sup.setdefault(t, []).append(role)
                elif s in wf:
                    sup[s] = ['word']
                if sup:
                    # how the kana spelling competes for its tokens:
                    # 'nk' no usable kanji form, 'uk' usually kana, 'no' normally kanji
                    how = None
                    if kind == 'r':
                        if not e['k'] or f[4] or rk_only:
                            how = 'nk'
                        elif is_kata(s[0]) and not v.form and not any(k[2] for k in e['k']):
                            how = 'nk'              # カレー: no dictionary prints 咖喱 as its spelling
                        elif uk or rk_only or v.kana >= 2 and alone:
                            how = 'uk'
                        else:
                            how = 'no'
                    comps.append({'e': ei, 'k': kind, 'i': fi, 's': s, 'w': w, 'pos': ip, 'sup': sup,
                                  'how': how, 'other': other, 'affix': set(sen[0]['pos']) <= AFFIX})
    return comps


def learn_profiles(comps, wf, entries):
    """Average share of each role per conjugation class, from verbs whose tokens
    belong to nobody else."""
    owner = collections.Counter()
    for c in comps:
        if c['w'] >= 0.02:
            for t in c['sup']:
                owner[t] += 1
    acc = collections.defaultdict(lambda: collections.defaultdict(list))
    for c in comps:
        if not c['pos'] or c['k'] != 'k' or c['w'] < 0.3:
            continue
        toks = c['sup']
        if any(owner[t] > 1 for t in toks):
            continue
        tot = sum(wf[t] for t in toks)
        if tot < 3e-6:
            continue
        share = collections.Counter()
        for t, roles in toks.items():
            for r in roles:
                share[r] += wf[t] / tot / len(roles)
        cls = 'v5' if c['pos'].startswith('v5') else c['pos']
        for r in ROLE_START:
            acc[cls][r].append(share.get(r, 0))
    prof = {}
    for cls, d in acc.items():
        n = len(d['dict'])
        if n >= 8:
            m = {r: sum(v) / len(v) + 0.001 for r, v in d.items()}
            tot = sum(m.values())
            prof[cls] = {r: x / tot for r, x in m.items()}
            prof[cls]['n'] = n
    return prof


# How strongly kana tokens are claimed, relative to the entry's kanji spellings.
KANA_UK, KANA_NO, KANA_BASE = 3.0, 0.1, 0.03
NOUN_FLOOR = 0.15   # least share of e.g. 思い that goes to the noun, not to 思う
DICT_CAP = 3.0
KANA_CAP = 0.5      # kana may add at most this much to a word normally in kanji


# Tokens that are mostly pieces of verbs and auxiliaries. The number is the share
# that a noun, adverb or interjection of the same shape can never claim.
RESERVED = {'ろう': .99, 'なんて': .9, 'まし': .98, 'あり': .995, 'あっ': .95, 'おり': .97, 'じゃ': .9, 'つい': .8, 'たい': .995}


def allocate(entries, wf, ev, rounds=40):
    """Poisson mixture: token frequency = sum over components of L * profile.

    L is found by EM. The starting values carry the prior (JMdict priority
    marks, 'usually kana' notes, frequency of the kanji spelling), which decides
    between homographs that the counts alone cannot separate. Each profile may
    move most of the way (0.8) from the class average to what the component's own tokens say.
    """
    comps = components(entries, wf, ev)
    prof = learn_profiles(comps, wf, entries)
    by_tok = collections.defaultdict(list)
    kanji_mass = collections.Counter()
    for ci, c in enumerate(comps):
        cls = c['pos'] and ('v5' if c['pos'].startswith('v5') else c['pos'])
        p = prof.get(cls, ROLE_START)
        pi = {t: 1.0 if roles == ['word'] else sum(p.get(r, .001) for r in roles)
              for t, roles in c['sup'].items()}
        tot = sum(pi.values())
        c['pi0'] = {t: x / tot for t, x in pi.items()}
        c['pi'] = dict(c['pi0'])
        c['mass'] = sum(wf[t] * x for t, x in c['pi0'].items())
        c['cap'] = 1.0
        if c['pos']:
            # A predicate cannot be far more common than its own dictionary form
            # suggests; this stops それる from swallowing それ.
            c['cap'] = DICT_CAP * wf.get(c['s'], 0) / c['pi0'].get(c['s'], ROLE_START['dict'])
        if c['other']:
            c['cap'] = 0.03 * wf.get(c['s'], 0)
        for t in pi:
            by_tok[t].append(ci)
        if c['k'] == 'k':
            c['L'] = c['w'] * c['mass']
            kanji_mass[c['e']] += c['L']
    for c in comps:
        if c['k'] == 'r':
            km = kanji_mass[c['e']]
            if c['how'] == 'nk':
                c['L'] = c['w'] * (0.3 * c['mass'] + KANA_NO * km)
            elif c['how'] == 'uk':
                c['L'] = c['w'] * (KANA_BASE * c['mass'] + KANA_UK * km)
            else:
                c['L'] = c['w'] * KANA_NO * km + 1e-15
    for _ in range(rounds):
        for c in comps:
            c['got'] = {}
        for t, cs in by_tok.items():
            pred = sum(comps[i]['L'] * comps[i]['pi'][t] for i in cs)
            if pred <= 0:
                continue
            ratio = wf[t] / pred
            for i in cs:
                comps[i]['got'][t] = comps[i]['L'] * comps[i]['pi'][t] * ratio
        for c in comps:
            c['L'] = min(sum(c['got'].values()), c['cap'])
            if c['pos'] and c['L'] > 0:
                c['pi'] = {t: 0.2 * x + 0.8 * c["got"].get(t, 0) / c["L"] for t, x in c['pi0'].items()}
    for c in comps:
        if c['pos'] is None and c['w'] >= 0.15 and c['k'] == 'k':
            c['L'] = max(c['L'], NOUN_FLOOR * wf[c['s']] * min(1, c['w']))
        if c['pos'] is None and c['s'] in RESERVED:
            c['L'] = min(c['L'], (1 - RESERVED[c['s']]) * wf[c['s']])
    # kana spellings of words normally in kanji are guesses: cap them
    km = collections.Counter()
    for c in comps:
        if c['k'] == 'k':
            km[c['e']] += c['L']
    for c in comps:
        e = entries[c['e']]
        pri1 = entry_flags(e) & {'ichi1', 'spec1', 'gai1'} or ev[c['e']].mark >= 2 or 1 <= ev[c['e']].rg <= 6
        if c['how'] == 'no':
            c['L'] = min(c['L'], KANA_CAP * km[c['e']])
        elif c['how'] == 'uk' and not pri1 and km[c['e']] > 0:
            c['L'] = min(c['L'], 5 * km[c['e']])       # あかね, ゆかり are mostly names
        elif c['how'] == 'nk' and not entry_flags(e) and ev[c['e']].free < 2:
            c['L'] *= 0.5
    return comps, prof


# --------------------------------------------------------------------------
# aligning kanji with their readings

DAKU = dict(zip('かきくけこさしすせそたちつてとはひふへほ', 'がぎぐげござじずぜぞだぢづでどばびぶべぼ'))
UNVOICE = {v: k for k, v in DAKU.items()}
HANDAKU = dict(zip('はひふへほ', 'ぱぴぷぺぽ'))
RENJO = {'あ': 'なま', 'い': 'にみ', 'う': 'ぬむ', 'え': 'ねめ', 'お': 'のも', 'や': 'にみ', 'ゆ': 'にみ', 'よ': 'にみ', 'わ': 'なま'}
U2I = dict(zip('うくぐすつぬぶむる', 'いきぎしちにびみり'))
ENDVOWEL = {}
for _row in ('あかがさざただなはばぱまやらわ', 'いきぎしじちぢにひびぴみ り ', 'うくぐすずつづぬふぶぷむゆる ',
             'えけげせぜてでねへべぺめ れ ', 'おこごそぞとどのほぼぽもよろを'):
    for _c in _row:
        ENDVOWEL[_c] = _row
E2A = dict(zip('えけげせぜてでねへべぺめれ', 'わかがさざただなはばぱまら'))   # さけ -> さか
O2A = dict(zip('おこごそぞとどのほぼぽもよろ', 'あかがさざただなはばぱまやら'))  # しろ -> しら
I2O = dict(zip('いきぎしじちぢにひびぴみり', 'おこごそぞとどのほぼぽもろ'))      # き -> こ


def kun_shapes(k):
    """(chunk, base, okurigana still expected in the text, cost) for one kun reading."""
    k = k.replace('-', '')
    if '.' in k:
        stem, oku = k.split('.', 1)
    else:
        stem, oku = k, ''
    out = [(stem, stem, oku, 0.0 if not oku else 0.1)]
    for n in range(1, len(oku)):                # 終る: 終(おわ)る
        out.append((stem + oku[:n], stem, oku[n:], 1.0))
    if oku:                                     # 受付: 受(うけ)付(つけ)
        out.append((stem + oku, stem, '', 0.7))
        if oku[-1] in U2I:
            out.append((stem + oku[:-1] + U2I[oku[-1]], stem, '', 0.8))
        if len(oku) > 1 and oku[-1] == 'る':
            out.append((stem + oku[:-1], stem, '', 0.7))
    for n in range(1, len(stem)):               # 行なう: 行(おこ)なう
        out.append((stem[:n], stem, stem[n:], 1.2))
    if not oku or len(stem) >= 2:
        for table, cost in ((E2A, 1.2), (I2O, 1.6), (O2A, 1.6)):
            if stem and stem[-1] in table:
                out.append((stem[:-1] + table[stem[-1]], stem, '', cost))
    return out


_shape_cache = {}


def shapes(ch, kd):
    """Every way this kanji can be read: (chunk, base key, kind, expected okurigana, cost)."""
    if ch in _shape_cache:
        return _shape_cache[ch]
    info = kd.get(ch, {'on': [], 'kun': []})
    out = []
    for o in EXTRA_READINGS.get(ch, []) + info['on']:
        h = hira(o.replace('-', ''))
        out.append((h, kata(h), 'on', '', 0.0))
        if len(h) >= 2 and h[-1] in 'うい':     # 女王: 女(じょ)
            out.append((h[:-1], kata(h), 'on', '', 2.0))
        elif len(h) >= 1 and h[-1] in ENDVOWEL and h[-1] not in 'んっ':
            out.append((h + 'う', kata(h), 'on', '', 2.2))
    plain = {hira(k).split('.')[0].strip('-') for k in info['kun']}
    for k in info['kun']:
        for chunk, base, oku, cost in kun_shapes(hira(k)):
            if base[:1] in UNVOICE and UNVOICE[base[0]] + base[1:] in plain:
                base = UNVOICE[base[0]] + base[1:]        # -び (日) is ひ with rendaku
            if chunk:
                out.append((chunk, base, 'kun', oku, cost + 0.05))
    _shape_cache[ch] = out
    return out


UNKNOWN = 6.0
# Readings that KANJIDIC2 leaves out but that sit inside ordinary words.
EXTRA_READINGS = {'日': ['ニ'], '羽': ['ワ', 'バ'], '詩': ['シイ']}
# 熟字訓 that a kanji-by-kanji split would only pretend to explain.
WHOLE = {'五月': 'さつき', '二十日': 'はつか', '足袋': 'たび', '固唾': 'かたず', '砂利': 'じゃり',
         '陰陽': 'おんみょう', '小路': 'こうじ', '狩人': 'かりゅうど', '河童': 'かっぱ', '木綿': 'もめん', '稲荷': 'いなり', '仲人': 'なこうど', '若人': 'わこうど'}


def align(w, r, kd, gikun=False):
    """Split w so that each piece carries its part of r.

    Returns (segments, cost); a segment is [text, reading, kind, base] with kind
    'kana', 'on', 'kun' or 'irr' (irregular, e.g. 今日 as one piece). None when
    the kana of w do not fit r at all.
    """
    rh = hira(r)
    gikun = gikun or WHOLE.get(w) == rh
    n, m = len(w), len(rh)
    real = list(w)                               # 人々 -> 人人
    for i, c in enumerate(w):
        if c == '々' and i:
            real[i] = real[i - 1]
    memo = {}

    def solve(i, j):
        if i == n:
            return (0.0, None) if j == m else (1e9, None)
        if (i, j) in memo:
            return memo[i, j]
        best = (1e9, None)
        c = w[i]
        if j < m or c in 'っ':
            if not is_kanji(c) and c not in 'ヶヵケ' or (c == 'ケ' and hira(c) == rh[j:j + 1]):
                hc = hira(c)
                if j < m and (hc == rh[j] or (c == 'ー' and rh[j] == 'ー')):
                    t = solve(i + 1, j + 1)
                    if t[0] < best[0]:
                        best = (t[0], (i + 1, j + 1, 'kana', c))
            elif c in 'ヶヵケ':
                for x in 'かがこ':
                    if rh[j] == x:
                        t = solve(i + 1, j + 1)
                        if t[0] < best[0]:
                            best = (t[0], (i + 1, j + 1, 'kana', c))
            else:
                if not gikun:
                    rest = hira(w[i + 1:])
                    for chunk, base, kind, oku, cost in shapes(real[i], kd):
                        opts = [(chunk, cost)]
                        if i > 0 and chunk[0] in DAKU:
                            opts.append((DAKU[chunk[0]] + chunk[1:], cost + 0.5))
                        prev = rh[j - 1] if j else ''
                        if i > 0 and chunk[0] in HANDAKU and prev in 'んっ':
                            opts.append((HANDAKU[chunk[0]] + chunk[1:], cost + 0.4))
                        if i > 0 and kind == 'on' and prev in 'んっ' and chunk[0] in RENJO:
                            for x in RENJO[chunk[0]]:
                                tail = chunk[1:]
                                if chunk[0] in 'やゆよ':
                                    tail = {'や': 'ゃ', 'ゆ': 'ゅ', 'よ': 'ょ'}[chunk[0]] + tail
                                opts.append((x + tail, cost + 0.9))
                        for ch, co in opts:
                            forms = [(ch, co)]
                            if len(ch) >= 2 and i + 1 < n:
                                nx = rh[j + len(ch):j + len(ch) + 1]
                                if (ch[-1] in 'つち' and nx and nx in 'かきくけこさしすせそたちつてとぱぴぷぺぽ') or \
                                        (ch[-1] in 'くき' and nx and nx in 'かきくけこ'):
                                    forms.append((ch[:-1] + 'っ', co + (0.3 if kind == 'on' else 1.0)))
                            for f, cf in forms:
                                if not rh.startswith(f, j):
                                    continue
                                if oku:
                                    k = 0
                                    while k < len(oku) and k < len(rest) and oku[k] == rest[k]:
                                        k += 1
                                    if k == 0:
                                        # inflected or dropped okurigana
                                        cf += 0.5 if rest[:1] and is_hira(rest[0]) else 0.6
                                elif kind == 'on' and rest[:1] and is_hira(rest[0]) and i + 1 < n:
                                    cf += 0.05
                                t = solve(i + 1, j + len(f))
                                if t[0] + cf < best[0]:
                                    best = (t[0] + cf, (i + 1, j + len(f), kind, base))
                # irregular: this kanji, or a run of kanji, takes any kana
                k = i
                while k < n and is_kanji(w[k]):
                    k += 1
                    if rh[j:j + 1] in 'ーんゃゅょぁぃぅぇぉゎ':
                        break                     # no kanji starts with these sounds
                    for e in range(j + 1, m + 1):
                        cost = UNKNOWN + (k - i) * 1.0 + 0.4 * (e - j) + 1.5 * max(0, (k - i) - (e - j))
                        t = solve(k, e)
                        if t[0] + cost < best[0]:
                            best = (t[0] + cost, (k, e, 'irr', None))
        memo[i, j] = best
        return best

    total = solve(0, 0)[0]
    if total >= 1e9:
        return None
    segs, i, j = [], 0, 0
    while i < n:
        ni, nj, kind, base = memo[i, j][1]
        if kind == 'kana' and segs and segs[-1][2] == 'kana':
            segs[-1][0] += w[i:ni]
            segs[-1][1] += r[j:nj]
        elif kind == 'irr' and segs and segs[-1][2] == 'irr':
            segs[-1][0] += w[i:ni]
            segs[-1][1] += r[j:nj]
        else:
            segs.append([w[i:ni], r[j:nj], kind, base])
        i, j = ni, nj
    for s in segs:
        if s[2] == 'kana':
            s[1] = s[0] if hira(s[0]) == hira(s[1]) else s[1]
    return segs, total


def comp_keys(segs):
    """発生 -> 発:ハツ, 生:セイ;  今日 -> 今:今日=きょう, 日:今日=きょう."""
    out, prev = [], None
    for text, reading, kind, base in segs:
        for c in text:
            if not is_kanji(c):
                continue
            k = prev if c == '々' and prev else c
            if kind in ('on', 'kun'):
                key = '%s:%s' % (k, base)
            else:
                key = '%s:%s=%s' % (k, text, hira(reading))
            if key not in out:
                out.append(key)
            prev = k
    return out

# --------------------------------------------------------------------------
# choosing the words

VERBAL = ('v1', 'v5', 'vk', 'vs-i', 'vs-s', 'vz')
CONTENT = {'n', 'vs', 'vs-i', 'vs-s', 'vz', 'vk', 'adj-i', 'adj-ix', 'adj-na', 'adj-no', 'adj-pn', 'adj-t',
           'adj-f', 'adv', 'adv-to', 'int', 'conj', 'pn', 'n-t', 'n-adv'}

# Which reading a written form gets when several dictionary entries share it.
# Decided by hand, because the counts are of written forms and cannot tell.
# '-' drops the form: alone it is a prefix, a suffix or part of a name.
HOMOGRAPH = dict(x.split(':') for x in '''
日:ひ 年:とし 私:わたし 何:なに 方:ほう 分:ふん 入る:はいる 中:なか 後:あと 他:ほか 本:ほん 市:し 度:ど 金:かね 子:こ
側:がわ 家:いえ 心:こころ 間:あいだ 下:した 上:うえ 得る:える 代:だい 風:かぜ 見:- 居:- 止める:とめる 書:しょ 米:こめ
開く:ひらく 社:しゃ 音:おと 品:しな 辛い:からい 止まる:とまる 出来:でき 官:かん 空:そら 石:いし 面:めん 市場:しじょう
〇:- 表:ひょう 生物:せいぶつ 主:おも 対:たい 文:ぶん 字:じ 博士:はかせ 開ける:あける 条:じょう 伝:でん 臭い:くさい
一時:いちじ 吐く:はく 末:すえ 抱く:だく 実:じつ 糞:くそ 額:がく 何故:なぜ 空く:あく 館:かん 貴方:あなた 床:ゆか 項:こう
異:- 重:じゅう 弾く:ひく 宮:みや 解く:とく 華:はな 角:かど 下手:へた 埋める:うめる 方々:かたがた 眼:め 管:かん 直:ちょく
突く:つく 背:せ 聖:せい 柄:がら 人事:じんじ 故郷:こきょう 宮城:- 印:しるし 節:せつ 環:かん 上下:じょうげ 洋:よう
注ぐ:そそぐ 帳:ちょう 大人気:だいにんき 香:こう 否:いな 児:じ 熟:- 黄金:おうごん 大勢:おおぜい 山下:- 忠実:ちゅうじつ
基:もと 仏:ほとけ 明:- 罰:ばつ 調:ちょう 果:- 三重:さんじゅう 解ける:とける 守:- 札:ふだ 沙:- 厨:- 貴女:あなた 祝:-
楓:かえで 転:- 雅:みやび 旬:しゅん 相対:そうたい 人前:ひとまえ 昨夜:さくや 交:- 人手:ひとで 早々:そうそう 典:- 象:ぞう
拘る:こだわる 臣:- 綿:めん 羅:- 漢:- 更:さら 痛:- 功:こう 凸:- 叩き:たたき 白目:しろめ 差し:- 指し:- 真に:しんに 冷:- 朴:-
梱:- 退く:しりぞく 領:りょう 尊:- 脅かす:おびやかす 傍:そば 里:さと 郷:- 鉉:- 喞筒:- 守り:まもり 景:けい 呉:- 鈍い:にぶい 紅葉:こうよう
一行:いっこう 止め:とめ 栄える:さかえる 雛:ひな 擦る:こする 旭:- 廻る:まわる 粗:- 朔:- 大家:おおや 本間:- 河内:-
心中:しんじゅう 直に:じかに 後々:のちのち 摘む:つむ 小人:こびと 径:けい 分別:ぶんべつ 他所:よそ 裏面:りめん 称える:たたえる
参:- 停める:とめる 﨑:- 牌:- 顕:- 歪み:ゆがみ 阪:- 洲:- 黒子:ほくろ 否む:いなむ 山間:さんかん 鵬:- 山城:- 饅頭:まんじゅう
仮名:かな 手札:てふだ 威:- 陸奥:- 根元:ねもと 丹:- 退ける:しりぞける 荷重:かじゅう 牧:- 虚:きょ 鴻:- 取:- 一月:いちがつ
月日:つきひ 千歳:- 金星:きんせい 巌:- 金玉:きんたま 蒲:- 一足:いっそく 銀杏:いちょう 寒気:さむけ 聖霊:せいれい 掛:-
放り出す:ほうりだす 異形:いぎょう 靖国:- お札:おさつ 斎:- 花王:- 正宗:- 垂:- 煎:- 御前:ごぜん 煩い:うるさい
経緯:けいい 何人:なんにん 親父:おやじ 縁:えん 氏:し 弦:げん 甘味:かんみ 如く:- 対す:- 明か:- 降って:- 単:たん 注ぎ込む:そそぎこむ 槽:そう 其:- 磔:はりつけ 細:- 柔:- 細々:こまごま 汐:- 夕陽:ゆうひ 対馬:- 禍:わざわい 海馬:かいば
膠:にかわ 干物:ひもの 正しく:- 雁:がん 廻り:まわり 逸れる:それる 無音:むおん 芒:すすき 黄泉:よみ 摂政:せっしょう 倭:-
抜本:ばっぽん 蔓:つる 更衣:こうい 適う:かなう 華奢:きゃしゃ 擦り付ける:こすりつける 褌:ふんどし 目下:もっか 店:みせ 的:まと
人気:にんき 上手:じょうず 行く:いく 話:はなし 一日:いちにち 月:つき 火:ひ 水:みず 木:き 土:つち 性:せい 者:もの 車:くるま

出:- 高:- 寝:- 哭:- 深:- 早:- 恐:- 賢:- 若:- 荒:- 汚:- 辛:- 厂:- 艸:- 枢:- 邑:- 発:- 包:- 巾:- 此:- 齢:- 終:- 適:- 迫:- 於:- 謂:- 奈:- 雇:- 盲:- 妾:- 斜:-
様:- 好:- 満:- 也:- 奴:やつ 当:- 提:- 申:- 廿:- 屋:- 電:- 模:- 鑑:- 朱:しゅ 導:- 政:- 勅:- 廟:- 司:- 忍:- 陶:- 薫:- 諒:- 恵:- 奏:- 飛:- 願:- 徒:- 寛:- 伽:-
正:せい 杯:さかずき 陽:- 戦:- 弧:こ 夕:ゆう 初:はつ 舘:- 尋:- 篠:- 相:- 固:- 完:- 醤:- 惣:- 井:- 紗:- 椒:- 操:- 由:- 許:- 糧:かて 公:おおやけ 児:-
証:あかし 霊:れい 菌:きん 界:- 古:- 留める:とめる 憂い:うれい 紛れ:- 若く:- 潜る:もぐる 精霊:せいれい 築地:- 懐く:なつく 岩倉:- 一宮:-
白石:- 大野:- 小山:- 船橋:- 大川:- 吾妻:- 常磐:- 早稲田:- 光一:- 愛子:- 大喜:- 沙羅:- 千種:- 沼田:- 青柳:- 高砂:- 坂東:- 望月:-
近衛:- 御幸:- 神事:しんじ 綾子:- 隼人:- 数々:かずかず 前世:ぜんせ 火口:かこう 肋骨:ろっこつ 公司:- 順子:- 滑り:すべり 白水:- 酒店:-
海人:- 公文:- 有明:-
時:とき 国:くに 州:しゅう 県:けん 町:まち 村:むら 区:く 駅:えき 線:せん 点:てん 種:たね 形:かたち 色:いろ 力:ちから 声:こえ
'''.split())

# Homographs in kana: the entry that is meant (JMdict sequence), or '-' when the
# kana is mostly a piece of something else. Read by eye from the list of all kana
# spellings that several entries share.
WINNER = dict(x.split(':') for x in '''
タイ:2005380 ライター:1137880 ボケ:1011770 たび:1445150 バン:2849429 ゲー:- オレ:- とと:- ボー:- ラス:- シャー:- ソル:- バーン:- インテル:- ドン:- ごと:- ヤレ:-
'''.split())

COUNTED = (r'(?:[つ人本枚個回度年月日歳才時分秒階件番号倍円点杯匹冊台軒着通名世代戦位区軍級周]'
           r'|ヶ月|か月|カ月|週間|年間|日間|時間|周年|年代|世紀|人目|つ目|回目|番目|百|千|万|億|兆|半|日目)')
NUMBER_WORD = re.compile(r'^(?:[0-9０-９〇一二三四五六七八九十百千万億兆]+%s*|[数何]+%s+)$' % (COUNTED, COUNTED))
BASIC_NUMBERS = {'一': 'いち', '二': 'に', '三': 'さん', '四': 'よん', '五': 'ご', '六': 'ろく', '七': 'なな', '八': 'はち', '九': 'きゅう',
                 '十': 'じゅう', '百': 'ひゃく', '千': 'せん', '万': 'まん', '億': 'おく', '兆': 'ちょう'}

# The same inside one entry, where JMdict's first reading is not the usual one.
READING = {'その他': 'そのた', '白色': 'はくしょく', 'その後': 'そのご', '悪口': 'わるくち', **BASIC_NUMBERS, '嫌気': 'いやけ', '餃子': 'ぎょうざ', '落葉': 'らくよう', '腹腔': 'ふくこう'}

# Extra decisions about names. Everything else is decided by is_name(). NAME_DROP lists
# spellings that are mostly names: they are words only if the dictionaries say so (里),
# and their counts are not used.
NAME_KEEP = set('''地球 太陽 月 天の川 銀河系 銀河 火星 金星 木星 土星 水星 北極 南極 赤十字 中世 中東 神様 魔王 キリスト 基督 メイン
東洋 西洋 ルネサンス サンタクロース ホロコースト レントゲン シェパード ドン 正月 国会 衆議院 参議院 衆院 参院 自衛隊 天皇 皇室
ゴールデンウィーク モンブラン 君が代 芭蕉 釈迦 黒潮 種子島 近衛 真弓 オリンピック 五輪 国連 閻魔 バイキング 皇居 警視庁 国税庁
ナチス 欧米 シンデレラ 桃太郎 ドラキュラ 仏陀 悪魔 サタン コロシアム'''.split())
NAME_DROP = set('''ガーディアン ヒュー ジュリー トロイ ブーン パシフィック オリコン グロリア グラント トランスフォーマー ボーイング シビック スウィフト ヤー ゴア ワイズ グランデ アコード
チャールストン バーバー オーチャード バンス ヘラルド フォアマン ターミネーター パルコ カローラ アニメイト カプラ スタブ ボイジャー モサド モヒ ユナイテッド タイムズ ブッシュ メリー リリー アッシュ
グル アビ タモ バルク アンバー ハミ ワンピ ポニー イーブイ ウォレット ガードナー フローラ マグ マザーズ メイプル トゥ ニック ステラ サニー イット コンコン ミネルヴァ ギンギン 滋賀 愛媛 文部 自民 ポケモン
ボカロ アマゾン 聖林 中日 英 独 仏 露 豪 伊 韓 蘇 葡 瑞 晋 張 薄 宇 勃 遼 羅 李 津 セ パ コミ ヨ 洋 サン
バル テレ ダル ロム レオ シーク サウジ アフガン チカ タナ スー ルナ
マイアミ ローラ ケビン 堀江 ヨーク キャロル フォード
鬼太郎 太郎 次郎 一郎 花子 天神 ハドソン メイ サー ジューン アラブ 清 唐 宋 漢 魏 呉 蜀 隋 秦
山本 大島 大宮 初音 瑞穂 半田 台場 古川 中居 小町 水木 深田 篠原 松原 早苗 萩原 辰巳 舞子 早見 小春 若松 千早 氷室 伊吹 若菜 白木 白浜 中洲
裾野 取手 子安 大場 赤木 松川 石山 岩屋 白州 若宮 笛吹 白子 立花 春日 府中 大橋 青木 真中 五重 一山 小路 山里 町屋 朔太郎 チャイナ 大和
ナチ バスク コサック クルド 羌'''.split())
PLACE_GLOSS = re.compile(
    r'\((?:.*\b(?:city|prefecture|region|country|town|province|island|river|lake|dynasty|era|goddess|god|ward|'
    r'university|newspaper|company|manga|TV|kingdom|US|USA|UK|France|Germany|Italy|Spain|Russia|China|India|'
    r'Japan|Switzerland|Canada|Australia|Thailand|Austria|Peru|Egypt|Greece|state|district|capital|publisher|'
    r'surname|brand|baseball team|software|app|software company)\b.*|abbr)\)|Shimbun|Corporation|Prefecture|, Inc')
NOT_NAME = re.compile(
    r"^(?:I\b|I'|(?:Japanese|Chinese|Western|Korean|Asian|Buddhis[tm]|Buddha|Shinto|Christian(?:ity)?|Catholic|English|French|German|"
    r"Spanish|Italian|Russian|Latin|Greek|Indian|American|European|African|Pacific|Atlantic|Islam|Judaism|"
    r"(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|Sun)\b)|\((?:language|person)\)|"
    r"^(?:January|February|March|April|May|June|July|August|September|October|November|December)\b|"
    r"^(?:Christmas|New Year|Halloween|Easter|Internet|Bible|God|Lord|X-ray|Emperor|Your|His|Her|A |The End|Zen|Noh)")

SEXUAL = re.compile(r'\b(?:fellatio|cunnilingus|blow ?job|masturbat\w*|hand ?job|ejaculat\w*|pornograph\w*|adult video|dildo|'
                    r'sex toy|penis|vagina|pussy|clitoris|labia|orgasm|anal sex|testicles?|semen|call girl|fuck|slut|lolicon|'
                    r'soapland|gang ?bang|threesome|creampie|bondage|sexual intercourse|erect penis|paizuri)\b', re.I)
NUMBER_KEEP = set('一つ 二つ 三つ 四つ 五つ 六つ 七つ 八つ 九つ 一人 二人 一日 二日 三日 四日 五日 六日 七日 八日 九日 十日 二十日 二十歳 '
                  '一番 一度 一回 一年 一時 一本 一枚 一杯 一個 一台 一匹 十分 一月 二月 三月 四月 五月 六月 七月 八月 九月 十月 '
                  '十一月 十二月 何人 何回 何度 何日 何時 何年 何月 何歳 何個 何本 数日 数年 数人 数回 半年 百万 万一 一周 一位 一級 一家 '
                  '一面 一族 一種 一戸建て 一言 一目 一息 一行 一通り 一人前'.split())


# Grammar that JMdict files under words or expressions: never a card.
GRAMMAR_DROP = set('''という として について によって による において に対して に対する にとって っていう だろ でしょ ましょ なきゃ がる っぽい
ませ からって までも までなら される させる せず だった だっけ よれば あっての ごとに でもある ならない すべき すれば そうです ありそう あってない
っちゅう わけがない よりも ながらも につれ てえ ついてる やって なけりゃ んじゃ てか ってか ちゃう とく べし らしい らしき なり たり よう みたい なら
したら したい いいね そうだ がれ そうか なう まし てる ちゃ ので にゃ につき により にあたって してやる がたい がち がた まくり なり'''.split())

# Kana tokens that are mostly pieces of grammar, of longer loanwords or of names. Their
# counts say nothing about 束, 丼 or 独活, so these words get a guessed frequency.
FRAGMENT = set('''暇がない とあり だもので ましょうか ませんか のです をして にして からして いらして に際して てて しもて どうかして 山が見える 塩をする 今でき だらし パケ ポッポ ように ような レッツ つるん カッケー キャッキャ 暇がない ジャーン とあり だもので てゆーか つか スマ ちん チン レイ どん ダン ハン こん フォン エル まくる ジャン ロン ライ すい ヘンリー ジョー とん ベイ すか
ゆかり クス ホン ウド バイ ファ サム ベリー ガル ぽん ミル あかね しい ガリ ノース シコ ざま ベット チー グレイ ゴー おそ アイ カリ モス ネル
ベラ ベタ コウ ドヤ ロビン つと マイン ヨシ ハズ カープ フィル トイ シオン コリン スポ ひる ザック シュー デス ずる サウス ドーン さつき いとう アミ
くり もしか ゆり えと おこ わら くす すま ぐる ます すげ とど がま しこ こり どり ずり たち たん ざく すべ おける のす むつ びら さし ちり
みつば ひさし かしこ じゃが よす たくる おり べた のめる しょうが すす らい くこ したり かじめ だつ オー ボブ ブリ アカ アク ファー ボン テン アド カム
コル リム ウェイ モー テキ フー トー フェ ホー ハロ ブレ コス ユー ヘイ ゲン シビ サポ リア ポイ ダマ ニー
バロン ピート ケット タチ キチン ダウ ケリ いが ビルド ウィズ だま トウ うらら ウィル シナ ナギ たで まさき ぶと スる はみ ぼる'''.split())


def main_readings(e, kform):
    """Readings of an entry that go with this written form, best first."""
    good, weak = [], []
    for reb, inf, pri, restr, nokanji in e['r']:
        if kform and (nokanji or (restr and kform not in restr)):
            continue
        if inf & {'sk', 'ik', 'rk'}:
            continue
        (weak if 'ok' in inf else good).append((reb, inf))
    return good or weak


def entry_flags(e):
    pri = set()
    for k in e['k']:
        pri |= k[2]
    for r in e['r']:
        pri |= r[2]
    return pri


# Country names in English as JMdict glosses them. Closed list: the 193 UN members and
# their usual short names, plus a few that dictionaries and news use as countries.
COUNTRIES = set("""Afghanistan|Albania|Algeria|Andorra|Angola|Argentina|Armenia|Australia|Austria|Azerbaijan|Bahamas|Bahrain|Bangladesh|
Barbados|Belarus|Belgium|Belize|Benin|Bhutan|Bolivia|Bosnia and Herzegovina|Botswana|Brazil|Brunei|Bulgaria|Burkina Faso|Burundi|Cambodia|
Cameroon|Canada|Chad|Chile|China|Colombia|Congo|Costa Rica|Croatia|Cuba|Cyprus|Czech Republic|Czechia|Denmark|Djibouti|Dominica|
Dominican Republic|Ecuador|Egypt|El Salvador|Eritrea|Estonia|Ethiopia|Fiji|Finland|France|Gabon|Gambia|Georgia|Germany|Ghana|Greece|
Grenada|Guatemala|Guinea|Guyana|Haiti|Honduras|Hungary|Iceland|India|Indonesia|Iran|Iraq|Ireland|Israel|Italy|Ivory Coast|Jamaica|Japan|
Jordan|Kazakhstan|Kenya|Kuwait|Kyrgyzstan|Laos|Latvia|Lebanon|Lesotho|Liberia|Libya|Liechtenstein|Lithuania|Luxembourg|Madagascar|Malawi|
Malaysia|Maldives|Mali|Malta|Mauritania|Mauritius|Mexico|Moldova|Monaco|Mongolia|Montenegro|Morocco|Mozambique|Myanmar|Namibia|Nepal|
Netherlands|New Zealand|Nicaragua|Niger|Nigeria|North Korea|North Macedonia|Norway|Oman|Pakistan|Palau|Palestine|Panama|Papua New Guinea|
Paraguay|Peru|Philippines|Poland|Portugal|Qatar|Romania|Russia|Rwanda|Samoa|San Marino|Saudi Arabia|Senegal|Serbia|Singapore|Slovakia|
Slovenia|Somalia|South Africa|South Korea|Spain|Sri Lanka|Sudan|Sweden|Switzerland|Syria|Taiwan|Tajikistan|Tanzania|Thailand|Togo|Tonga|
Trinidad and Tobago|Tunisia|Turkey|Türkiye|Turkmenistan|Tuvalu|Uganda|Ukraine|United Arab Emirates|United Kingdom|United States|
United States of America|Uruguay|Uzbekistan|Vanuatu|Vatican City|Venezuela|Vietnam|Viet Nam|Yemen|Zambia|Zimbabwe|Holland|England|Britain|
Great Britain|UK|USA|America|the US|Republic of Korea|Korea|Soviet Union|USSR|Vatican|Scotland|Wales|Burma|Republic of China|
People's Republic of China|Russian Federation|Republic of South Africa|Commonwealth of Australia""".replace('\n', '').split('|'))
# Continents, oceans and the large regions every news reader meets.
REGIONS = set("""Asia|Europe|Africa|North America|South America|Central America|Latin America|Oceania|Eurasia|Antarctica|Antarctic|Arctic|
Middle East|Southeast Asia|South-East Asia|East Asia|Northeast Asia|Central Asia|South Asia|West Asia|Northern Europe|Southern Europe|
Eastern Europe|Western Europe|Scandinavia|Nordic countries|Central and South America|Pacific Ocean|Atlantic Ocean|Indian Ocean|Arctic Ocean|
Antarctic Ocean|Mediterranean Sea|the Mediterranean|Mediterranean|Sea of Japan|South China Sea|East China Sea|Balkans|Near East|Far East|
Orient|the Orient|the East|the West|Occident|Western countries|South Pole|North Pole|Old World|New World|North and South America|
Europe and America|Europe and the United States|EU|European Union|North Atlantic|South Pacific|Black Sea|Dead Sea|Red Sea|Caspian Sea|
Caribbean Sea|Persian Gulf|Pacific""".replace('\n', '').split('|'))
# Different English names of one country
SAME_COUNTRY = {'UK': 'United Kingdom', 'Great Britain': 'United Kingdom', 'Britain': 'United Kingdom', 'USA': 'United States',
                'America': 'United States', 'US': 'United States', 'United States of America': 'United States', 'Holland': 'Netherlands',
                'Burma': 'Myanmar', 'Czechia': 'Czech Republic', 'Vatican': 'Vatican City', 'USSR': 'Soviet Union',
                'South Korea': 'Korea', 'Republic of Korea': 'Korea', "People's Republic of China": 'China', 'Viet Nam': 'Vietnam',
                'Russian Federation': 'Russia', 'Türkiye': 'Turkey', 'Commonwealth of Australia': 'Australia',
                'Republic of South Africa': 'South Africa'}


def place_kind(e):
    """('country', name), ('region', name) or ('language', name) when a gloss says so."""
    s = e['s'][0]
    if not {'n', 'n-pr'} & set(s['pos']) or s['misc'] & {'derog', 'arch', 'obs', 'joc', 'vulg', 'sl', 'col', 'sens'}:
        return None
    for raw in s['gloss'][:3]:
        g = re.sub(r'\s*\([^)]*\)', '', raw).strip()
        g = re.sub(r'^the ', '', g)
        if raw[:1].isupper() and re.fullmatch(r'[A-Z][\w\- ]+ \(language\)', raw):
            return 'language', g
        if g in COUNTRIES:
            return 'country', SAME_COUNTRY.get(g, g)
        if g in REGIONS or 'the ' + g in REGIONS:
            return 'region', g
    return None


def is_name(e, forms, jaw, wn, v):
    """Proper noun? Uses JMdict's name labels, the capital letter of the gloss,
    Wiktionary's 固有名詞 sections, WordNet's instance links and the dictionaries."""
    if any(f in NAME_KEEP for f in forms):
        return False
    if place_kind(e):
        return False                            # choose() keeps one name for each country
    if forms and forms[0] in NAME_DROP:
        return v.free < 3
    if v.name or v.place:                       # 関東 is a headword everywhere, 銀座 only in the encyclopedic 大辞林
        return v.free < 3
    sen = e['s'][0]
    if sen['misc'] & NAME_MISC or 'n-pr' in sen['pos']:
        return v.free < 3
    g = re.sub(r'^\([^)]*\) ', '', sen['gloss'][0]) if sen['gloss'] else ''
    if not g[:1].isupper():
        return False
    if NOT_NAME.search(g):
        return False
    if g.isupper() and len(g) > 1:              # LOL, NEET
        return False
    if v.free >= 3:                             # an ordinary headword: 昭和, 国連, 孟子 is not (大辞林 only)
        return False
    if PLACE_GLOSS.search(g):
        return True
    if len(forms[0]) == 1 and is_kanji(forms[0]):
        return True
    secs = [q['pos'] for f in forms for q in jaw.get(f, [])]
    if 'name' in secs:
        return True
    syn = [y for f in forms for y in wn['sense'].get(f, {})]
    if syn and all(y in wn['inst'] for y in syn):
        return True
    return False


GRAMMAR = {'prt', 'aux', 'cop', 'aux-v', 'aux-adj'}


def eligible(e, forms, d, bases, v):
    """Reason for leaving an entry out, or None."""
    jaw, wn, w = d['jaw'], d['wn'], forms[0]
    sen = [s for s in e['s'] if not (s['misc'] & OLD)]
    pri = entry_flags(e)
    if not sen or v.any >= 2 and v.old + v.poetic >= v.any and not pri & PRI1:
        return 'old'
    listed = v.free >= 3 or v.free == 2 and (v.mark or 1 <= v.rg <= 6)    # a word of its own in the dictionaries
    first = set(sen[0]['pos'])
    ok = [s for s in sen if any(p in CONTENT or p.startswith('v5') or p in ('v1', 'v1-s', 'exp') for p in s['pos'])]
    if first & GRAMMAR or not ok and not first & AFFIX:
        if not (listed and ok) and 'num' not in first:
            return 'function'
    if (not ok or first <= AFFIX | {'num', 'unc', 'n-pr'} or sen[0]['pos'][0] in AFFIX) and not listed:
        return 'affix'
    if w in GRAMMAR_DROP:
        return 'function'
    if first == {'exp'} and re.match('[にとをのがではも]', w) and all_kana(w[:2]) and v.free < 2 and not 1 <= v.rg <= 6:
        return 'function'
    if all(s['misc'] & {'rare', 'dated'} for s in sen) and not pri and v.free < 2:
        return 'old'
    if all(s['dial'] for s in sen) and v.free < 3:            # しんどい is known everywhere
        return 'dialect'
    if all(s['misc'] & {'net-sl', 'm-sl'} for s in sen) and v.free < 2:
        return 'netslang'
    if all(s['misc'] & {'vulg', 'X'} for s in sen):
        return 'vulgar'
    if SEXUAL.search(' ; '.join(sen[0]['gloss'][:3])) and not (pri & {'ichi1', 'news1'}):
        return 'vulgar'
    if is_name(e, forms, jaw, wn, v):
        return 'name'
    if inflecting_pos(e) == 'v1' and w not in ('できる', '出来る') and v.free < 3 and \
            any(re.match(r'(to be (able|possible) to|can )', x) for x in sen[0]['gloss'][:3]):
        for f in forms:
            if f[-2:] == 'れる' and f[:-2] + 'る' in bases:
                return 'potential'
        for f in forms:
            if f[-1:] == 'る' and any(f[:-2] + u in bases for u, row in GODAN.items() if row[5] == f[-2:-1]):
                return 'potential'
    return None


def pos_label(e):
    order = []
    for s in e['s']:
        if s['misc'] & OLD:
            continue
        for p in s['pos']:
            if p not in order:
                order.append(p)
    p = order[0] if order else 'n'
    for q in order:                               # the first content label wins
        if q not in AFFIX and q not in ('exp', 'num', 'vt', 'vi'):
            p = q
            break
    if p.startswith('v') and p not in ('vs', 'vt', 'vi'):
        return '動詞'
    if p in ('adj-i', 'adj-ix'):
        return '形容詞'
    if p in ('n', 'adj-no', 'n-t', 'n-adv', 'vs', 'adj-f'):
        if 'adj-na' in order[:3]:
            return '名詞・形容動詞'
        return '名詞・する動詞' if 'vs' in order else '名詞'
    return {'adj-na': '形容動詞', 'adj-t': '形容動詞', 'adv': '副詞', 'adv-to': '副詞', 'int': '感動詞',
            'conj': '接続詞', 'pn': '代名詞', 'adj-pn': '連体詞', 'exp': '表現'}.get(p, '名詞')


AFFIX_SHARE = 0.3
MOSTLY_BOUND = set('者的日月年分時')      # 学者, 三日, 五月: read しゃ, てき, か, がつ there
NAME_SHARE = 0.15


# Sexual words, picked by eye from the pool (not complete), so the app can leave them out.
ADULT = set('''おっぱい セックス 巨乳 爆乳 レイプ 童貞 性欲 痴漢 痴女 売春 売春婦 娼婦 遊女 強姦 輪姦 相姦 コンドーム パンティ 淫乱 淫ら 淫行 卑猥
アナル わいせつ 発情 エロゲ エロス エロティック スケベ 性器 性愛 性感 性交 性病 欲情 援交 援助交際 ショタ ロリ 愛撫 婦女暴行 人妻 乳首 裸体 ヌード 全裸 喘ぎ 喘ぐ
バイブ ノンケ 変態 風俗 混浴 緊縛 媚薬 悶える 性的 肉欲 情事 デカパイ 処女 強制わいせつ 猥褻 陰部 陰毛 秘部'''.split())


class Item:
    __slots__ = ('e', 'seq', 'w', 'r', 'rs', 'hr', 'L', 'Lw', 'est', 'forms', 'pri', 'kana', 'segs', 'comps', 'origin',
                 'acost', 'defs', 'b', 'bs', 'lv', 'why', 'syn', 'shared', 'feat', 'gs')

    def __init__(self, **kw):
        for k in self.__slots__:
            setattr(self, k, None)
        for k, v in kw.items():
            setattr(self, k, v)


def reading_of(e, w):
    """(main reading, other readings) for written form w of entry e."""
    if all_kana(w):
        return w, []
    rs = main_readings(e, w)
    if w in READING:
        rs = [(READING[w], set())] + rs
    if not rs:
        return None, []
    # a form such as お母さん or 消しゴム carries its own kana
    out = []
    for reb, _ in rs:
        if hira(reb) not in [hira(x) for x in out]:
            out.append(reb)
    return out[0], out[1:]


def doubled(s):
    return any(a == b and is_kanji(a) and a != '々' for a, b in zip(s, s[1:]))


def print_only(s):
    """剝離, 頰, 𠮟る: characters outside JIS X 0208. Dictionaries print them, but
    people type 剥離, 頬, 叱る."""
    try:
        s.replace('〜', '').encode('euc_jp')
    except UnicodeEncodeError:
        return True
    return any(b'\x8f' in c.encode('euc_jp') for c in s)      # three-byte codes are JIS X 0212


def pick_form(e, L, v, shares):
    """The spelling people actually use, from raw token counts.

    First the kanji (始め or 初め) by count, then the okurigana (取り付け or 取付):
    there the spelling that the dictionaries print first may be up to 2.5 times
    rarer and still win, because 申込 owes its count to 申込書. Kana or kanji is
    decided by the counts, with a small bonus for kanji if the dictionaries use it."""
    kf = {k[0]: k[1] for k in e['k']}
    rf = {r[0]: r for r in e['r']}
    votes = max(1, sum(v.form.values()))
    best = {}
    for s, x in L.items():
        if len(s) == 1 and is_kana(s):
            continue
        inf = kf.get(s, rf[s][1] if s in rf else set())
        if inf & {'sK', 'sk', 'iK', 'ik', 'io'}:
            x = x * 0.02
        elif inf & BAD_FORM:
            x = x * 0.5
        if doubled(s) or print_only(s):
            x = x * 0.1
        best[s] = x
    if not best:
        return None
    group = collections.defaultdict(list)
    for s in best:
        if s in kf:
            group[''.join(c for c in s if is_kanji(c)) or s].append(s)
    forms, rank = {}, {}
    for g in group.values():
        s = max(g, key=lambda s: (best[s] * (1 + 1.5 * v.form[s] / votes), -len(s), s))
        forms[s] = max(best[x] for x in g)
        # lone kanji: 希 owes its count to names, 稀 stands alone
        if len(s) == 1 and inflecting_pos(e) is None:
            top = max((x for x in forms if len(x) == 1), key=lambda x: shares.get(x, (0, 0))[1])
            sh, n = shares.get(s, (0.33, 0))
            rank[s] = forms[s] * (sh if n >= 30 else min(sh, shares.get(top, (0.33, 0))[0]))
        else:
            rank[s] = forms[s]
        if votes >= 3 and not any(v.form[x] for x in g):
            rank[s] *= 0.8
    rest = {s: x * (0.7 if v.kana <= -2 else 1) for s, x in best.items() if s not in kf}
    if forms:
        s = max(rank, key=lambda s: (rank[s], -len(s), s))
        rest[s] = forms[s]
    return max(rest, key=lambda s: (rest[s], -len(s), s))


def person_names():
    """Spellings that JMnedict lists as a surname or a given name."""
    db = sqlite3.connect('file:%s?mode=ro&immutable=1' % SRC['jmnedict'], uri=True)
    out = {w for w, t in db.execute('select expression, tags from terms') if {'surname', 'given', 'fem', 'masc'} & set(t.split())}
    db.close()
    return out


def share_stem_nouns(d, comps, stems, log):
    """Split the token of 思い, 示し between the noun and the verb by what follows it in text."""
    wf, entries = d['wf'], d['jm']
    noun, verb, other = collections.defaultdict(list), collections.defaultdict(list), set()
    for c in comps:
        if c['pos'] is None and c['k'] == 'k' and c['s'] in stems and c['L'] > 0:
            if {'adj-na', 'adv', 'int', 'exp'} & {p for x in entries[c['e']]['s'] for p in x['pos']}:
                other.add(c['s'])                 # 好き な, 続いて: not told apart by を and が
            noun[c['s']].append(c)
        elif c['pos'] and c['pos'][0] == 'v':
            for t in c['sup']:
                if t in stems:
                    verb[t].append(c)
    plain = {c['s'] for c in comps if c['pos'] is None and c['k'] == 'k' and c['L'] * 1e9 > 10 ** 3.8 and len(c['s']) == 2
             and all(is_kanji(x) for x in c['s']) and entries[c['e']]['s'][0]['pos'] == ['n']} - stems
    mixed = {t for t in noun if t not in other and verb[t]}
    pure = {t for t in verb if t not in noun and wf.get(t, 0) * 1e9 > 10 ** 3.8 and has_kanji(t)}
    got, log['noun_base'] = noun_shares(mixed, plain, pure, [d['texts'][k] for k in ('tatoeba', 'sk', 'sm', 'mk', 'rg', 'dj')])
    for t in mixed:
        sh, n = got[t]
        vs = [c for c in verb[t] if c.get('got', {}).get(t, 0) > 0]
        tot = sum(c['got'][t] for c in vs)
        if n < 8 or not tot:
            continue
        old = sum(c['L'] for c in noun[t])
        new = sh * wf[t]
        for c in noun[t]:
            c['L'] *= new / old
        for c in vs:
            c['L'] = max(0.0, c['L'] - (new - old) * c['got'][t] / tot)


def choose(d, log):
    entries, wf, ev = d['jm'], d['wf'], d['ev']
    fixed, stay = dict(x.split('|') for x in SPELLING.split()), set(KEEP.split())
    comps, prof = allocate(entries, wf, ev)
    raw = collections.defaultdict(dict)               # before bound uses and verb stems are taken off
    for c in comps:
        raw[c['e']][c['s']] = raw[c['e']].get(c['s'], 0) + c['L']
    stems = verb_stems(entries, ev)
    share_stem_nouns(d, comps, stems, log)
    shares = free_shares([d['texts'][k] for k in ('tatoeba', 'sk', 'sm', 'mk', 'dj')], wf)
    d['shares1'] = shares
    byE = collections.defaultdict(dict)
    how = collections.defaultdict(dict)
    usual = {}
    for c in comps:
        if len(c['s']) == 1 and c['k'] == 'k' and wf.get(c['s'], 0) > wf.get(usual.get(c['e']), 0):
            usual[c['e']] = c['s']
    for c in comps:
        L = c['L']
        if len(c['s']) == 1 and c['k'] == 'k' and c['pos'] is None:
            # 会, 県, 的: many tokens are bound uses inside names and compounds
            L *= min(shares.get(x, (0.33, 0))[0] for x in (c['s'], usual[c['e']]))
        byE[c['e']][c['s']] = byE[c['e']].get(c['s'], 0) + L
        if c['how']:
            how[c['e']][c['s']] = c['how']
    bases, orders = set(), set()
    for e in entries:
        ip = inflecting_pos(e)
        if ip and ip.startswith('v') and entry_flags(e):
            for f in [k[0] for k in e['k']] + [r[0] for r in e['r']]:
                orders.update(t for role, t in conjugate(f, ip) or [] if role in ('cond', 'imp') and len(t) > 1)
        if ip and ip.startswith('v'):
            bases.update(k[0] for k in e['k'])
            bases.update(r[0] for r in e['r'])
    items, dropped = [], collections.Counter()
    dropped_list = collections.defaultdict(list)

    def drop(why, L, w, e):
        dropped[why] += 1
        dropped_list[why].append((L, w, e['seq']))

    todo, spelt = [], set()
    for ei, e in enumerate(entries):
        v, pri = ev[ei], entry_flags(e)
        L = {s: x for s, x in byE.get(ei, {}).items() if len(s) > 1 or not is_kana(s)}
        tot = sum(L.values())
        if tot * 1e9 < 10 ** 1.0 and not (v.free >= 2 or v.mark >= 2 or 1 <= v.rg <= 6 or pri & (PRI1 | PRI2) or place_kind(e)):
            continue
        todo.append((ei, L, tot))
        if tot * 1e9 < 10 ** 3.7 and any(f[0] not in wf for f in e['k'] + e['r']):
            spelt.update(f[0] for f in e['k'] + e['r'] if len(f[0]) > 1)
    crowd = kana_crowd(entries, ev)
    seen = count_in_text(spelt, '\n'.join(d['texts'][k] for k in ('tatoeba', 'sk', 'sm', 'mk', 'rg', 'dj')) + d['text'])
    for k, (sh, n) in shares.items():
        seen[k] = round(sh * n)                       # lone kanji: only where they stand alone
    for ei, L, tot in todo:
        e, v = entries[ei], ev[ei]
        pri = entry_flags(e)
        guess = tot * 1e9 < 10 ** 1.3
        u = usual_form(e, v, seen, crowd)
        if not guess and tot * 1e9 < 10 ** 2.3 and not inflecting_pos(e):
            # イヤホーン is a token, イヤホン is always cut up: the counts miss the usual spelling
            guess = bool(u) and u not in wf and seen[u] > 3 + sum(seen[f] for f in L if how[ei].get(f) != 'no')
        cand = {s: raw[ei][s] for s, x in L.items() if how[ei].get(s) != 'no' and x > 0}
        w = u if guess else pick_form(e, cand or {s: raw[ei][s] for s in L}, v, shares)
        w = fixed.get(e['seq'], w)
        if not w:
            continue
        forms = [w] + [k[0] for k in e['k'] if k[0] != w] + [r[0] for r in e['r'] if r[0] != w]
        why = eligible(e, forms, d, bases, v)
        if e['seq'] + '|' + w in stay:
            why = None
        if w in BASIC_NUMBERS and hira(e['r'][0][0]) and any(hira(r[0]) == BASIC_NUMBERS[w] for r in e['r']) and 'num' in e['s'][0]['pos']:
            why = None
        if not why and e['s'][0]['pos'][0] in ('int', 'exp') and w in orders and v.free < 2:
            why = 'imperative'                    # 頑張れ, 帰れ
        if why:
            drop(why, tot, w, e)
            continue
        items.append(Item(e=ei, seq=e['seq'], w=w, L=0.0 if guess else tot, Lw={} if guess else dict(L), est=guess, forms=forms, pri=pri))
    items = one_per_form(items, entries, ev, how, raw, shares, crowd, drop)
    best = {}
    for it in items:
        k = place_kind(entries[it.e])
        if k and k[0] == 'country' and '・' not in it.w and (k not in best or (it.L, -int(it.seq)) > (best[k].L, -int(best[k].seq))):
            best[k] = it
    chief = {id(it) for it in best.values()}
    keep = []
    for it in items:
        k, v = place_kind(entries[it.e]), ev[it.e]
        if k:
            it.why = 'country' if id(it) in chief else None
            ok = id(it) in chief or v.free >= 3 or k[0] == 'region' and it.L * 1e9 >= 10 ** 2.4 or \
                k[0] == 'language' and it.w.endswith('語') and v.free and it.L * 1e9 >= 10 ** 1.9
            if not ok and not (it.est and v.free and k[0] != 'country'):
                drop('name', it.L, it.w, entries[it.e])
                continue
        keep.append(it)
    items = keep
    for it in items:
        it.r, it.rs = reading_of(entries[it.e], it.w)
        if it.hr is None:
            it.hr = []
    items = [it for it in items if it.r]
    estimate(d, items, log)
    log['profiles'] = prof
    out = []
    for it in items:
        w, v = it.w, ev[it.e]
        if len(w) == 1 and not is_kanji(w):
            drop('single kana', it.L, w, entries[it.e])
        elif not all(is_kanji(c) or is_kana(c) for c in w) or '・' in w:
            drop('symbols', it.L, w, entries[it.e])
        elif NUMBER_WORD.match(w) and w not in NUMBER_KEEP and w not in BASIC_NUMBERS and v.free < 3:
            drop('number', it.L, w, entries[it.e])
        elif bound_single(it, v, shares, entries, d['kd']):
            drop('bound kanji', it.L, w, entries[it.e])
        else:
            out.append(it)
    log['dropped'] = dict(dropped)
    log['dropped_list'] = {k: sorted(v, reverse=True) for k, v in dropped_list.items()}
    return out, comps


# Decisions about single words of the first list (version 1, 22,000 words), so that
# ids already used in other data stay valid. SPELLING: both spellings are usual, and
# the first list had this one. KEEP: a real word that the rules would leave out or
# that falls just below the cut. Both were read by eye.
SPELLING = '''
1195960|すぎ 1246850|クマ 1592380|蔵 1177390|猿 1588500|売上 1365330|親父 1171680|羽 1597030|絶つ 1351830|ゾウ 1604730|苗字 1011770|ボケ
1216410|まるごと 1599780|臭う 1577310|火傷 1427010|猪 1303200|山羊 1280840|搾り 1492440|不細工 1567630|もめる 1565440|嗚呼 2087950|わあ
1471740|馬鹿馬鹿しい 1578350|見栄 1588680|叡智 1110420|フォア 1592590|けし 1552690|留め 2701220|モロ 1303720|サンゴ礁 2068450|撹乱 1315710|持ってくる
1559990|櫓 1598310|テコ 1361180|ふりかける 1231640|ごぼう 1002960|かみさん 1254560|穴子 1529700|いちじく 1703280|ざくろ 1150140|憐れむ 1190730|可愛がる
1172530|厩 1576300|イチモツ 1601340|晩御飯 1590830|代わる代わる 1298460|サクランボ 1615620|カタギ 1610030|ずる賢い 1003190|がっくり 1172670|運良く
1402640|送り仮名 1605780|ゆりかご 1586330|朝ごはん 1595450|上々 1596810|高々 1597710|直感的 2873098|パクリ 1238600|響き渡る 1062250|ショーウィンドウ
1835300|探し物 1632330|にゃー 2408310|お小遣い
1411550|鯛 1394780|真っ当 1601920|一重 2872185|そこひ 2526030|まにまに 2261500|叔母さん 2248290|スゲ 1550760|里 1031600|オーケー 1270220|おかげさまで
'''
KEEP = '''
2709780|ガチャ 2404900|じいちゃん 2834811|メンヘラ 1950070|でっち上げ 2014870|ウイグル 2740470|ネトウヨ 2249830|カードゲーム 2170870|どこにも 2330510|ポータル
1196570|にわかに 1028180|エクソシスト 1985390|あいつら 1018420|アボリジニ 2223740|コーヒーカップ 2025400|またね 1092530|ネアンデルタール 1147570|ロッカールーム
2408310|お小遣い 2826458|バディ 2252390|トレジャー 1648280|カイザー 1077220|ダンク 1632330|にゃー 1099140|バッチ 1510690|変わった 1218770|喜んで
1188680|何気なく 1541010|ありふれた 1386730|絶え間なく 1952440|書き直し 2034450|わが子 1002390|お大事に 2832320|ハリウッド 2851130|秋冬 2855337|硝子
1066590|ジンギスカン 1919870|アクア 1369620|仁 1580550|信 1539650|勇 1549460|利 1561920|和 1449610|糖 1205270|格 1247490|群 1514300|歩
1956440|将 1252050|計 1297240|作 1346570|商 1376590|正 1346260|匠 1297170|肴 2127390|構造物 2383820|標準的 1328200|手渡し 1882980|商品名
1339740|出直し 2100780|電気通信 1388190|先天性 1185740|下側 1513810|保証金 1451600|動脈硬化 1059070|シーア派 1094680|ハーバー 2132850|電子部品
1171060|右下 1595450|上々 1300850|三女 1779340|突き出し 1745860|有機化合物 1948900|錬金術師 1121610|ペン先 2149190|洗浄剤 1161910|一局 1547160|養子縁組
2643770|精神科医 1372200|水溶性 2134050|捜査官 1421220|地震学 1215980|関節炎 1222280|気象学 1982670|気持ち悪い 1916230|臨床医 1596810|高々
2383970|表計算 1610470|手際よく 1958410|情報学 1678520|後天性 1442950|電解質 1972290|陰イオン 2144400|衣料品 1670050|血液検査 1609680|禁欲的
1597710|直感的 2134840|幼少期 2873098|パクリ 1640860|毎分 1575810|悪名高い 1238600|響き渡る 1630670|血糖値 1997990|大量殺人 1765330|神経学
1692720|投票箱 1437550|適齢期 1489290|漂白剤 1219630|寄り集まる 1591750|切り上げ 2146780|競争入札 1938910|心拍数 1155720|依頼者 1282250|講演会
1585190|療養所 1424180|中古品 1796770|薬理学 1751170|精神安定剤 1111950|フリゲート 2142820|ノンアルコール 2052500|誹謗中傷 1227750|休憩所 1381890|静止画
1952630|消し去る 1062250|ショーウィンドウ 1630790|県外 1040100|ガスタービン 1084470|トークショー 1613220|ロケット弾 2508400|メモ帳 1610140|蕎麦屋
1173440|営業マン 2151660|疑問点 1135020|モダンダンス 1074160|スワヒリ語 2222150|歯科衛生士 2178430|路線図 1487810|筆記試験 1943640|登録者 1611630|末期的
1628360|援助交際 1835300|探し物 1911300|蒸し 1630880|見立て 2029860|意思疎通 1341710|準備金 1792320|南極点 1612510|引き締め 1280480|皇太子妃
1200850|改札口 1149290|ワンルームマンション 2146500|嫌悪感 1159490|遺伝学 1171140|右上 1528600|民営化 1691330|独占的 2151770|開発者 1576940|下唇
1658770|写真集 1233640|供給源 1639030|予定表 2069030|いつも通り 1467060|尿酸 1011940|ぽかん 1831590|経験的 1355700|剰余金 1753030|売上金 1172670|運良く
1195680|菓子屋 1477980|髪飾り 1735230|敵機 1225220|技術力 1827810|複写機 1570260|筐体 1950190|引き延ばし 1689630|配り物 1594685|遮断器
1466140|入国管理局 1068120|スキンケア 1244140|区議 1614220|管区気象台 2000350|婦女暴行 1025120|ウィジェット 1119950|ベリーダンス
1576390|かくれんぼ 1269350|後で 2005870|もう少し 1031600|オーケー 1270220|おかげさまで
'''


def bound_single(it, v, shares, entries, kd):
    """Is this lone kanji only a piece of other words (員, 系, 的 てき)?

    It is a word when the dictionaries list it as a free word (not as an affix) and
    one more sign agrees: a mark as basic word, a native reading (艶 つや), an entry
    in the school dictionary (菌, 寮), or that it often stands alone in text."""
    w = it.w
    if len(w) != 1 or not is_kanji(w) or w in BASIC_NUMBERS or it.seq + '|' + w in KEEP:
        return False
    first = entries[it.e]['s'][0]['pos'][0]
    share, n = shares.get(w, (0.33, 0))
    basic = v.mark >= 2 or 1 <= v.rg <= 6
    if basic and v.free >= 3 or basic and v.free >= 2 and first not in AFFIX and 'ichi1' in it.pri:
        return False
    if v.free < 3:
        return True
    kun = {hira(k.replace('-', '').replace('.', '')) for k in kd.get(w, {'kun': []})['kun']}
    if hira(it.r) in kun:
        return False
    if v.rg or v.mark:
        return share < 0.08
    return n < 20 or share < 0.25


def usual_form(e, v, seen, crowd):
    """The usual spelling of a word that the tokeniser never leaves whole: by how
    often each spelling occurs in running text, with JMdict's first spelling and
    the one that the dictionaries print first as the tie-breakers."""
    kf = [k[0] for k in e['k'] if not k[1] & BAD_FORM] or [k[0] for k in e['k'] if not k[1] & {'sK', 'iK'}]
    kf = [f for f in kf if not doubled(f) and not print_only(f)] or kf      # 別々, not 別別; 叱咤, not 𠮟咤
    rr = main_readings(e, None)
    kana = rr[0][0] if rr else None
    if not kf:
        return max((r for r, _ in rr), key=lambda r: (seen[r] * 0.9, r == kana)) if rr else None
    votes = max(1, sum(v.form.values()))
    alls = [k[0] for k in e['k']] + [r[0] for r in e['r']]
    seen = {f: max(0, seen[f] - sum(seen[g] * g.count(f) for g in alls if g != f and f in g)) for f in alls}   # ごちゃ in ごちゃごちゃ
    score = {f: (seen[f] + (2 if f == kf[0] else 0)) * (1 + 1.5 * v.form[f] / votes) for f in kf}
    best = max(kf, key=lambda f: (score[f], -kf.index(f)))
    if not kana:
        return best
    if any('uk' in s['misc'] for s in e['s'][:1]) or all(k[1] & BAD_FORM for k in e['k']):
        return best if seen[best] > 3 * seen[kana] + 5 else kana
    if v.kana >= 0 and crowd[hira(kana)] <= 1 and len(kana) >= 4 and seen[kana] >= 10 and seen[kana] > 2.5 * sum(seen[f] for f in kf):
        return kana
    return best


def one_per_form(items, entries, ev, how, raw, shares, crowd, drop):
    """One item per written form. Among homographs the most used wins; a loser may
    live on under another spelling of its own (辛い is からい, つらい stays in kana)."""

    def move(it, w):
        """Give the loser of the spelling w another spelling; False when it has none."""
        e, v = entries[it.e], ev[it.e]
        lost[id(it)].add(w)                       # a spelling lost once is not tried again
        if not it.est:
            rest = {s: x for s, x in it.Lw.items() if s not in lost[id(it)] and how[it.e].get(s) != 'no'}
            w2 = pick_form(e, {s: raw[it.e][s] for s in rest}, v, shares) if rest else None
            own = rest[w2] * 1e9 if w2 else 0
            if (own >= 10 ** 2.5 or own >= 10 ** 1.8 and v.free >= 3 and (v.form[w2] or not has_kanji(w2))) and \
                    w2 not in GRAMMAR_DROP and not (is_kata(w[0]) and is_kata(w2[0])):        # ライター is no ライタ
                it.Lw = {s: x for s, x in it.Lw.items() if s != w}
                it.L = sum(it.Lw.values())
                it.w = w2
                return True
        if v.mark >= 2 or 1 <= v.rg <= 6 or v.free >= 4 and v.kana > 0:
            uk = any('uk' in x['misc'] for x in e['s'][:1])
            other = [] if uk else [k[0] for k in e['k'] if k[0] not in lost[id(it)] and v.form[k[0]] and not k[1] & BAD_FORM and
                                   not print_only(k[0]) and not doubled(k[0])]
            kana = [x for x, _ in main_readings(e, None)[:1] if len(x) > 2 and x not in lost[id(it)] and crowd[hira(x)] <= 1 and x not in FRAGMENT]
            if other or kana:                     # 窪む beside 凹む (へこむ), じきに beside 直に (じかに)
                it.w = (kana + other if v.kana > 0 else other + kana)[0]
                it.L, it.Lw, it.est = 0.0, {}, True          # its count was that of the lost spelling
                return True
        return False

    lost = collections.defaultdict(set)
    changed, rounds = True, 0
    while changed and rounds < 9:
        changed = False
        rounds += 1
        group = collections.OrderedDict()
        for it in items:
            group.setdefault(it.w, []).append(it)
        items = []
        for w, g in group.items():
            want = HOMOGRAPH.get(w)
            read = {id(it): hira(reading_of(entries[it.e], w)[0] or '') for it in g}
            if WINNER.get(w) == '-' or want == '-':
                for it in g:
                    drop('form', it.L, w, entries[it.e])
                continue
            pick = [it for it in g if it.seq == WINNER[w]] if w in WINNER else [it for it in g if read[id(it)] == want] if want else g
            if not pick:
                # 貴方 is あなた, a word shown in kana here; it is not a card for きほう
                for it in g:
                    if move(it, w):
                        items.append(it)
                        changed = True
                    else:
                        drop('form', it.L, w, entries[it.e])
                continue
            if len(g) == 1:
                items.append(g[0])
                continue

            def key(it):
                e, v = entries[it.e], ev[it.e]
                whole = e['s'][0]['pos'][0] not in AFFIX           # 人 is ひと, not the counter にん
                f = next((x for x in list(e['k']) + list(e['r']) if x[0] == w), None)
                score = math.log10(it.Lw.get(w, 0) * 1e9 + 0.1) + 0.8 * priority_weight(f[2] if f else set())
                score += 0.15 * v.mark + 0.15 * v.free + (0.3 if 1 <= v.rg <= 6 else 0) + 0.05 * len(it.pri)
                if f and f[1] & BAD_FORM or has_kanji(w) and any('uk' in x['misc'] for x in e['s'][:1]):
                    score -= 1.0                                   # 経緯 is けいい; いきさつ is written in kana
                return (whole, round(score, 3), -int(it.seq))
            win = max(pick, key=key)
            wr, wrs = reading_of(entries[win.e], w)
            known = {hira(x) for x in [wr] + wrs if x}
            win.hr = win.hr or []
            for it in sorted((x for x in g if x is not win), key=key, reverse=True):
                r, v = read[id(it)], ev[it.e]
                if r and r not in known and (it.pri or v.free >= 3) and \
                        (it.Lw.get(w, 0) >= 0.2 * win.Lw.get(w, 0) or v.mark >= 2 or 1 <= v.rg <= 6):
                    win.hr.append(r)
                    known.add(r)
                if not it.est:
                    moved = 0.85 * it.Lw.get(w, 0)
                    win.L += moved
                    win.Lw[w] = win.Lw.get(w, 0) + moved
                    win.shared = True
                if move(it, w):
                    items.append(it)
                    changed = True
                else:
                    drop('homograph', it.L, w + '=' + r, entries[it.e])
            items.append(win)
    # 眼鏡 is めがね, a word shown in kana here; the rare がんきょう must not take its place
    owner = collections.defaultdict(list)
    for it in items:
        if 'ichi1' in it.pri or ev[it.e].mark >= 2:
            for k in entries[it.e]['k']:
                if not k[1] & BAD_FORM:
                    owner[k[0]].append(it)
    keep = []
    for it in items:
        v = ev[it.e]
        o = [x for x in owner.get(it.w, []) if x is not it and x.w != it.w]
        if o and not ('ichi1' in it.pri or v.mark >= 2 or 1 <= v.rg <= 6) and it.w not in HOMOGRAPH:
            x = it.Lw.get(it.w, 0)
            o[0].L += x
            o[0].Lw[it.w] = o[0].Lw.get(it.w, 0) + x
            w2 = pick_form(entries[o[0].e], {s: raw[o[0].e].get(s, y) for s, y in o[0].Lw.items() if how[o[0].e].get(s) != 'no'}, ev[o[0].e], shares)
            drop('homograph', it.L, it.w + '=' + (reading_of(entries[it.e], it.w)[0] or ''), entries[it.e])
            if w2 == it.w and not o[0].est:
                o[0].w = w2
        else:
            keep.append(it)
    return keep


def segment(s, wf, maxlen=8, skip=()):
    """Most probable split of s into wordfreq tokens (unigram Viterbi)."""
    n = len(s)
    best = [(0.0, [])] + [None] * n
    for i in range(1, n + 1):
        for j in range(max(0, i - maxlen), i):
            t = s[j:i]
            if best[j] is None or t in skip or t not in wf:
                continue
            c = best[j][0] - math.log(wf[t])
            if best[i] is None or c < best[i][0]:
                best[i] = (c, best[j][1] + [t])
    return best[n][1] if best[n] else None


def joint_freq(toks, wf):
    """wordfreq's own rule for unseen compounds: 1/f = sum of 1/f_i, and a factor
    of 10 for every word boundary that had to be guessed."""
    return 1 / sum(1 / wf[t] for t in toks) / 10 ** (len(toks) - 1)


def count_in_text(words, text):
    """How often each word (2+ characters) occurs in text. A katakana word counts only
    when no katakana touches it (リーム is not in クリーム); after a word that ends in
    kanji no okurigana may follow (出会 is not in 出会い)."""
    want = {w for w in words if len(w) >= 2}
    longer = collections.defaultdict(set)
    for w in want:
        longer[w[:2]].add(len(w))
    kat = {w for w in want if all(is_kata(c) or c == 'ー' for c in w)}
    c = collections.Counter()
    for m in range(len(text) - 1):
        ls = longer.get(text[m:m + 2])
        if ls:
            for k in ls:
                s = text[m:m + k]
                if s in want:
                    nx = text[m + k:m + k + 1]
                    if s in kat:
                        if nx and (is_kata(nx) or nx == 'ー') or m and (is_kata(text[m - 1]) or text[m - 1] == 'ー'):
                            continue
                    elif nx and nx in 'いうえっるれりけきくむめみびべぶつ' and is_kanji(s[-1]):
                        continue
                    c[s] += 1
    return c


def least_squares(rows, ys):
    """Ordinary least squares through the normal equations (few features). The tiny
    ridge only keeps a feature that never varies from making them singular."""
    n = len(rows[0])
    A = [[sum(r[i] * r[j] for r in rows) + (1e-6 * len(rows) if i == j else 0) for j in range(n)] + [sum(r[i] * y for r, y in zip(rows, ys))]
         for i in range(n)]
    for i in range(n):
        p = max(range(i, n), key=lambda k: abs(A[k][i]))
        A[i], A[p] = A[p], A[i]
        for k in range(n):
            if k != i:
                f = A[k][i] / A[i][i]
                A[k] = [a - f * b for a, b in zip(A[k], A[i])]
    w = [A[i][n] / A[i][i] for i in range(n)]
    res = [y - sum(a * b for a, b in zip(w, r)) for r, y in zip(rows, ys)]
    return w, (sum(x * x for x in res) / len(res)) ** .5


EST_SHIFT = 0.15     # guesses are lowered by this many Zipf units


def text_key(w, ip):
    """What to look for in running text: the unchanging part of a predicate."""
    if ip and is_hira(w[-1]):
        k = w[:-2] if w.endswith(('する', 'ずる')) else w[:-1]
        return k if len(k) >= 2 else w
    return w


def estimate(d, items, log):
    """A guessed frequency for words that the tokeniser never leaves whole
    (誕生日 = 誕生 + 日, 役に立つ), and a check on words that are also names.

    Weak signs are combined by least squares, fitted on longer words whose
    frequency is known: how often the word occurs in Tatoeba, in the dictionaries
    and in Wiktionary, its newspaper rank band in JMdict, the frequency of its
    pieces by wordfreq's rule for unseen compounds, and how the dictionaries mark it.
    """
    entries, wf, ev = d['jm'], d['wf'], d['ev']
    nfz = collections.defaultdict(list)
    for it in items:
        nf = [int(p[2:]) for p in it.pri if p.startswith('nf')]
        if nf and not it.est:
            nfz[min(nf)].append(math.log10(it.L * 1e9))
    nfmed = {k: sorted(v)[len(v) // 2] for k, v in nfz.items()}
    keys = {id(it): text_key(it.w, inflecting_pos(entries[it.e])) for it in items}
    want = {k for k in keys.values() if len(k) >= 2}
    tx = d['texts']
    count = [count_in_text(want, t) for t in (tx['tatoeba'], '\n'.join(tx[k] for k in ('sk', 'sm', 'mk', 'rg', 'dj')), d['text'])]

    def feats(it):
        """(group, features). Short words are noisier in raw text, so two kanji, longer
        words, and words with a newspaper rank are fitted apart."""
        w, v, k = it.w, ev[it.e], keys[id(it)]
        nf = [int(p[2:]) for p in it.pri if p.startswith('nf')]
        t = segment(k, wf, skip=(k, w))
        j = math.log10(joint_freq(t, wf) * 1e9) if t and len(t) > 1 else 1.5
        x = [1.0] + [math.log10(c[k] + 0.5) for c in count]
        x += [max(j, 0.0), v.free / 4, 1.0 if v.mark >= 2 or 1 <= v.rg <= 6 else 0.5 if v.rg or v.mark else 0.0,
              1.0 if all_kana(w) and is_kata(w[0]) else 0.0]
        short = 'short' if len(k) == 2 else 'long'
        return (short + ' nf', x + [nfmed.get(min(nf), 2.6)]) if nf else (short, x)

    names = person_names()
    fits, data = {}, collections.defaultdict(lambda: ([], []))
    for it in items:
        if it.est or it.L * 1e9 < 10 ** 1.3 or it.w in names or len(keys[id(it)]) < 2 or it.shared or \
                not (has_kanji(it.w) or is_kata(it.w[0]) and len(it.w) >= 5):
            continue
        g, x = feats(it)
        y = math.log10(it.L * 1e9)
        for h in {g, g.split()[0]}:
            data[h][0].append(x[:8] if h == g.split()[0] else x)
            data[h][1].append(y)
    log['est_fit'] = {}
    for g, (rows, ys) in sorted(data.items()):
        fits[g], sd = least_squares(rows, ys)
        err = []                                    # honest error: fit on nine tenths, look at the tenth
        for f in range(10):
            w1, _ = least_squares([r for i, r in enumerate(rows) if i % 10 != f], [y for i, y in enumerate(ys) if i % 10 != f])
            err += [y - sum(a * b for a, b in zip(w1, r)) for i, (r, y) in enumerate(zip(rows, ys)) if i % 10 == f]
        log['est_fit'][g] = dict(n=len(rows), weights=[round(x, 3) for x in fits[g]], sd=round((sum(x * x for x in err) / len(err)) ** .5, 3),
                                 sd_y=round((sum(y * y for y in ys) / len(ys) - (sum(ys) / len(ys)) ** 2) ** .5, 3))

    def guess(it):
        g, x = feats(it)
        return sum(a * b for a, b in zip(fits[g], x))

    capped = []
    for it in items:
        it.gs = guess(it)
        if it.est:
            z = max(0.8, min(it.gs - EST_SHIFT, 5.0))
            if all(is_hira(c) or c == 'ー' for c in it.w):
                # substring counts of plain hiragana also hit other words and endings
                z = min(z, 3.3 if ev[it.e].mark >= 2 or 1 <= ev[it.e].rg <= 6 else 2.6)
            it.L = 10 ** z / 1e9
            it.Lw = {it.w: it.L}
            continue
        short = len(it.w) <= 3 and all(is_kata(c) or c == 'ー' for c in it.w) and ev[it.e].mark < 2 and not 1 <= ev[it.e].rg <= 6
        if short and math.log10(it.L * 1e9) > it.gs + SHORT_GAP:
            # スカ, ユニ, トー: on the web such a token is often a piece of a title or a name
            k = 10 ** (it.gs + SHORT_GAP) / (it.L * 1e9)
            it.L *= k
            it.Lw = {s: x * k for s, x in it.Lw.items()}
        if it.w in names and len(it.w) >= 2 and it.w not in NAME_KEEP and it.L * 1e9 >= 10 ** 2:
            # 葵, 楓, ジョン: far more frequent on the web than in prose, and a person's name
            z, g = math.log10(it.L * 1e9), it.gs
            if z > g + NAME_GAP:
                k = 10 ** (g + NAME_GAP - z)
                it.L *= k
                it.Lw = {s: x * k for s, x in it.Lw.items()}
                capped.append((round(z, 2), round(g + NAME_GAP, 2), it.w))
    log['also_names'] = sorted(capped, reverse=True)


NAME_GAP = 0.6       # a word that is also a name may exceed its guess by this much
SHORT_GAP = 1.5      # and a katakana word of up to three letters by this much


# --------------------------------------------------------------------------
# definitions

JA_CHAR = re.compile(r'[\u3041-\u3096\u30a1-\u30fa\u3400-\u9fff]')
POINTER_FORM = re.compile(r'^[「『]?([^「」『』、。（）\s]{1,20})[」』]?(?:の|は、?)(?:漢字(?:まじり|混じり|交じり)?表記|異表記|別表記|表記(?:揺|ゆ)れ|表記の一つ|古い表記|'
                          r'かな表記|仮名表記|カタカナ表記|ひらがな表記|異体|異綴|誤り|略式表記|漢字による表記)')
POINTER_SAME = re.compile(r'^[「『]?([^「」『』、。（）\s]{1,20})[」』]?(?:に同じ|と同じ|と同義|に同義|の同義語|を参照|参照|を見よ|の項を|の類義語|のこと)(?:。|$|のこと|で)')
POINTER_ABBR = re.compile(r'^[「『｢]?([^「」『』｢｣、。（）\s]{1,24})[」』｣]?の(?:略|略称|略語|短縮形|省略形|省略|略記)(?:。|$)')
POINTER_VAR = re.compile(r'^[「『]?([^「」『』、。（）\s]{1,20})[」』]?の(?:転|訛り|音便|音変化|変化|古語|古称|俗称|別称|別名|異称|異名|旧称|雅語|雅称|美称|幼児語|口語形|文語形|強調|強調形|くだけた言い方)(?:。|$)')
REJECT = re.compile(r'活用形|(?:連用|未然|仮定|命令|終止|連体|已然)形(?:。|$|、|及び|で)|音写|和文通話表|転写。|名詞\d|^[^。]*(?:助詞|助動詞)。|形態素|接[尾頭][辞語](?:。|$|として|、)|'
                    r'^[^。]{0,12}の表記の|学術的表記|テンプレート|曖昧さ回避|赤リンク|の読み。?$|の複数形|^表記|用いられない語|ウィキペディア|Wikipedia|'
                    r'将棋の手|コンボ。|^同上|^（[^）]*）。?$|^\([^)]*\)。?$')
LABEL_DROP = re.compile(r'^(?:自動詞|他動詞|自|他|自・他|比喩|比喩的|転じて|原義|語義|一般|多義|名詞|動詞|形容詞|形容動詞|副詞|サ変|口語|口語的用法|文語|広義|狭義|'
                        r'本義|本来|転義|他動詞的|自動詞的|多く|ときに|時に|誤用|派生|派生的|俗|俗語|古語|古|現代|程度|状態|場所|時間|空間)$')
READ_HINT = re.compile(r'^[（(]\s*([\u3041-\u3096\u30a1-\u30faー、・,，/／\s〜～-]+?)(?:[ 　]*[:：]?[ 　]*(?:と読む|とも|歴史的[^）)]*|学術的[^）)]*))?[）)]\s*')
OLD_TAGS = {'archaic', 'obsolete', 'historical', 'dated', 'dialectal'}
LOW_TAGS = OLD_TAGS | {'slang', 'vulgar', 'offensive', 'Internet', 'rare', 'humorous', 'abbreviation', 'initialism'}
SKIP_POS = {'name', 'symbol', 'particle', 'prefix', 'affix', 'character', 'unknown', 'num'}
SKIP_TITLE = {'助動詞', '意義', '字義', '接続助詞'}


def tidy(t):
    """Wiki leftovers out, one plain sentence left."""
    t = t.replace('\u3000', ' ').replace('｢', '「').replace('｣', '」')
    t = re.sub(r'\^\([^)]*(?:\([^)]*\))?[^)]*\)', '', t)              # ^([要出典]) and superscripts
    t = re.sub(r'\^\(.*?\)\)?', '', t)
    t = re.sub(r'⁽[^⁾]*⁾', '', t)
    t = re.sub(r'\[[^\]]*(?:世紀|年|要出典|～|from|\d{3})[^\]]*\]', '', t)
    t = re.sub(r'<[^>]{1,40}>', '', t)
    t = re.sub(r'[（(][^（）()]*(?:季語|参照|ウィキペディア|出典)[^（）()]*(?:[（(][^（）()]*[）)][^（）()]*)*[）)]', '', t)
    t = re.sub(r'(?:[春夏秋冬新年]+の季語|[^。]{0,8}は[春夏秋冬]の季語)[。、]?', '', t)
    t = re.sub(r'学名[:：は、]?[^。]*(?:。|$)', '', t)
    t = re.sub(r'(?:類義語|対義語|同義語|反対語|反意語|関連語|例|用例|英|英語|参考|cf\.?)[:：].*$', '', t)
    t = re.sub(r'[（(]\s*(?:英|英語|独|仏|羅|ラテン語)?[:：]?\s*[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9 .,;:\'’/&-]*[）)]', '', t)
    t = re.sub(r'→.*$', '', t)
    if '(' in t and '）' in t or '（' in t and ')' in t:      # （…) with mixed widths
        t = t.replace('(', '（').replace(')', '）')
    if t.count('）') > t.count('（'):
        t = re.sub(r'）(?=。?$)', '', t)
    if re.search(r'[A-Z][a-z]+ [a-z]{3,}', t):               # Prunus mume
        parts = re.findall(r'[^。]*。|[^。]+$', t)
        t = re.sub(r'[、,]?\s*[A-Z][a-z]+ [a-z]{3,}\s*', '', parts[0]) + ''.join(
            x for x in parts[1:] if not re.search(r'[A-Z][a-z]+ [a-z]{3,}', x))
    t = re.sub(r'(?<=。)[^。]{0,12}接続助詞的[^。]*(?:。|、|$)', '', t)
    t = re.sub(r'(?<=。)[^。]*(?:接[尾頭][辞語]|造語成分)[^。]*(?:。|$)', '', t)
    t = re.sub(r'(?<=。)[「『]?[^。「」]{1,16}[」』]?(?:を|も)?参照。?$', '', t)
    t = re.sub(r'^[（(](?:やや|専ら|主に|また)?(?:広義|狭義|本義|原義|転義|広義には|狭義には)[^）)]{0,6}[）)]', '', t)
    t = re.sub(r'^(?:《[^》]*》|［[^］]*］)\s*', '', t)
    t = re.sub(r'\s*\n.*', '', t, flags=re.S)
    t = re.sub(r'(?<=[^\x00-\x7f]) +(?=[^\x00-\x7f])', '', t)
    t = re.sub(r'\s+', ' ', t).strip(' 、・;；:：-―')
    t = re.sub(r'。{2,}', '。', t)
    if re.search(r'(?:^|[^\d])[0-9１-９][.．](?:[のにをとはがも、]|[0-9１-９]|\s)', t):   # "1.の意味": numbering is lost here
        t = ''.join(x for x in re.findall(r'[^。]*。|[^。]+$', t)
                    if not re.search(r'(?:^|[^\d])[0-9１-９][.．](?:[のにをとはがも、]|[0-9１-９]|\s)', x))
    if '語義' in t:                                   # likewise "similar to sense 1"
        parts = re.findall(r'[^。]*。|[^。]+$', t)
        t = parts[0] + ''.join(x for x in parts[1:] if '語義' not in x) if parts else t
    if len(t) > 150:                              # keep whole sentences only
        out = ''
        for x in re.findall(r'[^。]*。|[^。]+$', t):
            if out and len(out) + len(x) > 150:
                break
            out += x
        t = out
    return t


def close(t):
    t = t.strip()
    if not t:
        return t
    return t if t[-1] in '。！？' else t + '。'


def readable(t, word=None, reading=None):
    """Is this a usable Japanese definition?"""
    core = t.rstrip('。')
    if not core or REJECT.search(t):
        return False
    ja = len(JA_CHAR.findall(core))
    latin = len(re.findall(r'[A-Za-z]', core))
    if ja == 0 or latin > 0.25 * ja and latin > 3 or re.search(r'[A-Za-z]{4,} [A-Za-z]{3,}', core):
        return False
    if len(core) > 220:
        return False
    if core.count('「') != core.count('」') or core.count('（') != core.count('）'):
        return False
    if re.search(r'[{}\[\]|<>＜＞_]|https?:|\\', core):
        return False
    bare = re.sub(r'[「」『』（）()、。・\s]', '', core)
    if word and (bare == word or hira(bare) == hira(reading or '')):
        return False
    if re.search(r'(?:^|[^\d])[0-9１-９][.．](?:[のにをとはがも、]|[0-9１-９]|\s)|(?:^|[^\d])[0-9１-９](?:のうち|の意味|を指す)|語義|^[^。]{0,40}(?:を|も)?参照。?$|造語成分', core):
        return False
    if re.fullmatch(r'(?:[^。]{0,6})?(?:感動|嘆息|皮肉|非難|強調|疑問|呼びかけ)(?:、|を表す)?', core):
        return False
    return True


NO_HINTS = (set(), set(), False, '')


class Definer:
    def __init__(self, d, items):
        self.jaw, self.wn, self.entries = d['jaw'], d['wn'], d['jm']
        self.taken = {it.w: it for it in items}
        # how many ordinary entries share each reading (is a kana page safe?)
        self.volume = collections.defaultdict(list)
        for it in items:
            self.volume[hira(it.r), (inflecting_pos(self.entries[it.e]) or '').startswith('v')].append((it.e, it.L))
        self.spelt = collections.defaultdict(set)        # reading -> every kanji spelling
        for e in self.entries:
            for r in e['r']:
                self.spelt[hira(r[0])].update(k[0] for k in e['k'])
        self.rivals = collections.Counter()
        for e in self.entries:
            if entry_flags(e):
                v = (inflecting_pos(e) or '').startswith('v')
                for r in {hira(r[0]) for r in e['r']}:
                    self.rivals[r, v] += 1
        self.stats = collections.Counter()
        self.members = collections.defaultdict(set)      # synset -> its Japanese words
        for w, syns in self.wn['sense'].items():
            if len(w) >= 2:
                for s in syns:
                    self.members[s].add(w)

    # -- Wiktionary ------------------------------------------------------
    def usable(self, sec, word):
        if sec['pos'] in SKIP_POS and sec['pos'] != 'character' or sec['title'] in SKIP_TITLE:
            return sec['pos'] == 'name' and word in NAME_KEEP
        return True

    def kana_sections(self, word, forms_k, verbal, hints):
        """Which sections of a kana page (かわる) belong to our kanji word (変わる)?

        Returns {section index: penalty}. Sections that name our kanji win. Failing
        that, a page with one meaning and no rival word is trusted; with rivals, the
        section must look like the word's WordNet sense or use its kanji.
        """
        secs = [(i, q) for i, q in enumerate(self.jaw.get(word, [])) if self.usable(q, word) and q['pos'] != 'character']
        if verbal and any(q['pos'] == 'verb' for _, q in secs):
            secs = [(i, q) for i, q in secs if q['pos'] == 'verb']
        ours, free = {}, []
        for i, q in secs:
            sk = {x for x in q['kanji'] if has_kanji(x)}
            labels, named_senses = set(), 0
            for x in q['senses']:
                for g in x['g'][:1]:
                    m = re.match(r'^[【（(](?:特に)?「?([^】）)」]{1,16})」?[】）)]', g)
                    ls = {y.strip() for y in re.split(r'[、・,，/／\s]+', m.group(1))} if m else set()
                    ls = {y for y in ls if has_kanji(y) and (y[-1:] == word[-1:] if verbal else y[-1:] == word[-1:] or len(y) == 1)}
                    labels |= ls
                    named_senses += bool(ls)
            if (sk | labels) & forms_k:
                ours[i] = 0.0
            elif not sk and named_senses <= len(q['senses']) / 2:
                free.append((i, q))
        if not ours and free:
            # 今朝は食パンを2枚食べた: the examples write the word in kanji
            stems = {f[:-1] if verbal and is_hira(f[-1]) else f for f in forms_k}
            stems = {x for x in stems if has_kanji(x)}
            for i, q in free:
                n = sum(1 for x in q['senses'] if any(t in x['ex'] for t in stems))
                if n:
                    ours[i] = 0.1
        if ours or not free:
            return ours
        gloss, mates, leads, shown = hints
        shown = shown == word                     # カシ is not the page かし
        rivals = self.rivals[hira(word), verbal]
        if len(free) == 1 and rivals <= 1:
            return {free[0][0]: 0.3}
        if len(free) == 1 and (leads or shown):
            return {free[0][0]: 0.6}              # our word is by far the commonest of its homophones
        own = {c for f in forms_k for c in f if is_kanji(c)}
        scored = []
        for i, q in free:
            best = 0
            for x in q['senses']:
                t = ''.join(x['g'][-1:])
                k = set(re.findall(r'[\u3400-\u9fff\u30a1-\u30fa]', t))
                v = len(k & gloss) / math.sqrt(len(k) * len(gloss)) if k and gloss else 0
                v += (0.5 if k & own else 0) + (0.4 if any(m in t for m in mates) else 0)
                best = max(best, v)
            scored.append((best, -i))
        scored.sort(reverse=True)
        second = scored[1][0] if len(scored) > 1 else 0
        if scored[0][0] >= 0.3 and scored[0][0] > second or scored[0][0] >= 0.12 and scored[0][0] >= 2.5 * second:
            return {-scored[0][1]: 0.4}
        if rivals <= 1:                           # one word, told under several parts of speech
            first = {}
            for i, q in free:
                first.setdefault(q['pos'], i)
            return {i: 0.4 for i in first.values()}
        if shown:                                 # この, これ: the kana word itself is meant
            return {i: 0.6 for i, _ in free}
        self.stats['ambiguous kana page'] += 1
        return {}

    def hints(self, it, limit=3):
        """Kanji of the WordNet glosses and the Japanese synonyms of the word."""
        gloss, mates = set(), set()
        for syn in (it.syn or [])[:limit]:
            gloss |= set(re.findall(r'[\u3400-\u9fff\u30a1-\u30fa]', ' '.join(self.wn['defs'].get(syn, []))))
            mates |= {m for m in self.members[syn] if it.w not in m and has_kanji(m) and m not in it.forms}
        key = hira(it.r), (inflecting_pos(self.entries[it.e]) or '').startswith('v')
        others = [x for e, x in self.volume[key] if e != it.e]
        return gloss - GENERIC, mates, it.L >= 3 * max(others, default=0), '' if has_kanji(it.w) else it.w

    def senses(self, word, forms, reads, reading, verbal, depth=0, named=False, hints=NO_HINTS):
        """Clean senses from one Wiktionary page that belong to this word."""
        out = []
        forms_k = {f for f in forms if has_kanji(f)}
        rset = {hira(x) for x in reads}
        picked = None
        if not has_kanji(word) and forms_k:
            picked = self.kana_sections(word, forms_k, verbal, hints)
            if named:
                picked = {i: v for i, v in picked.items() if v <= 0.1}
        for si, sec in enumerate(self.jaw.get(word, [])):
            if not self.usable(sec, word):
                continue
            tent = 0
            if sec['pos'] == 'character' and (not has_kanji(word) or depth == 0 and any(s['of'] for s in sec['senses'])):
                continue                          # 思う -> おもう is followed by wiktionary()
            if picked is not None:
                if si not in picked:
                    continue
                tent += picked[si]
            elif has_kanji(word):
                sr = {hira(x) for x in sec['read'] if len(word) > 1 or not is_kata(x[:1])}
                if sr and not sr & rset:
                    continue
                if sr and hira(reading) not in sr:
                    tent += 1
                if not sr:
                    tent += 0.5
            elif any(has_kanji(x) for x in sec['kanji']):
                tent += 0.5
            if verbal != (sec['pos'] == 'verb' and 'サ変' not in ' '.join(sec['cats'])):
                tent += 1.0 if verbal else 0.3
            if sec['pos'] in ('suffix', 'counter', 'contraction') or sec['title'] == '造語成分':
                tent += 1.0
            parent = None
            for s in sec['senses']:
                if not s['g']:
                    continue
                if len(s['g']) > 1 and s['g'][0] == parent:
                    continue                      # finer print under a sense already taken
                raw = s['g'][-1] if len(s['g']) > 1 else s['g'][0]
                got = self.sense(raw, word, forms_k, rset, reading, verbal, forms, depth, hints)
                if got is None:
                    continue
                txt, extra = got
                if len(s['g']) == 1:
                    parent = s['g'][0]
                if re.match(r'^(?:平安|鎌倉|室町|江戸|奈良|明治|古代|中世|律令|近世|かつて|昔の|旧)|^.{0,12}(?:律令|朝廷|幕府)', txt):
                    extra += 0.8
                if re.search(r'演目|の曲名|曲の一|落語の|番付|の手筋|和歌で|^（「?[^）]{2,30}の形で）', txt):
                    extra += 0.8
                if sec['pos'] in ('noun', 'adj_noun') and re.fullmatch(r'[^。、]{1,8}の。', txt):
                    extra += 1.7                  # 朝: 「朝廷の。」 is the use inside compounds
                rank = tent + extra + (1.0 if set(s['tags']) & LOW_TAGS else 0) + (0.7 if s['topics'] or s['raw'] else 0)
                if set(s['tags']) & OLD_TAGS:
                    rank += 1.0
                if set(s['tags']) & {'vulgar', 'offensive'} or 'sex' in s['topics']:
                    rank += 2.0
                out.append((rank, txt))
        return out

    def sense(self, raw, word, forms_k, rset, reading, verbal, forms, depth, hints):
        """(clean text, penalty) or None."""
        t = tidy(raw)
        extra = 0
        # 【掛ける】 or (孵る): the sense belongs to one spelling only
        m = re.match(r'^[【［\[（(]([^】］\]）)]{1,24})[】］\]）)]\s*', t)
        if m:
            inner = m.group(1)
            if READ_HINT.match(t):
                hint = {hira(x.strip()) for x in re.split(r'[、・,，/／\s]+', READ_HINT.match(t).group(1)) if x.strip()}
                if has_kanji(word) or t[0] == '【':
                    if not hint & rset:
                        return None
                    t = t[m.end():]
                elif hint & {hira(word)}:
                    t = t[m.end():]
            elif has_kanji(inner) and not has_kanji(word) and re.fullmatch(r'[\u3041-\u3096\u30a1-\u30faー\u3400-\u9fff々、・/／,，\s]+', inner):
                parts = [x.strip() for x in re.split(r'[、・,，/／\s]+', inner) if x.strip()]
                full = {f for f in forms_k}
                stems = {f[:n] for f in full for n in range(1, len(f) + 1)}
                looks = [p for p in parts if p in full or p in stems and len(p) >= 1 and has_kanji(p)]
                if looks:
                    t = t[m.end():]
                elif forms_k and parts and all(p in self.spelt[hira(word)] for p in parts):
                    return None                   # (釜) on the page かま is not 窯
                elif t[0] in '【［[' or any(has_kanji(p) and p[-1:] == word[-1:] and is_hira(p[-1]) for p in parts):
                    return None                   # another word's spelling
                elif LABEL_DROP.match(inner):
                    t = t[m.end():]
            elif LABEL_DROP.match(inner.strip()):
                t = t[m.end():]
        t = t.strip()
        if re.match(r'^(?:語義|上記|前項|前義)', t):
            t2 = re.sub(r'^(?:語義|上記|前項|前義)[\d０-９一二三]*(?:の)?(?:うち|中で)[、,]?', '', t)
            if t2 == t or not t2:
                return None
            t, extra = t2, 0.8
        if re.search(r'(?:語義|名詞)\s*[\d０-９]', t):
            return None
        for pat, kind in ((POINTER_FORM, 'form'), (POINTER_SAME, 'same'), (POINTER_ABBR, 'abbr'), (POINTER_VAR, 'var')):
            m = pat.match(t)
            if not m:
                continue
            target = m.group(1)
            if kind == 'abbr':
                target = re.sub(r'^[^「」]{1,6}(?:では|で|における)(?=.{2})', '', target)
            if target == word:
                return None
            if depth >= 2:
                return None
            if kind == 'same' and 'のこと' in t[:m.end()] and (target not in self.jaw or len(t) > m.end() + 6):
                break
            alias = kind in ('form', 'same') and (hira(target) in rset | {hira(word)} or target in forms)
            same = kind == 'form' or alias
            sub = self.follow(target, reading if same else None, forms if same else [target], verbal, depth + 1, hints)
            if not sub:
                if kind == 'abbr' and len(target) >= 3 and hira(target) != hira(word):
                    return '「%s」を短くした言い方。' % target, 0.8
                self.stats['pointer dropped'] += 1
                return None if kind != 'var' or not readable(t, word, reading) else (close(t), 1.0)
            self.stats['pointer resolved'] += 1
            if kind == 'form' or alias:
                return sub[0], 0.2
            if kind == 'same':
                return '「%s」と同じ。%s' % (target, sub[0]), 0.3
            head = close(t[:m.end()].rstrip('。')) if kind != 'abbr' else '「%s」の略。' % target
            return head + sub[0], 0.3
        t = close(t)
        if not readable(t, word, reading):
            return None
        return t, extra

    def follow(self, target, reading, forms, verbal, depth, hints=NO_HINTS):
        reads = [reading] if reading else [target] if all_kana(target) else []
        if not reads:
            r = {hira(x) for sec in self.jaw.get(target, []) for x in sec['read']}
            reads = list(r)[:1] if len(r) == 1 else list(r)
        got = []
        if target in self.jaw:
            got = self.senses(target, forms, reads or [target], (reads or [target])[0], verbal, depth, hints=hints)
        got = [g for g in got if not g[1].startswith('「%s」' % target)]
        got.sort(key=lambda x: x[0])
        return [t for _, t in got[:2]]

    def wiktionary(self, it):
        e = self.entries[it.e]
        verbal = bool(inflecting_pos(e) and inflecting_pos(e).startswith('v'))
        forms = [f for f in it.forms]
        reads = [it.r] + it.rs
        pages, out, seen = [], [], set()
        hints = self.hints(it)
        pages.append((it.w, 0))
        ks = [k[0] for k in e['k'] if not k[1] & {'iK', 'oK'}]
        for f in ks:
            pages.append((f, 0.3))
        for r in [it.r] + [r[0] for r in e['r'] if not r[1] & {'ok', 'rk'} and hira(r[0]) == hira(it.r)]:
            # not kata(r): クワス is a drink, not 食わす
            for v in (r,) if it.origin == 'gairaigo' else (r, hira(r)):
                pages.append((v, 0.2))
        done = set()
        for page, cost in pages:
            if page in done or page not in self.jaw:
                continue
            done.add(page)
            # once the kanji page has given a meaning, homophones on a kana page are a risk
            # (and kana pages seldom hold Sino-Japanese words: きゅうせん is a fish, not 休戦)
            strict = has_kanji(it.w) and not has_kanji(page) and (bool(out) or it.origin == 'kango')
            for rank, t in self.senses(page, forms, reads, it.r, verbal, named=strict, hints=hints):
                key = re.sub(r'[、。・\s]', '', t)
                if key not in seen:
                    seen.add(key)
                    out.append((rank + cost, len(out), t))
            for sec in self.jaw[page]:            # 食べる -> たべる
                if sec['pos'] == 'character':
                    for s in sec['senses']:
                        for tgt in s['of']:
                            if tgt and tgt not in done and tgt in self.jaw and hira(tgt) in {hira(x) for x in reads}:
                                done.add(tgt)
                                for rank, t in self.senses(tgt, forms, reads, it.r, verbal, named=bool(out) and it.origin != 'gairaigo', hints=hints):
                                    key = re.sub(r'[、。・\s]', '', t)
                                    if key not in seen:
                                        seen.add(key)
                                        out.append((rank + 0.1, len(out), t))
        out.sort(key=lambda x: (round(x[0] * 2), x[1]))
        return out

    # -- WordNet ---------------------------------------------------------
    def synsets(self, it):
        """Synsets of the word that agree with JMdict's meaning, best first.

        The Japanese links of the WordNet are partly automatic. A synset counts
        only if its English members also match a gloss of the JMdict entry.
        """
        e = self.entries[it.e]
        lem = set(k[0] for k in e['k'] if not k[1] & {'iK'}) | {it.w}
        if not e['k'] or it.w == it.r:
            lem |= {r[0] for r in e['r']}
        cand = collections.defaultdict(set)
        for f in lem:
            for s, srcs in self.wn['sense'].get(f, {}).items():
                cand[s] |= srcs
            if any('vs' in s['pos'] for s in e['s']):
                for s, srcs in self.wn['sense'].get(f + 'する', {}).items():
                    cand[s] |= srcs
        if not cand:
            return []
        ip = inflecting_pos(e)
        want = {'v'} if ip and ip.startswith('v') else {'a', 's', 'r'} if ip else \
            {'n', 'v'} if any('vs' in s['pos'] for s in e['s']) else None
        glosses = {}
        for si, s in enumerate(e['s']):
            if s['stagk'] and it.w not in s['stagk'] or s['stagr'] and it.r not in s['stagr']:
                continue
            for gi, g in enumerate(s['gloss']):
                for n in gloss_keys(g):
                    glosses.setdefault(n, 1 / (1 + 0.45 * si) / (1 + 0.15 * gi))
        words = {w for g in glosses for w in g.split() if len(w) > 3}
        out = []
        for syn, srcs in cand.items():
            eng = self.wn['eng'].get(syn, [])
            hits = [(glosses[w], f) for w, _, f in eng if w in glosses]
            hits += [(0.8 * glosses[w[:-1]], f) for w, _, f in eng if w.endswith('s') and w[:-1] in glosses and w not in glosses]
            sc = max((h[0] for h in hits), default=0) + 0.35 * max(0, len(hits) - 1)
            if not hits:
                endef = set(re.findall(r'[a-z]{4,}', self.wn['endef'].get(syn, '').lower()))
                sc = 0.12 * min(3, len(endef & words))
            else:
                sc += 0.05 * math.log1p(max(h[1] for h in hits))
            if want and syn[-1] not in want:
                sc *= 0.3
            sc *= 1.0 if 'hand' in srcs else 0.9 if 'mono' in srcs else 0.75 if 'multi' in srcs else 0.5
            out.append((round(sc, 3), syn, bool(hits), srcs))
        out.sort(key=lambda x: (-x[0], x[1]))
        return out

    def lead(self, it, rows):
        """Put first the sense that matches the main meaning of the word: the one
        closest to the best WordNet synset (its Japanese gloss and synonyms)."""
        if len(rows) < 2 or not it.syn:
            return rows
        syn = it.syn[0]
        skip = set(it.w) | GENERIC
        gloss = set(''.join(re.findall(r'[\u3400-\u9fff\u30a1-\u30fa]', ' '.join(self.wn['defs'].get(syn, []))))) - skip
        mates = {m for m in self.members[syn] if it.w not in m and has_kanji(m) and m not in it.forms}

        def near(t):
            k = set(re.findall(r'[\u3400-\u9fff\u30a1-\u30fa]', t)) - skip
            s = len(k & gloss) / math.sqrt(len(k) * len(gloss)) if k and gloss else 0
            return s + (0.4 if any(m in t for m in mates) else 0)
        sims = [near(t) for _, t in rows]
        i = max(range(len(rows)), key=lambda j: (sims[j] if rows[j][1][0] not in '（(' else -1, -j))
        verb = (inflecting_pos(self.entries[it.e]) or '').startswith('v')
        if i and sims[i] >= sims[0] + (0.4 if verb else 0.3):
            rows = [rows[i]] + rows[:i] + rows[i + 1:]
        return rows

    def wordnet(self, it):
        syns = self.synsets(it)
        it.syn = [s for sc, s, hit, _ in syns if hit and sc >= 0.3][:3]
        out = []
        for sc, syn, hit, srcs in syns:
            if not hit or sc < WN_MIN:
                continue
            for t in self.wn['defs'].get(syn, [])[:1]:
                t = close(tidy(t))
                if readable(t, it.w, it.r) and not re.search(r'、または、?。$', t):
                    out.append((sc, t))
        return out


WN_MIN = 0.8      # below this about half of the matches were wrong when read by eye


def gloss_keys(g):
    g = re.sub(r'\([^)]*\)', '', g.lower()).strip()
    out = []
    for x in re.split(r';|/', g):
        x = re.sub(r'\s+', ' ', x).strip(' .!?,')
        x = re.sub(r'^(?:to be |to |a |an |the |being )', '', x)
        if x:
            out.append(x)
            if x.endswith('s') and len(x) > 4:
                out.append(x[:-1])
    return out


GENERIC = set('言葉表語物事人様行為状態何方的性用指示者一二多大小他場合部分')
MAX_JAW, MAX_WN = 4, 3
# Words the open sources define only through a sister word.
DERIVED = {'大きな': ('「大きい」と同じ意味。名詞の前だけで使う。', 'おおきい'),
           '小さな': ('「小さい」と同じ意味。名詞の前だけで使う。', 'ちいさい'),
           'お話': ('「話」の丁寧な言い方。', 'はなし'), 'お世話': ('「世話」の丁寧な言い方。', '世話'),
           'お祈り': ('「祈り」の丁寧な言い方。', 'いのり'), 'お手本': ('「手本」の丁寧な言い方。', '手本'),
           'お使い': ('「使い」の丁寧な言い方。', 'つかい')}
# Common words and set expressions that no dictionary here explains. Our own words;
# a word without any other definition stays out unless it is in this list.
OWN = {'後で': '今ではなく、少し時間がたってから。', 'お大事に': '病気やけがの人に、早くよくなるようにと願って言うあいさつ。',
       'おかげさまで': '相手の助けや親切に感謝して、「ありがたいことに」という気持ちで言うあいさつ。',
       'お世話になる': '人に助けてもらったり、めんどうを見てもらったりする。',
       '稼げる': 'お金をかせぐことができる。',
       'はぁ': 'ため息をついたり、軽く返事をしたりするときの声。',
       'へぇ': '感心したり、驚いたりしたときに出る声。',
       'ふーん': '相手の話を聞いて、軽く感心したり納得したりしたときの声。',
       'わーい': 'うれしいときに出る声。',
       'おーい': '遠くにいる人を呼ぶときの声。',
       'キャー': '驚いたときや怖いときに出る、高い叫び声。',
       'あのー': '話しかけるときや、言うことを考えているときに言うことば。',
       '数多く': '数がたくさんあるようす。',
       '子供たち': '何人かの子供。',
       '男たち': '何人かの男。',
       'すっごい': '「すごい」を強めた、くだけた言い方。',
       '気持ちよく': 'いい気分で。よろこんで。',
       'てめぇ': '相手をひどく悪く呼ぶ、乱暴なことば。おまえ。',
       '年末年始': '一年の終わりと、新しい年の初めのころ。',
       '最優秀': 'いちばん優れていること。',
       '誰でも': 'どの人でも。すべての人が。',
       '誰にでも': 'どの人に対しても。',
       '高画質': '画面の絵や写真が、細かいところまできれいに見えること。',
       '出身者': 'その土地や学校などの出である人。',
       'ピンク色': '桃の花のような、うすい赤色。',
       'アウェイ': 'スポーツで、相手チームの本拠地。また、そこでする試合。',
       'お先に': 'ほかの人より先にするときや、先に帰るときのあいさつ。',
       '丸く': 'まるい形に。また、争いがないようにおだやかに。',
       '武道館': '柔道や剣道などの武道をするための建物。',
       '地球上': '地球の表面。世界じゅう。',
       '出席者': '会や授業などに出ている人。',
       '最上階': '建物のいちばん上の階。',
       '後から': 'ある時や、ほかの人よりもあとになって。',
       '実際は': 'ほんとうのところは。',
       '前年度': '今の年度の一つ前の年度。',
       'お名前': '「名前」の丁寧な言い方。',
       'ぼーっと': 'ぼんやりして、何も考えていないようす。',
       'バレンタイン': '二月十四日のバレンタインデー。好きな人などにチョコレートなどをおくる日。',
       '販売元': 'その商品を売っている会社。',
       '宅急便': '荷物を家まで届けるサービス。もとは、ある会社の宅配便の名前。',
       '死にかける': 'もう少しで死にそうになる。',
       '走り出す': '走りはじめる。',
       '選び方': '選ぶときのやり方。',
       '扱い方': '扱うときのやり方。',
       'グルーヴ': '音楽の、体を動かしたくなるような調子やリズム感。',
       '地元民': 'その土地に住んでいる人。',
       '期限切れ': '決められた期限がすぎてしまうこと。',
       '歌合戦': '二つの組に分かれて、歌のうまさをきそう会。',
       '最大手': '同じ仕事をする会社の中で、いちばん大きい会社。',
       '一番上': 'ほかのどれよりも上。',
       '二人とも': '二人のどちらも。',
       '若い頃': '年が若かったとき。',
       '子供の頃': 'まだ子供だったとき。',
       '小さい頃': 'まだ小さい子供だったとき。',
       'ご時世': '今の世の中のようす。',
       '海外旅行': '外国へ旅行すること。',
       '米兵': 'アメリカ軍の兵士。',
       '不適合': '条件や目的に合わないこと。',
       '反対側': '向かい合っている、もう一方の側。',
       '産業界': 'ものを作ったり売ったりする、いろいろな産業の世界。',
       '直営店': '会社がほかに任せず、自分で経営する店。',
       '読み直す': '一度読んだものを、もう一度読む。',
       '自信満々': '自信がいっぱいあるようす。',
       '仕事中': '仕事をしている間。',
       '運転中': '車や機械などを運転している間。',
       '授業中': '授業をしている間。',
       '滞在中': 'ある土地に行って、そこにいる間。',
       '新製品': '新しく作って売り出した製品。',
       'ほんの少し': 'とても少ない量や程度。',
       '見渡せる': '遠くまで広く見ることができる。',
       '何十': '二十から九十くらいの、はっきりしない数。',
       'チューハイ': '焼酎を炭酸水で割った飲み物。',
       '田舎町': '都会から離れたところにある、小さな町。',
       '置き換わる': 'あるものの代わりに、別のものがそこに入る。',
       '殺人事件': '人が殺された事件。',
       '大成功': 'とてもうまくいくこと。',
       '低価格': 'ねだんが安いこと。',
       '学生時代': '学生だったころ。',
       '中規模': '大きくも小さくもない、中くらいの規模。',
       '日本経済': '日本の経済。日本の国の中の、ものの生産や売り買い、お金の動き。',
       '何歳': '年がいくつかをたずねることば。',
       '日本製': '日本で作られたもの。',
       '北口': '駅や建物の、北側にある出入り口。',
       '南口': '駅や建物の、南側にある出入り口。',
       '東口': '駅や建物の、東側にある出入り口。',
       '高密度': '決まった広さや大きさの中に、とてもたくさん入っていること。',
       '数年前': '今から二、三年から五、六年くらい前。',
       '詰まらせる': '詰まるようにする。先へ通らないようにする。',
       '高水準': '程度や質が高いこと。',
       '低水準': '程度や質が低いこと。',
       '開発元': 'その製品を開発した会社や団体。',
       '小売価格': '店がお客に売るときのねだん。',
       '予想以上': '前に考えていたよりも、程度や量が上であること。',
       '途端に': '何かが起こった、ちょうどそのときに。急に。',
       '勤務時間': '決められた、仕事をする時間。',
       '休憩時間': '仕事や授業などの途中で休む時間。',
       '写真撮影': '写真をとること。',
       '日本中': '日本の国のどこでも。日本全体。',
       '日本全国': '日本の国全体。',
       '電気製品': '電気を使って動かす製品。テレビや冷蔵庫など。',
       '日本政府': '日本の国の政治をおこなう機関。',
       'シーサー': '沖縄で、魔よけのために屋根や門に置く、獅子の形をした像。',
       '本格化': '物事が本格的になること。',
       '重ね合わせ': '二つ以上のものを重ねて一つにすること。',
       '卒業後': '学校を卒業したあと。',
       '現代社会': '今の時代の社会。',
       '気持ちがいい': '体や心に、こころよく感じる。さっぱりして快適だ。',
       '今週末': '今の週の終わり。土曜日と日曜日。',
       '貯蔵庫': 'ものをためて、しまっておくための倉庫や部屋。',
       '世界各地': '世界のいろいろな土地。',
       '普段から': '特別なときだけでなく、いつも。',
       '財政難': '国や会社などが、お金が足りなくて困ること。',
       '両党': '二つの政党のどちらも。',
       '義務付け': 'しなければならないことだと決めること。',
       '結婚相手': '結婚する相手の人。',
       '実態調査': '物事のほんとうのようすを調べること。',
       '限度額': 'それ以上はだめだと決められた、いちばん上の金額。',
       '授賞式': '賞をわたす式。',
       '正式名称': '略したりしていない、正式な名前。',
       '子供用': '子供が使うように作られたもの。',
       '何度でも': '回数に関係なく、くり返して。',
       'チームプレイ': 'チームの人が力を合わせてすること。自分だけよければいいと考えないやり方。',
       'ケーススタディ': '実際にあった例をくわしく調べて、そこから学ぶこと。',
       'チャンプルー': '沖縄の料理。豆腐と野菜などをいためたもの。',
       '理工学部': '大学で、理学と工学を教えたり研究したりする学部。'}


def define(d, items, log):
    df = Definer(d, items)
    missing = []
    for it in items:
        wn = df.wordnet(it)                       # sets it.syn, used as a hint below
        jw = df.wiktionary(it)
        best = jw[0][0] if jw else None
        rows, bags = [], []
        for r, _, t in jw:
            if r > best + 1.6 or r >= 3.4 or len(rows) >= MAX_JAW:
                continue
            bag = {t[i:i + 2] for i in range(len(t) - 1)} - {'こと', 'もの', 'と。', 'の。'}
            if any(len(bag & x) > 0.55 * min(len(bag), len(x)) for x in bags if x and bag):
                continue                          # the same sense told twice
            bags.append(bag)
            rows.append(('jawiktionary', t))
        rows = df.lead(it, rows)
        # 緑色 = "緑。" says nothing: prefer WordNet when that is all there is
        if rows and wn and all(len(b) <= 3 and (b in it.w or hira(b) in hira(it.r)) for b in
                               (re.sub(r'[、。・\s]', '', t) for _, t in rows)):
            rows = []
        if not rows and it.w in DERIVED:
            head, base = DERIVED[it.w]
            sub = [t for t in df.follow(base, None, [base], False, 1) if t]
            if sub:
                rows = [('jawiktionary', head + sub[0])]
        keys = [set(re.findall(r'[\u3400-\u9fff\u30a1-\u30fa]', t)) for _, t in rows]
        k = 0
        for sc, t in wn:
            # beside a Wiktionary meaning about one WordNet row in thirteen was wrong,
            # so WordNet speaks only for words Wiktionary does not define
            if any(s == 'jawiktionary' for s, _ in rows) or k >= MAX_WN:
                break
            kk = set(re.findall(r'[\u3400-\u9fff\u30a1-\u30fa]', t))
            if any(kk and len(kk & x) / len(kk | x) > 0.6 for x in keys):
                continue
            rows.append(('wnja', t))
            keys.append(kk)
            k += 1
        if not rows and it.w in OWN:
            rows = [('yomeru', OWN[it.w])]
        it.defs = rows
        if not rows:
            missing.append(it)
    log['definition_stats'] = dict(df.stats)
    log['no_definition'] = missing


# --------------------------------------------------------------------------
# difficulty: expert weights, not fitted to any learner's answers

W = {
    # log frequency is the strongest single sign of difficulty (Nation 1990, cited
    # in Sato 2014). About two logits per tenfold drop in frequency.
    'freq': 1.9,
    'z_floor': 1.5, 'z_ceil': 6.0,
    # school grade of the hardest kanji (70%) and of the average kanji (30%)
    'grade': {1: 0.0, 2: 0.1, 3: 0.3, 4: 0.5, 5: 0.7, 6: 0.85, 8: 1.25, 9: 1.8, 10: 1.8, None: 2.2},
    # the same for the old four JLPT kanji levels (4 = first), the order in which
    # foreign learners meet kanji; half of the kanji cost comes from each scale
    'jlpt': {4: 0.0, 3: 0.3, 2: 0.9, 1: 1.5, None: 2.3},
    # newspaper frequency rank of the rarest kanji (KANJIDIC2), up to this much
    'kanji_freq': 0.5,
    'long_kanji': -0.8,        # three or more kanji: MeCab splits them, so counts are too low,
                               # and most are built from words already known (誕生日)
    'irregular': 0.9,          # 熟字訓 or a reading outside KANJIDIC2
    'sound_change': 0.15,      # rendaku, small っ, dropped okurigana
    'rare_reading': 0.5,       # the reading is a rare one for that kanji in this pool
    'kango': 0.3, 'wago': -0.2, 'mixed': 0.0, 'gairaigo': -0.1,   # Lee & Hasebe 2016
    'kana_only': 0.75,         # no kanji to hint at the meaning of a native word
    'course1': -2.0, 'course2': -1.2,   # COURSE_1, COURSE_2 below
    'basic': -0.9,             # ichi1 in JMdict: in the basic word list 一万語語彙分類集
    'unlisted': 0.35,          # no JMdict priority mark at all
    'everyday': -1.35,          # body, food, clothes, home, family, animals, weather, time
    'adverb': 0.5,             # adverbs, connectives: frequent, but hard to pin down (そもそも)
    'formal': 0.5,             # marked formal, dated, historical or poetic
    'field': 0.35,             # marked as a technical term
    'slang': 0.35,             # slang and net slang are not taught early
    'yoji': 0.5,
}
# Words that nearly every first-year course teaches, in two steps. Written by hand
# for this project from general knowledge of such courses; no published list was
# copied, and no open data source holds this information. Corpus frequency alone
# places 切符 or 鉛筆 far too late (the known gap of frequency lists, Nation 1990).
COURSE_1 = set('''私 あなた 人 男 女 子供 友達 先生 学生 学校 大学 教室 会社 会社員 医者 名前 国 日本語 英語 言葉 本 辞書 雑誌 新聞 手紙 紙 鉛筆 ペン 鞄 傘
時計 眼鏡 帽子 靴 靴下 服 シャツ 机 椅子 部屋 家 台所 トイレ お風呂 窓 ドア 電気 テレビ ラジオ カメラ 写真 電話 車 自転車 電車 バス タクシー 飛行機 駅 道
切符 銀行 郵便局 病院 図書館 店 スーパー デパート レストラン 喫茶店 ホテル 公園 映画 映画館 音楽 歌 絵 スポーツ 山 川 海 花 木 犬 猫 鳥 魚 肉 野菜 果物 卵
パン ご飯 水 お茶 牛乳 コーヒー お酒 朝ご飯 昼ご飯 晩ご飯 食べ物 飲み物 料理 お金 円 切手 葉書 荷物 地図 朝 昼 夜 晩 夕方 午前 午後 今日 明日 昨日 今
今週 来週 先週 今月 来月 先月 今年 来年 去年 毎日 毎朝 毎晩 毎週 時間 日曜日 月曜日 火曜日 水曜日 木曜日 金曜日 土曜日 春 夏 秋 冬 天気 雨 雪 風
父 母 お父さん お母さん 兄 姉 弟 妹 お兄さん お姉さん 家族 おじいさん おばあさん おじさん おばさん 頭 顔 目 耳 口 鼻 歯 手 足 体 お腹 上 下 前 後ろ 右 左 中 外 隣 近く
横 東 西 南 北 一つ 二つ 三つ 一人 二人 これ それ あれ どれ ここ そこ あそこ どこ この その あの どの こちら 何 誰 いつ いくら いくつ どう なぜ どうして
食べる 飲む 行く 来る 帰る 見る 聞く 読む 書く 話す 言う 買う 売る する 勉強 働く 休む 寝る 起きる 会う 待つ 立つ 座る 歩く 走る 泳ぐ 遊ぶ 入る 出る 乗る 降りる
開ける 閉める 作る 使う 持つ 取る 置く 入れる 出す あげる もらう くれる 教える 習う 覚える 忘れる 分かる 知る ある いる 着る 脱ぐ 洗う 始まる 終わる 撮る 吸う 切る 貸す 借りる 返す
できる 住む 死ぬ 降る 咲く 飛ぶ 弾く 呼ぶ 頼む 大きい 小さい 新しい 古い 高い 安い 良い いい 悪い 長い 短い 多い 少ない 暑い 寒い 暖かい 涼しい 熱い 冷たい 美味しい 甘い 辛い
忙しい 楽しい 面白い 難しい 易しい 優しい 早い 速い 遅い 近い 遠い 広い 狭い 重い 軽い 明るい 暗い 白い 黒い 赤い 青い 白 黒 赤 青 黄色 茶色 緑 元気 静か 賑やか 綺麗 好き 嫌い
上手 下手 有名 親切 便利 簡単 暇 大切 大丈夫 同じ とても 少し ちょっと たくさん いつも 時々 よく あまり 全然 もう まだ すぐ 一緒 また 本当 はい いいえ でも そして しかし
ありがとう すみません おはよう こんにちは こんばんは さようなら ください お願い 仕事 宿題 問題 質問 答え 答える 休み 誕生日 旅行 散歩 買い物 掃除 洗濯 冷蔵庫 エアコン テスト クラス'''.split())
COURSE_2 = set('''ノート 消しゴム 箸 皿 茶碗 フォーク スプーン ナイフ 砂糖 塩 醤油 味噌 林檎 りんご リンゴ みかん 苺 いちご バナナ 米 牛肉 豚肉 鶏肉 弁当 お菓子 ケーキ チョコレート ジュース ビール ワイン
ハンバーガー サンドイッチ カレー スープ サラダ バター チーズ パーティー プレゼント コンサート ピアノ ギター テニス サッカー 野球 水泳 スキー プール ゲーム ニュース 番組 パソコン コンピューター インターネット メール
ポケット ハンカチ 指輪 財布 手袋 上着 セーター コート スカート ズボン ネクタイ 下着 着物 布団 ベッド テーブル 本棚 棚 箱 袋 瓶 紐 鍵 鏡 カーテン 壁 屋根 庭 玄関 廊下 階段 エレベーター エスカレーター 二階 建物 ビル
アパート マンション 工場 事務所 受付 会議 会議室 社長 部長 課長 店員 警察 警官 交番 消防署 美術館 動物園 遊園地 神社 お寺 教会 空港 港 船 地下鉄 新幹線 特急 急行 乗り場 橋 信号 交差点 角 駐車場 歩道 道路 村 町 市 県 都市
田舎 島 湖 池 森 林 空 星 月 太陽 雲 台風 地震 火事 事故 動物 虫 馬 牛 豚 鶏 象 ライオン パンダ 葉 草 石 砂 髪 髪の毛 首 肩 腕 指 爪 背中 背 腰 膝 心 声 涙 血 喉 熱 風邪 病気 怪我 薬 歯医者 看護師 入院 退院 注射 お見舞い
夫 妻 奥さん 主人 両親 祖父 祖母 息子 娘 赤ちゃん 兄弟 姉妹 親 孫 いとこ 彼 彼女 皆さん 大人 青年 男性 女性 お客さん 留学生 小学校 中学校 高校 高校生 大学生 入学 卒業 試験 合格 授業 講義 研究 研究室 教育 歴史 地理 数学 科学 文学 文化 経済 政治 法律
社会 国際 世界 戦争 平和 自然 計画 予定 約束 用事 準備 用意 経験 練習 復習 予習 説明 紹介 案内 相談 連絡 返事 挨拶 意見 考え 気持ち 気分 夢 趣味 興味 関係 理由 原因 結果 場所 場合 都合 意味 漢字 平仮名 片仮名 文法 発音 会話 作文 日記 小説 漫画 住所 番号 電話番号
手伝う 助ける 届ける 送る 運ぶ 払う 選ぶ 比べる 調べる 考える 思う 信じる 決める 決まる 始める 終わり 続ける 続く 止める 止まる 変える 変わる 増える 減る 上がる 上げる 下がる 下げる 落ちる 落とす 拾う 捨てる 壊す 壊れる 直す 直る 治る 汚れる 汚い 片付ける 並べる 並ぶ 集める 集まる 混む 空く 開く 閉まる 消す 消える 付ける 付く 見つける 見つかる
見せる 見える 聞こえる 伝える 知らせる 尋ねる 訪ねる 間違える 間に合う 迎える 引っ越す 引く 押す 投げる 打つ 踊る 歌う 笑う 泣く 怒る 喜ぶ 驚く びっくり 困る 心配 安心 残念 急ぐ 遅れる 通る 通う 渡る 曲がる 登る 着く 出かける 出発 到着 着替える 履く 被る 掛ける 乗り換える 乾く 濡れる 折る 割れる 焼く 沸かす 冷やす 噛む
似る 生まれる 育てる 亡くなる 結婚 離婚 生きる 遊び 祭り お祭り 眠い 眠る 若い 太い 細い 厚い 薄い 深い 浅い 強い 弱い 硬い 固い 柔らかい 丸い 四角い 苦い 酸っぱい 痛い 危ない 怖い 嬉しい 悲しい 寂しい 恥ずかしい 珍しい 正しい 素晴らしい 厳しい うるさい うまい まずい ひどい すごい つまらない 可愛い 美しい 細かい 汚い
安全 危険 必要 大変 丁寧 熱心 真面目 失礼 自由 複雑 普通 特別 特に 別 適当 十分 不便 無理 駄目 变 変 急に 必ず 絶対 多分 きっと やっと ずっと もっと 最も ほとんど だいたい 大体 なるべく できるだけ 初めて 最初 最後 最近 将来 昔 今度 先 後 この頃 さっき まず 次 次に それから だから それで けれど けれども ところで たとえば 例えば やはり やっぱり ずいぶん なかなか ゆっくり はっきり しっかり
いらっしゃる おっしゃる なさる 召し上がる いただく 差し上げる 申す 申し上げる 参る 拝見 くださる 伺う 致す 天気予報 花見 正月 お正月 お土産 土産 切る 泊まる 旅館 運転 運動 競争 試合 勝つ 負ける 選手 放送 新聞社 輸出 輸入 貿易 生産 石油 ガス 電灯 機械 道具 値段 お釣り 安売り レジ サイズ 色 形 数 半分 全部 以上 以下 以内 以外 ほか 他 割合 倍'''.split())
# WordNet synsets whose whole subtree is everyday, concrete vocabulary.
EVERYDAY = {
    '05220461-n': 'body part', '07555863-n': 'food', '07881800-n': 'drink', '07810907-n': 'condiment',
    '07707451-n': 'vegetable', '13134947-n': 'fruit', '15245990-n': 'meal', '03051540-n': 'clothing',
    '03380867-n': 'footwear', '03405725-n': 'furniture', '04381994-n': 'tableware', '04516672-n': 'utensil',
    '03528263-n': 'home appliance', '04608567-n': 'writing implement', '02773037-n': 'bag', '04105893-n': 'room',
    '02913152-n': 'building', '04202417-n': 'shop', '10235549-n': 'relative', '15163005-n': 'day of the week',
    '15209413-n': 'month', '15236475-n': 'season', '04959672-n': 'colour', '11524662-n': 'weather',
    '01317541-n': 'domestic animal', '01503061-n': 'bird', '02512053-n': 'fish', '02159955-n': 'insect',
    '03964744-n': 'toy', '03800933-n': 'musical instrument', '04576211-n': 'wheeled vehicle',
    '09287968-n': 'landform', '09225146-n': 'body of water'}


def everyday(it, wn):
    """Do the word's best-matched senses fall under an everyday category?"""
    seen, todo = set(), list((it.syn or [])[:2])
    depth = {s: 0 for s in todo}
    while todo:
        s = todo.pop()
        if s in EVERYDAY:
            return True
        for h in wn['hype'].get(s, []):
            if h not in depth and depth[s] < 6:
                depth[h] = depth[s] + 1
                todo.append(h)
    return False


def set_origin(it, e, kd):
    w, kinds = it.w, {s[2] for s in it.segs}
    ls = [x for s in e['s'] for x in s['ls']]
    foreign = [x for x in ls if x[0] not in ('chi', 'kor', 'ain', 'san')]
    kform = next((k[0] for k in e['k'] if not k[1] & {'ateji'}), None)
    katas = sum(1 for c in w if is_kata(c))
    if not has_kanji(w):
        ks = [k for k in e['k'] if has_kanji(k[0])]
        ateji = ks and (all('ateji' in k[1] for k in ks) or katas == sum(1 for c in w if is_kana(c) and c != 'ー') and 'gai1' in entry_flags(e))
        if foreign or katas and (not ks or ateji):
            onm = any('on-mim' in s['misc'] for s in e['s'])
            if onm and not foreign:
                return 'wago'
            return 'gairaigo' if katas or foreign else 'wago'
        if kform:                                # きれい -> 綺麗 is Sino-Japanese
            a = align(kform, it.r, kd)
            if a:
                k2 = {s[2] for s in a[0]} - {'kana'}
                if k2 == {'on'}:
                    return 'kango'
                if 'on' in k2 and 'kun' in k2:
                    return 'mixed'
        return 'wago'
    kinds.discard('kana')
    rest = [s for s in it.segs if s[2] == 'kana']
    if any(is_kata(c) for s in rest for c in s[0]) and katas >= 2:
        return 'mixed'
    if foreign and 'irr' in kinds:
        return 'gairaigo'
    if kinds == {'on'}:
        return 'kango' if not any(is_hira(c) for s in rest for c in s[0]) or inflecting_pos(e) is None else 'mixed'
    if 'on' in kinds and ('kun' in kinds or 'irr' in kinds):
        return 'mixed'
    return 'wago'


def difficulty(items, d, log):
    kd, wn, entries = d['kd'], d['wn'], d['jm']
    # how usual is each reading of each kanji inside this pool?
    usage = collections.defaultdict(collections.Counter)
    for it in items:
        for c in it.comps:
            k, r = c.split(':', 1)
            usage[k][r] += 1
    for it in items:
        e = entries[it.e]
        z = math.log10(it.L * 1e9) + (EST_SHIFT if it.est else 0)
        f = {'freq': -W['freq'] * (min(max(z, W['z_floor']), W['z_ceil']) - 4.0)}
        ks = [c for c in it.w if is_kanji(c) and c != '々']
        misc = set().union(*[s['misc'] for s in e['s'][:1]])
        if ks:
            g = [0.5 * W['grade'].get(kd.get(k, {}).get('grade'), 2.2) + 0.5 * W['jlpt'][kd.get(k, {}).get('jlpt')] for k in ks]
            f['grade'] = 0.7 * max(g) + 0.3 * sum(g) / len(g)
            rank = max((kd.get(k, {}).get('freq') or 2600) for k in ks)
            f['kanji_freq'] = W['kanji_freq'] * min(1, max(0, (rank - 300) / 2200))
            if len(ks) >= 3:
                f['long_kanji'] = W['long_kanji']
            if any(s[2] == 'irr' for s in it.segs):
                f['irregular'] = W['irregular']
            elif it.acost >= 0.3:
                f['sound_change'] = W['sound_change']
            rare = 0
            for c in it.comps:
                k, r = c.split(':', 1)
                if '=' in r:
                    continue
                n, tot = usage[k][r], sum(usage[k].values())
                if tot >= 5:
                    rare = max(rare, min(1, max(0, (0.25 - n / tot) / 0.2)))
            f['rare_reading'] = W['rare_reading'] * rare
        elif it.origin in ('wago', 'kango', 'mixed') and has_hira(it.w):
            f['kana_only'] = W['kana_only']
        f['origin'] = W[it.origin]
        names = {it.w} | ({k[0] for k in e['k'] if not k[1]} if 'ichi1' in it.pri else set())
        if names & COURSE_1:
            f['course'] = W['course1']
        elif names & COURSE_2:
            f['course'] = W['course2']
        if 'ichi1' in it.pri:
            f['basic'] = W['basic']
        elif not it.pri:
            f['unlisted'] = W['unlisted']
        if everyday(it, wn) and z > 2.8 and 'course' not in f and it.w not in ADULT:
            f['everyday'] = W['everyday'] * (1 if z > 3.2 else 0.5)
        if pos_label(e) in ('副詞', '接続詞') and 'course' not in f:
            f['adverb'] = W['adverb']
        if misc & {'form', 'dated', 'hist', 'poet', 'arch', 'obs', 'rare'}:
            f['formal'] = W['formal']
        if e['s'][0]['field'] and not f.get('everyday'):
            f['field'] = W['field']
        if misc & {'sl', 'net-sl', 'col', 'vulg', 'derog', 'm-sl'}:
            f['slang'] = W['slang']
        if 'yoji' in misc:
            f['yoji'] = W['yoji']
        it.feat = f
        it.b = sum(f.values())
        # uncertainty of the prior, also by judgement
        sd = 0.75
        sd += 0.25 if it.est else 0
        sd += 0.15 if it.shared else 0             # frequency shared out between homographs
        sd += 0.15 if len(it.w) == 1 else 0        # bound uses inflate the count
        sd += 0.15 if it.origin == 'gairaigo' else 0   # depends on the first language
        sd += 0.10 if f.get('irregular') else 0
        sd += 0.10 if not has_kanji(it.w) and it.origin != 'gairaigo' else 0
        sd += 0.10 if z < 3.0 else 0
        it.bs = round(min(sd, 1.4), 2)
    mid = sorted(it.b for it in items)[len(items) // 2]
    for it in items:
        it.b -= mid
    log['b_shift'] = mid
    order = sorted(items, key=lambda it: (it.b, -it.L))
    cut = []
    for n in BAND_SIZE:
        cut.append((cut[-1] if cut else 0) + n)
    for i, it in enumerate(order):
        it.lv = 1 + sum(i >= c for c in cut)


# Words per band, easiest first; the sixth band takes the rest. Chosen to grow the
# way teaching lists do (a few hundred words, then about a thousand, then several
# thousand); the exact sizes are a judgement.
BAND_SIZE = (500, 1000, 2500, 5000, 6000)


def has_hira(s):
    return any(is_hira(c) for c in s)


# --------------------------------------------------------------------------
# what is missing? Measured against lists that the rules above do not produce

def completeness(d, items, log, limit=3.3):
    """Two outside lists, each compared with every spelling of every word kept:
    wordfreq tokens of Zipf 3.3 or more, and the headwords that 三省堂 (＊＊ ＊),
    新明解 (＊＊ ＊) and 例解学習国語 (school years 1 to 6) mark as basic.
    Returns {list: {'size', 'covered', 'left': {group: words}}}."""
    entries, wf = d['jm'], d['wf']
    nrm = sibling('build_local_defs').norm
    have, pieces = set(), set()
    for it in items:
        e = entries[it.e]
        f = [k[0] for k in e['k']] + [r[0] for r in e['r']]
        have.update(f)
        if inflecting_pos(e):
            for a in f:
                pieces.update(t for _, t in conjugate(a, inflecting_pos(e)) or [])
    have |= {hira(nrm(a)) for a in have}
    at, inflected, bound = collections.defaultdict(list), set(), set()
    for e in entries:
        f = [k[0] for k in e['k']] + [r[0] for r in e['r']]
        for a in f:
            at[a].append(e['seq'])
        ip = inflecting_pos(e)
        if ip and (ip[0] == 'v' or ip == 'adj-i'):
            for a in f:
                inflected.update(t for _, t in conjugate(a, ip) or [])
        if {p for s in e['s'] for p in s['pos']} & (GRAMMAR | AFFIX):
            bound.update(f)
    why = {}
    for k, v in log['dropped_list'].items():
        for _, _, q in v:
            why.setdefault(q, k)
    for k, v in log['weak'].items():
        for it in v:
            why.setdefault(it.seq, k)
    for it in log['cut']:
        why.setdefault(it.seq, 'below the cut')
    db = sqlite3.connect('file:%s?mode=ro&immutable=1' % SRC['jmnedict'], uri=True)
    names = {w for (w,) in db.execute('select expression from terms')}
    db.close()

    def reason(t):
        c = collections.Counter(why[q] for q in at.get(t, []) if q in why)
        return min(c, key=lambda k: (-c[k], k)) if c else None

    def group(t):
        r = reason(t)
        if len(t) == 1 and not is_kanji(t) or not has_kanji(t.replace('々', '')) and not all_kana(t):
            return 'single kana, symbols'
        if t in GRAMMAR_DROP or t in FRAGMENT or t in bound and r in ('function', 'affix', 'form', 'bound kanji', None):
            return 'grammar, affixes, fragments'
        if t in inflected and (all_kana(t) or t not in at):
            return 'pieces of inflected words'
        if t in names and (r in ('name', None) or t not in at):
            return 'names'
        if t not in at:
            return 'not a JMdict word'
        return {'bound kanji': 'grammar, affixes, fragments', 'affix': 'grammar, affixes, fragments', 'function': 'grammar, affixes, fragments',
                'name': 'names', None: 'other'}.get(r, r)
    out = {}
    left, size = collections.defaultdict(list), 0
    for t, f in sorted(wf.items(), key=lambda x: (-x[1], x[0])):
        if f * 1e9 < 10 ** limit:
            break
        if any(is_kana(c) or is_kanji(c) for c in t):
            size += 1
            if not (t in have or hira(t) in have or t in pieces):
                left[group(t)].append(t)
    out['wordfreq'] = {'size': size, 'covered': size - sum(map(len, left.values())), 'left': dict(left)}
    for key, name in (('sk', '三省堂'), ('sm', '新明解'), ('rg', '例解学習国語')):
        left, size = collections.defaultdict(list), 0
        for h in d['heads'][key]:
            if not h['mark'] or h['mark'] == '+':
                continue
            size += 1
            ks = [a for a, _ in h['keys']]
            if any(a in have or hira(a) in have for a in ks):
                continue
            cl = {dict_class(p) for x in h['sen'] for p in x[0]}
            w = next((a for a in ks if a in at), ks[0])
            g = 'grammar, affixes, fragments' if cl and cl <= {'bound', 'func', 'old'} or w in GRAMMAR_DROP or w in bound and reason(w) in (
                'function', 'affix', 'form', 'bound kanji', None) else 'Latin letters' if re.search('[A-Za-z]', w) else \
                'not a JMdict word' if w not in at else 'potential forms' if reason(w) == 'potential' or w[-1:] == 'る' and w not in at else reason(w) or 'other'
            left[g].append(w)
        out[name] = {'size': size, 'covered': size - sum(map(len, left.values())), 'left': dict(left)}
    return out


# --------------------------------------------------------------------------
# putting it together

POOL_SIZE = 40000
LICENCES = {
    'JMdict': 'JMdict (EDRDG), CC BY-SA 4.0, https://www.edrdg.org/edrdg/licence.html',
    'KANJIDIC2': 'KANJIDIC2 (EDRDG), CC BY-SA 4.0, https://www.edrdg.org/edrdg/licence.html',
    'wordfreq': 'wordfreq (Robyn Speer), data CC BY-SA 4.0, https://github.com/rspeer/wordfreq',
    'jawiktionary': 'ウィクショナリー日本語版, CC BY-SA 4.0, extracted by wiktextract / kaikki.org',
    'wnja': '日本語ワードネット (Japanese WordNet), NICT, BSD-style notice; Princeton WordNet licence',
    'JMnedict': 'JMnedict (EDRDG), CC BY-SA 4.0, https://www.edrdg.org/edrdg/licence.html (used to spot names)',
    'Tatoeba': 'Tatoeba sentences, CC BY 2.0 FR, https://tatoeba.org (used to count words)',
    '明鏡国語辞典 第二版': 'headword list and running text used to choose and count words. Taishukan; the user\'s own copy, no redistribution',
    '大辞林 第四版': 'headword list and running text used to choose and count words. Sanseido; the user\'s own copy, no redistribution',
}


def finish_words(items, d):
    """Reading spelling, alignment, origin."""
    kd, entries = d['kd'], d['jm']
    out = []
    for it in items:
        e = entries[it.e]
        gik = any(r[0] == it.r and 'gikun' in r[1] for r in e['r'])
        if has_kanji(it.w):
            a = align(it.w, it.r, kd, gik)
            if a is None:
                it.why = 'no alignment'
                continue
            it.segs, it.acost = a
        else:
            it.segs, it.acost = [[it.w, it.r, 'kana', it.w]], 0.0
        it.comps = comp_keys(it.segs)
        it.origin = set_origin(it, e, kd)
        if it.origin != 'gairaigo' and not (has_kanji(it.w) and any(is_kata(c) for c in it.w)):
            it.r = hira(it.r)
            it.rs = [hira(x) for x in it.rs]
            for s in it.segs:
                s[1] = hira(s[1]) if has_kanji(s[0]) or len(it.segs) == 1 else s[1]
        it.rs = [x for i, x in enumerate(it.rs) if hira(x) != hira(it.r) and hira(x) not in [hira(y) for y in it.rs[:i]]]
        out.append(it)
    return out


def text_shares(d, comps, items):
    """What the running text of wordfreq consists of, for coverage sums."""
    wf = d['wf']
    foreign = sum(f for t, f in wf.items() if not any(is_kana(c) or is_kanji(c) for c in t))
    ja = sum(wf.values()) - foreign
    kana_all = sum(f for t, f in wf.items() if all(is_hira(c) or c == 'ー' for c in t))
    chosen = {it.e for it in items}
    kana_pool = sum(g for c in comps if c['e'] in chosen for t, g in c.get('got', {}).items()
                    if all(is_hira(x) or x == 'ー' for x in t))
    got = collections.Counter()
    for it in items:
        for s, x in it.Lw.items():
            if len(s) == 1 and is_kanji(s):
                got[s] += x
    bound = sum(max(0.0, f - got[t]) for t, f in wf.items() if len(t) == 1 and is_kanji(t))
    return ja, foreign, max(0.0, kana_all - kana_pool), bound


def inflected_forms(entries, ev):
    """大きく, 急いで, 変わった: forms that JMdict also lists as entries."""
    out = set()
    for ei, e in enumerate(entries):
        ip = inflecting_pos(e)
        if not ip or not (entry_flags(e) or ev[ei].free >= 2):
            continue
        for f in [k[0] for k in e['k']] + [r[0] for r in e['r']]:
            if ip == 'adj-i' and f[-1:] == 'い' and len(f) > 2:
                out.update(f[:-1] + x for x in ('く', 'くて', 'かった', 'くない', 'き', 'そう'))
            elif ip[0] == 'v':
                for role, t in conjugate(f, ip) or []:
                    if role == 'past' or role == 'cont' and not ip.startswith('v5'):
                        out.update(t + x for x in ('た', 'て', 'だ', 'で', 'たら', 'ても', 'ては'))
                    if role == 'neg':
                        out.update(t + x for x in ('ない', 'ず', 'ずに', 'ぬ'))
                    if role == 'cond':
                        out.add(t + 'ば')
    return out


TECH = {'chem', 'physics', 'math', 'logic', 'stat', 'geom', 'anat', 'biochem', 'comp', 'bot', 'zool', 'ling', 'gramm', 'min', 'geol',
        'phil', 'psyanal', 'genet', 'pharm', 'elec', 'mining', 'archit', 'med', 'physiol', 'biol', 'law', 'mil', 'metal', 'engr', 'electr',
        'Buddh', 'Shinto', 'noh', 'kabuki', 'go', 'shogi', 'mahj', 'crystal', 'embryo', 'ornithol', 'ent', 'astron', 'econ', 'finc', 'cryst'}


def not_enough(it, e, v, names, forms, stems):
    """Why a candidate that few dictionaries list does not qualify, or None.

    Two of the four general dictionaries are enough. Otherwise the word must be
    common: transparent compounds (研究者, 駐車場, 正社員) are ordinary words that
    dictionaries leave out, but so are sentences (雨が降る), inflected forms (大きく)
    and names (ニック)."""
    if v.free >= 2 or it.why == 'country' or place_kind(e) or it.w in BASIC_NUMBERS:
        return None
    if v.mark >= 2 or 1 <= v.rg <= 6:
        return None
    z = math.log10(it.L * 1e9)
    w, common = it.w, bool(it.pri & PRI1)
    pos = {p for s in e['s'][:2] for p in s['pos']}
    known = v.free or 1 <= v.rg <= 6 or v.mark
    if w in forms and not (v.mark or 1 <= v.rg <= 6):
        return 'inflected'
    if 'exp' in pos and not known and not (common and pos & {'adv', 'int', 'conj', 'pn', 'n'}):
        return 'phrase'
    if w in names and len(w) >= 2 and not it.pri:
        return 'name'
    if w in stems and not known and (not common or sum(map(is_kanji, w)) < 2):
        return 'verb stem'
    if has_kanji(w):
        return None if it.pri or z >= 3.0 else 'rare and unlisted'
    if known:
        return None if common or z >= 3.0 else 'rare and unlisted'
    return None if common and z >= 3.3 else 'rare and unlisted'


def usefulness(it, e, v):
    """Order at the cut: frequency first; then how widely the dictionaries list the
    word, and basic words before technical terms."""
    s = math.log10(it.L * 1e9)
    s += 0.2 if it.pri & PRI1 else 0.1 if it.pri else 0
    s += 0.1 * (v.free - 2) + (0.3 if v.rg else 0)          # in the dictionary for schoolchildren
    if e['s'][0]['field'] and e['s'][0]['field'][0] in TECH and not v.rg and not v.mark:
        s -= 0.3
    return s


# Entries that pass every rule and still make no sensible card: a name, bare suffixes, scraps of grammar.
NOT_A_CARD = set('太郎 系 師 化 ようにする 暇がない とあり だもので'.split())


def build(d, log):
    entries, ev = d['jm'], d['ev']
    items, comps = choose(d, log)
    log['candidates'] = len(items)
    items = finish_words(items, d)
    names, forms, stems = person_names(), inflected_forms(entries, ev), verb_stems(entries, ev)
    good, weak = [], collections.defaultdict(list)
    for it in items:
        why = 'no card' if it.w in NOT_A_CARD else not_enough(it, entries[it.e], ev[it.e], names, forms, stems)
        if why:
            weak[why].append(it)
        else:
            good.append(it)
    log['weak'] = weak
    log['qualified'] = len(good)
    # words marked as basic, and one name for each country, are in whatever their count
    stay = set(KEEP.split())
    good += [it for v in weak.values() for it in v if it.seq + '|' + it.w in stay]
    must = [it for it in good if ev[it.e].mark >= 2 or 1 <= ev[it.e].rg <= 6 or it.why == 'country' or it.w in BASIC_NUMBERS
            or it.seq + '|' + it.w in stay]
    kept = {id(it) for it in must}
    rest = sorted((it for it in good if id(it) not in kept), key=lambda it: (-usefulness(it, entries[it.e], ev[it.e]), it.seq))
    room = POOL_SIZE - len(must)
    log['cut'] = rest[room:]
    log['cut_at'] = usefulness(rest[room - 1], entries[rest[room - 1].e], ev[rest[room - 1].e]) if len(rest) >= room else None
    keep, following, log['undefined'] = must + rest[:room], rest[room:], []
    while True:
        keep.sort(key=lambda it: (-it.L, it.seq))
        define(d, keep, log)
        out = {id(it) for it in keep if not it.defs and not ev[it.e].hits}     # nothing to show on the back of the card
        if not out:
            break
        log['undefined'] += [it for it in keep if id(it) in out]
        keep = [it for it in keep if id(it) not in out] + following[:len(out)]
        following = following[len(out):]
    log['cut'] = following
    difficulty(keep, d, log)
    log['shares'] = text_shares(d, comps, keep)
    return keep


def as_words(items, d, log):
    ja, foreign, grammar, bound = log['shares']
    words = []
    for i, it in enumerate(items):
        w = {'id': it.seq + '|' + it.w, 'w': it.w, 'r': it.r, 'rs': it.rs,
             'z': round(math.log10(it.L * 1e9), 2), 'p': float('%.4g' % (it.L / ja)), 'rank': i + 1,
             'origin': it.origin, 'segs': [[s[0], s[1]] for s in it.segs], 'comps': it.comps,
             'b': round(it.b, 3), 'bs': it.bs, 'lv': it.lv, 'pos': pos_label(d['jm'][it.e])}
        if it.hr:
            w['hr'] = it.hr
        if it.est:
            w['est'] = True
        if it.w in ADULT:
            w['adult'] = True
        words.append(w)
    pool = sum(w['p'] for w in words)
    curve, run, marks = [], 0.0, {100, 200, 500, 1000, 1500, 2000, 3000, 4000, 5000, 7500, 10000, 12500, 15000, 17500, 20000, 25000, 30000, 35000}
    for w in words:
        run += w['p']
        if w['rank'] in marks or w['rank'] == len(words):
            curve.append([w['rank'], round(grammar / ja + run, 4)])
    meta = {
        'version': 3, 'jmdict': d['jmdate'], 'sources': list(LICENCES), 'licences': LICENCES,
        'counts': {'words': len(words), 'estimatedFrequency': sum(1 for w in words if w.get('est')),
                   'bands': dict(sorted(collections.Counter(w['lv'] for w in words).items())),
                   'origins': dict(collections.Counter(w['origin'] for w in words))},
        # shares of Japanese running text (Latin letters, digits, symbols left out). grammar, pool and
        # outside add up to 1; boundKanji is the part of outside that is a lone kanji inside a longer
        # word or a name (会社|員, 東京|都), which a reader of the pool words mostly understands
        'coverage': {'grammar': round(grammar / ja, 4), 'pool': round(pool, 4),
                     'outside': round(max(0.0, 1 - grammar / ja - pool), 4), 'boundKanji': round(bound / ja, 4)},
        # [number of words by rank, share of running text covered, grammar words included]
        'coverageCurve': curve,
        'bandNames': ['初級前半', '初級後半', '中級前半', '中級後半', '上級前半', '上級後半'],
        'difficulty': {k: v for k, v in W.items() if k not in ('grade', 'jlpt')},
    }
    return {'meta': meta, 'words': words}


def write_atomic(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix='.tmp')
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def write_defs(path, items, build_log):
    """defs.sqlite: open definitions, and the build's own log as JSON (table build).
    Easy definitions written by the project (src 'yomeru') are carried over from the
    file that is being replaced."""
    keep = []
    ids = {it.seq + '|' + it.w for it in items}
    if os.path.exists(path):
        old = sqlite3.connect('file:%s?mode=ro' % path, uri=True)
        try:
            keep = [r for r in old.execute("select word_id, src, kind, text, ord from defs where src='yomeru' and kind='easy'") if r[0] in ids]
        except sqlite3.Error:
            keep = []
        old.close()
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix='.tmp')
    os.close(fd)
    os.unlink(tmp)
    db = sqlite3.connect(tmp)
    db.execute('create table defs(word_id text not null, src text not null, kind text not null, text text not null, ord integer not null)')
    rows = [(it.seq + '|' + it.w, s, 'standard', t, i) for it in items for i, (s, t) in enumerate(it.defs)]
    db.executemany('insert into defs values (?,?,?,?,?)', rows + keep)
    db.execute('create index defs_word on defs(word_id, kind, ord)')
    db.execute('create table build(key text primary key, value text not null)')
    db.executemany('insert into build values (?,?)', [(k, json.dumps(v, ensure_ascii=False, sort_keys=True)) for k, v in sorted(build_log.items())])
    db.commit()
    db.execute('vacuum')
    db.close()
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    return len(rows), len(keep)


def build_log(d, items, log):
    """What the report needs besides the files themselves."""
    return {
        'dropped': log['dropped'], 'weak': {**{k: len(v) for k, v in log['weak'].items()}, 'no definition': len(log['undefined'])},
        'pool': {'candidates': log['candidates'], 'qualified': log['qualified'], 'cutAt': round(log['cut_at'], 2) if log['cut_at'] else None,
                 'belowCut': len(log['cut']), 'nearestBelow': [it.w for it in log['cut'][:60]]},
        'estimate': log['est_fit'], 'nounBase': log['noun_base'], 'names': len(log['also_names']),
        'verbs': sum(v.get('n', 0) for v in log['profiles'].values()), 'definitions': log['definition_stats'],
        'support': dict(collections.Counter(d['ev'][it.e].free for it in items)),
        'marked': sum(1 for it in items if d['ev'][it.e].mark >= 2 or 1 <= d['ev'][it.e].rg <= 6),
        'irregular': sum(1 for it in items if any(s[2] == 'irr' for s in it.segs)), 'shift': round(log['b_shift'], 2),
        'completeness': completeness(d, items, log)}


CHECK_WORDS = """食べる 学校 先生 水 今日 大きい 犬 日曜日 切符 郵便局 傘 掃除 約束 台所 届ける 経験 引っ越す 天気予報 以下 以外 数 王 蚊 カレー もう一度 生き方 直後
といった 何 役に立つ 日本 アメリカ 中国語 七 影響 比較 傾向 維持 環境 普及 概念 貢献 把握 慎重 促進 依存 妥協 矛盾 曖昧 抽象的 顕著 憂鬱 相撲 紅葉 土産 雪崩 老舗
逸脱 脆弱 斡旋 嗜好 躊躇 揶揄 払拭 凌駕 瓦解 稀有 辟易 喧騒 忖度 邂逅 訥弁 コーヒー パソコン インフラ コンプライアンス おろそか ますます""".split()


def report(outdir, localdir):
    """report.md, written from words.json, defs.sqlite and the local definitions."""
    with open(os.path.join(outdir, 'words.json'), encoding='utf-8') as f:
        doc = json.load(f)
    db = sqlite3.connect('file:%s?mode=ro' % os.path.join(outdir, 'defs.sqlite'), uri=True)
    B = {k: json.loads(v) for k, v in db.execute('select key, value from build')}
    opened = collections.defaultdict(set)
    nrows = 0
    for w, src, kind in db.execute('select word_id, src, kind from defs'):
        opened[w].add(src)
        nrows += 1
    db.close()
    local = collections.defaultdict(set)
    lrows, lsrc = 0, collections.Counter()
    if os.path.exists(os.path.join(localdir, 'defs.sqlite')):
        db = sqlite3.connect('file:%s?mode=ro' % os.path.join(localdir, 'defs.sqlite'), uri=True)
        for w, src, kind in db.execute('select word_id, src, kind from defs'):
            local[w].add(kind)
            lsrc[src] += 1
            lrows += 1
        db.close()
    M, words = doc['meta'], doc['words']
    by, N = {w['w']: w for w in words}, len(words)
    L = []
    add = L.append
    rated = 'ratings' in M

    add('# Word data report, version %s' % M['version'])
    add('')
    add('Written by `tools/build_words.py --report` from the finished files. Numbers are measured, except in "Read by eye", which was counted by hand. The first list had 22,000 words; this one has %s.' % format(N, ','))
    add('')
    add('## What is in the files')
    add('')
    add('- `words.json`: %d words, %d of them with an estimated frequency (`est: true`). Lowest Zipf value %.2f, tenth percentile %.2f, median %.2f.' % (
        N, M['counts']['estimatedFrequency'], min(w['z'] for w in words), sorted(w['z'] for w in words)[N // 10], sorted(w['z'] for w in words)[N // 2]))
    add('- `defs.sqlite`: %d open definition rows for %d words (Wiktionary %d words, Japanese WordNet %d). %d words have no open definition; `missing_defs.tsv` lists them.' % (
        nrows, len(opened), sum('jawiktionary' in v for v in opened.values()), sum('wnja' in v for v in opened.values()), sum(w['id'] not in opened for w in words)))
    if local:
        add('- `data/local/defs.sqlite`: %d rows from the user\'s dictionaries (%s). Words with an easy definition %d, with a standard one %d, with neither %d.' % (
            lrows, ', '.join('%s %d' % x for x in lsrc.most_common()), sum('easy' in v for v in local.values()), sum('standard' in v for v in local.values()), sum(w['id'] not in local for w in words)))
        add('- Words with no definition at all: %d.' % sum(w['id'] not in local and w['id'] not in opened for w in words))
    add('- Origins: ' + ', '.join('%s %d' % x for x in sorted(M['counts']['origins'].items())) + '.')
    add('')
    add('| band%s | words | b from | b to | median Zipf | easy | standard | open |' % (' (after the ratings)' if rated else ' (formula only)'))
    add('|---|---|---|---|---|---|---|---|')
    for lv in range(1, 7):
        g = [w for w in words if w['lv'] == lv]
        if g:
            add('| %d %s | %d | %.2f | %.2f | %.2f | %d%% | %d%% | %d%% |' % (
                lv, M['bandNames'][lv - 1], len(g), min(w['b'] for w in g), max(w['b'] for w in g), sorted(w['z'] for w in g)[len(g) // 2],
                *(round(100 * sum(map(t, g)) / len(g)) for t in (lambda w: 'easy' in local.get(w['id'], ()), lambda w: 'standard' in local.get(w['id'], ()), lambda w: w['id'] in opened))))
    add('')
    add('## How a word gets in')
    add('')
    add('1. **Candidates.** Every JMdict entry with tokens in wordfreq, a JMdict priority mark, a basic-word mark, or two of the four general dictionaries (三省堂, 新明解, 明鏡, 大辞林) behind it: %d after the filters below.' % B['pool']['candidates'])
    add('2. **Tied to the dictionaries.** An entry counts as listed when one of its spellings with one of its readings is a headword there, the parts of speech fit, and no other JMdict entry fits better. Loanwords are told apart by the printed original spelling (ロック: lock, rock).')
    add('3. **Qualifies** when two general dictionaries list it as a current, free word. Fewer are enough for common words that dictionaries leave out because they are transparent (研究者, 駐車場): a JMdict mark, or Zipf 3.0 without one. %d words qualify.' % B['pool']['qualified'])
    add('4. **Cut at %s words** by frequency, with small bonuses for JMdict marks and for each further dictionary, and 0.3 off for technical terms. Words marked as basic, one name for each country and the numbers are in whatever their count (%d words carry such a mark). The last word in has a score of %s; %d qualified words are below it, the nearest being %s.' % (
        format(N, ','), B['marked'], B['pool']['cutAt'], B['pool']['belowCut'], '、'.join(B['pool']['nearestBelow'][:25])))
    add('')
    add('General dictionaries that list the word as a free, current one: ' + ', '.join('%s of 4: %d' % (k, B['support'][k]) for k in sorted(B['support'], reverse=True)) + ' words.')
    add('')
    add('## Why common words were missing in the first list, and what changed')
    add('')
    L += WHY_MISSING.strip().split('\n')
    add('')
    add('## Completeness, measured from outside')
    add('')
    add('None of these lists decides what gets in by itself. A word counts as covered when any of its spellings belongs to a word in the pool (for predicates, also their inflected pieces).')
    add('')
    C = B['completeness']
    add('| list | words | covered | left out |')
    add('|---|---|---|---|')
    label = {'wordfreq': 'wordfreq tokens of Zipf 3.3 or more', '三省堂': '三省堂 ＊＊ and ＊', '新明解': '新明解 ＊＊ and ＊', '例解学習国語': '例解学習国語, school years 1 to 6'}
    for k in ('wordfreq', '三省堂', '新明解', '例解学習国語'):
        add('| %s | %d | %d (%.1f%%) | %d |' % (label[k], C[k]['size'], C[k]['covered'], 100 * C[k]['covered'] / C[k]['size'], C[k]['size'] - C[k]['covered']))
    add('')
    add('What is left, by group:')
    add('')
    for k in ('三省堂', '新明解', '例解学習国語'):
        add('- **%s:** ' % k + '; '.join('%s %d (%s)' % (g, len(v), ' '.join(v[:40]) + (' ...' if len(v) > 40 else '')) for g, v in sorted(C[k]['left'].items(), key=lambda x: -len(x[1]))))
    add('- **wordfreq:** ' + '; '.join('%s %d (%s)' % (g, len(v), ' '.join(v[:45]) + (' ...' if len(v) > 45 else '')) for g, v in sorted(C['wordfreq']['left'].items(), key=lambda x: -len(x[1]))))
    add('')
    L += LEFT_OUT.strip().split('\n')
    add('')
    add('Left out by the rules before the cut (entries): ' + ', '.join('%s %d' % x for x in sorted({**B['dropped'], **B['weak']}.items(), key=lambda x: -x[1])) + '.')
    add('')
    add('## Coverage')
    add('')
    c = M['coverage']
    add('Shares of Japanese running text in wordfreq (Latin letters, digits and symbols left out): grammar words %.1f%%, this pool %.1f%%, everything else %.1f%%. Of the last, %.1f points are lone kanji inside longer words and names (会社|員, 東京|都). They are no longer credited to a word, which is why the total is lower than in version 1.' % (100 * c['grammar'], 100 * c['pool'], 100 * c['outside'], 100 * c['boundKanji']))
    add('')
    add('| words by rank | text covered |')
    add('|---|---|')
    for n, x in M['coverageCurve']:
        add('| %d | %.1f%% |' % (n, 100 * x))
    add('')
    add('For comparison, Sato (2014, table 3) needs 987 short-unit words for 75%, 3,108 for 85% and 6,165 for 90% of book text. Our curve is lower because names and bound kanji count as not covered.')
    add('')
    add('## Method')
    add('')
    add('1. **Tokens to words.** wordfreq counts MeCab (ipadic) pieces, for example 食べ, 食べる, 食べれ. Every spelling of every JMdict entry is a component with an inflection profile; token counts are shared out by EM (a Poisson mixture). Profiles start from the class average, learned from %d verbs and adjectives whose pieces belong to nobody else. JMdict marks and the dictionaries are the prior between homographs. A predicate may not exceed %.0f times what its dictionary form suggests.' % (B['verbs'], DICT_CAP))
    add('2. **Lone kanji.** In Tatoeba and the running text of four dictionaries, the share of each kanji that stands alone is measured (王 0.7, 客 0.8, 員 0.05, 系 0.03). Only that share of its tokens counts as the word.')
    add('3. **Nouns that look like verb stems** (思い, 示し): the token is split by what follows it. を が は の follow a plain noun %.0f%% of the time, ます た て and other endings follow a pure verb stem %.0f%% of the time.' % (100 * B['nounBase'][0], 100 * B['nounBase'][1]))
    add('4. **Written form.** Kanji by token count, okurigana by count with weight for the form the dictionaries print first (申し込み, not 申込, which owes its count to 申込書); kana or kanji by count.')
    add('5. **Reading.** First JMdict reading allowed for that form. When several entries share a form, %d hand decisions apply, otherwise count and dictionary marks decide. `hr` lists readings of the losing entries (辛い: つらい).' % (len(HOMOGRAPH) + len(WINNER)))
    f = B['estimate']
    add('6. **Guessed frequency** (`est`), for words that MeCab never leaves whole (誕生日, 役に立つ): least squares on counts in Tatoeba, in the dictionaries and in Wiktionary, newspaper rank, pieces and dictionary marks. Error on held-out words (sd, Zipf units): ' + ', '.join('%s %.2f (%d words)' % (k, f[k]['sd'], f[k]['n']) for k in sorted(f)) + '. The guess is then lowered by %.2f.' % EST_SHIFT)
    add('7. **Names.** %d words that JMnedict also lists as a person\'s name and that are far more frequent on the web than in prose (葵, 楓) had their frequency capped.' % B['names'])
    add('8. **Alignment.** Cheapest path over KANJIDIC2 readings with rendaku, small っ, okurigana, sound changes; 熟字訓 stay in one piece (%d words have an irregular piece).' % B['irregular'])
    add('9. **Open definitions.** As in version 1: Wiktionary sections only when reading or kanji fit; "same as X" is followed (%d resolved, %d dropped); WordNet only when its English members match a JMdict gloss.' % (B['definitions'].get('pointer resolved', 0), B['definitions'].get('pointer dropped', 0)))
    add('10. **Local definitions** (`tools/build_local_defs.py`): one entry per dictionary, chosen by spelling, reading, part of speech and, for loanwords, original spelling; at most five senses each, main sense first; examples, labels and marks removed; a definition that only points elsewhere is followed.')
    add('')
    add('## Difficulty `b`')
    add('')
    add('`b` starts as a sum of expert weights%s; the weights below are judgement, not fitted to learners.' % (' and was then combined with teacher levels, school years and dictionary marks by `tools/rate_words.py` (see `data/local/ratings_report.md`)' if rated else ''))
    add('')
    add('| part | weight | meaning and reason |')
    add('|---|---|---|')
    for k, v in W.items():
        vv = ', '.join('%s: %s' % (a if a else 'none', b) for a, b in v.items()) if isinstance(v, dict) else v
        add('| %s | %s | %s |' % (k, vv, WEIGHT_NOTE.get(k, '').format(c1=len(COURSE_1), c2=len(COURSE_2))))
    add('')
    add('### Check by eye')
    add('')
    add('| word | reading | band | b | Zipf | rank |')
    add('|---|---|---|---|---|---|')
    for t in CHECK_WORDS:
        w = by.get(t)
        add('| %s | %s | %s | %s | %s | %s |' % ((t, w['r'], w['lv'], '%.2f' % w['b'], '%.2f%s' % (w['z'], ' est' if w.get('est') else ''), w['rank']) if w else (t, 'not in the pool', '', '', '', '')))
    add('')
    L += AUDIT.strip().split('\n')
    add('')
    return '\n'.join(L)


WEIGHT_NOTE = {
    'freq': 'per Zipf unit below 4. Frequency is the best single sign (Nation 1990, in Sato 2014)',
    'z_floor': 'Zipf is clipped below this', 'z_ceil': 'Zipf is clipped above this',
    'grade': 'by school grade, 70% hardest kanji and 30% mean; half of the kanji cost',
    'jlpt': 'by old JLPT kanji level, the order foreign learners meet kanji; the other half',
    'kanji_freq': 'at most, for the rarest kanji by newspaper rank (KANJIDIC2)',
    'long_kanji': 'three or more kanji: the tokeniser splits such words, so their counts are too low, and most are built from known words',
    'adverb': 'adverbs and connectives (not course words): common in text, but the meaning is hard to pin down', 'irregular': '熟字訓 or a reading outside KANJIDIC2',
    'sound_change': 'rendaku, small っ, dropped okurigana', 'rare_reading': 'at most, when under 25% of pool words with that kanji use the reading',
    'kango': 'Sino-Japanese words mark harder text (Lee & Hasebe 2016, as cited in DESIGN.md)', 'wago': 'native words mark easier text (same source)',
    'mixed': 'reference', 'gairaigo': 'loanwords; depends on the first language, so `bs` is raised',
    'kana_only': 'native word with no kanji to hint at the meaning',
    'course1': 'in a hand-written list of {c1} first-course words', 'course2': 'in a hand-written list of {c2} later beginner words',
    'basic': 'marked ichi1 in JMdict (basic word list)', 'unlisted': 'no JMdict priority mark',
    'everyday': 'under everyday WordNet categories (body, food, clothes, home, weather); half of it below Zipf 3.2, none below 2.8, not added to course words',
    'formal': 'first sense marked formal, dated, historical, poetic, rare', 'field': 'first sense marked as a technical term',
    'slang': 'first sense marked slang, colloquial, derogatory', 'yoji': '四字熟語'}

WHY_MISSING = """
(to be written)
"""
LEFT_OUT = """
(to be written)
"""
AUDIT = """
(to be written)
"""


def main(argv):
    def opt(name, default):
        return argv[argv.index(name) + 1] if name in argv else default
    cache = opt('--cache', None)
    outdir = opt('--out', os.path.join(ROOT, 'data', 'build'))
    localdir = opt('--local', os.path.join(ROOT, 'data', 'local'))
    os.makedirs(outdir, exist_ok=True)
    if '--report' in argv:                        # after the ratings and the local definitions
        write_atomic(os.path.join(outdir, 'report.md'), report(outdir, localdir))
        return None
    d = load_all(cache)
    log = {}
    items = build(d, log)
    doc = as_words(items, d, log)
    nrows, neasy = write_defs(os.path.join(outdir, 'defs.sqlite'), items, build_log(d, items, log))
    write_atomic(os.path.join(outdir, 'words.json'), json.dumps(doc, ensure_ascii=False, separators=(',', ':')))
    miss = sorted(log['no_definition'], key=lambda it: (-it.L, it.seq))
    write_atomic(os.path.join(outdir, 'missing_defs.tsv'), 'word_id\tw\tr\tzipf\n' + ''.join(
        '%s|%s\t%s\t%s\t%.2f\n' % (it.seq, it.w, it.w, it.r, math.log10(it.L * 1e9)) for it in miss))
    write_atomic(os.path.join(outdir, 'report.md'), report(outdir, localdir))
    print(json.dumps({'words': len(doc['words']), 'defs': nrows, 'easy': neasy, 'coverage': doc['meta']['coverage']}, ensure_ascii=False))
    return d, items, doc, log


if __name__ == '__main__':
    main(sys.argv[1:])
