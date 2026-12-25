#!/usr/bin/env python3
"""Pack everything the app reads into ios/Yomeru/Resources/pack.sqlite.

Run:  python3 -I ios/tools/pack.py [--words N] [--out DIR] [--plain FILE]

Two steps: a plain database with a row for everything, then `squeeze`, which stores the same in a fifth of the space.
--plain keeps the first one, for tools/meanings.py and for looking things up.

Reads data/build/words.json and defs.sqlite, data/local/sentences.sqlite, data/local/defs.sqlite and the
kanji readings of ~/Documents/yomu. A missing input is left out and named in the summary. Everything read is data: it is
checked, stripped of markup and stored as plain text. Python standard library only.
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import unicodedata
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, 'data')
KANJI_DB = os.path.expanduser('~/Documents/yomu/Yomu/Resources/dict.sqlite')
FORMAT = 4
LABEL = {
    'rgko12': '例解学習国語辞典 第十二版', 'sankoku8': '三省堂国語辞典 第八版', 'smk8': '新明解国語辞典 第八版',
    'meikyo2': '明鏡国語辞典 第二版', 'daijirin2': '大辞林 第四版', 'jawiktionary': 'ウィクショナリー日本語版',
    'wnja': '日本語ワードネット', 'yomeru': 'よめる', 'tatoeba': 'Tatoeba', 'subtitles': 'OpenSubtitles', 'ted': 'TED', 'web': 'FineWeb2', 'wikipedia': 'Wikipedia', 'kaishi': 'Kaishi 1.5k', 'eggrolls': 'eggrolls JLPT10k',
}
DEF_ORDER = ['sankoku8', 'rgko12', 'yomeru', 'smk8', 'meikyo2', 'daijirin2', 'jawiktionary', 'wnja']
KINDS = ('easy', 'standard')  # the meanings of one dictionary, one sentence each, are kept for each

SCHEMA = """
create table meta(key text primary key, value text not null) without rowid;
create table word(ix integer primary key, id text not null, w text not null, r text not null, rs text not null, z real not null,
  p real not null, b real not null, bs real not null, lv integer not null, origin text not null, segs text not null,
  comps text not null, pos text not null, adult integer not null, est integer not null,
  xt real, xg real, xkg real, xkf real, xz real);
create table source(id integer primary key, kind text not null, label text not null);
create table def(word integer not null, easy integer not null, source integer not null, text text not null, furi text not null, ord integer not null,
  primary key(word, easy desc, ord)) without rowid;
create table sent(id integer primary key, text text not null, furi text not null, source integer not null, ref text not null,
  chars integer not null, fragment integer not null, toks text not null, adult integer not null);
create table use(word integer not null, sent integer not null, start integer not null, len integer not null, q real not null, class integer not null,
  easy integer not null, standard integer not null, own integer not null, primary key(word, sent)) without rowid;
create table kanji(c text primary key, yomi text not null, grade integer not null, ord integer not null) without rowid;
"""

BAD = {'Cc', 'Cf', 'Co', 'Cs', 'Cn', 'Zl', 'Zp'}


def clean(s):
    """Plain text: no tags, no control or invisible characters."""
    s = re.sub(r'<[^<>]{0,200}>', '', s.replace('\n', ' ').replace('\t', ' '))
    return ''.join(c for c in s if unicodedata.category(c) not in BAD).strip()


def is_clean(s):
    return not re.search(r'</?[A-Za-z][^<>]*>', s) and all(unicodedata.category(c) not in BAD for c in s)


def opened(path):
    if not os.path.exists(path):
        return None
    db = sqlite3.connect('file:%s?mode=ro' % path.replace('?', '%3f').replace('#', '%23'), uri=True)
    db.row_factory = sqlite3.Row
    return db


def columns(db, table):
    return {r[1] for r in db.execute('pragma table_info(%s)' % table)}


POINTER = re.compile(r'^.{0,8}「[^」]+」(と同じ|の略|の略語|の略称|の変化|の転|のなまり)。$')


def only_kana(w):
    """Has kana and no kanji: anyone can sound it out, so reading it says little about the person. Not in the app (the user, 2026-12-24)."""
    return bool(re.search('[ぁ-ゖァ-ヺ]', w) and not re.search('[\u3400-\u9fff々\U00020000-\U0003ffff]', w))


def one_sentence(text, furi, names=()):
    """Without a sentence that is only the word itself (`names`): '城の正面。追手。' for 追手. The first sentence that explains the word, with its part of the furigana: '「カツレツ」の略。' alone explains nothing."""
    ends, depth = [0], 0
    for i, c in enumerate(text):
        depth = max(0, depth + (c in '（「『〈［') - (c in '）」』〉］'))
        if c in '。！？' and depth == 0:
            ends.append(i + 1)
    if ends[-1] < len(text):
        ends.append(len(text))
    parts = list(zip(ends, ends[1:]))
    parts = [(a, b) for a, b in parts if text[a:b].rstrip('。') not in names] or parts
    k = next((k for k, (a, b) in enumerate(parts) if not POINTER.match(text[a:b])), 0)
    a, b = parts[k]
    # 'みんな。すっかり。' is one explanation in two words: 'みんな、すっかり。'
    short = lambda x, y: text[y - 1] == '。' and len(re.sub(r'^（[^）]*）', '', text[x:y])) <= 8
    while short(a, b) and k + 1 < len(parts) and parts[k + 1][0] == b and short(*parts[k + 1]):
        k += 1
        b = parts[k][1]
    text = ''.join('、' if c == '。' and n + 1 in ends and a < n + 1 < b else c for n, c in enumerate(text))
    out, at = [], 0
    for line in furi.split('\n') if furi else []:
        t, reading = line.split('\t')
        t = text[at:at + len(t)]
        kept = t[max(0, a - at):max(0, b - at)]
        if kept:
            out.append('%s\t%s' % (kept, reading if kept == t else ''))
        at += len(t)
    return text[a:b], '\n'.join(out)


def pairs(value):
    """[[text, reading], ...] as 'text TAB reading' lines, or None when it is not usable."""
    try:
        rows = json.loads(value) if isinstance(value, str) else value
        rows = [(str(a), str(b or '')) for a, b in rows]
    except (ValueError, TypeError):
        return None
    if not all(is_clean(a) and is_clean(b) for a, b in rows):
        return None
    return '\n'.join('%s\t%s' % x for x in rows)


def u16(s):
    return len(s.encode('utf-16-le')) // 2


PACKED = """
create table meta(key text primary key, value text not null) without rowid;
create table source(id integer primary key, kind text not null, label text not null);
create table kanji(c text primary key, yomi text not null, grade integer not null, ord integer not null) without rowid;
create table col(name text primary key, data blob not null) without rowid;
create table chunk(id integer primary key, data blob not null);
"""
COLUMNS = ('id', 'w', 'r', 'origin', 'comps', 'z', 'p', 'b', 'bs', 'lv', 'adult', 'xt', 'xg', 'xkg', 'xkf', 'xz', 'asks')
CHUNK = 64 * 1024


def deflate(text):
    """The length of the UTF-8 text in 4 bytes, then the text as raw deflate, which iOS reads by itself."""
    data = text.encode()
    c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    return len(data).to_bytes(4, 'little') + c.compress(data) + c.flush()


def inflate(blob):
    data = zlib.decompress(blob[4:], -15)
    assert len(data) == int.from_bytes(blob[:4], 'little')
    return data.decode()


def tight(furi):
    """'text TAB reading' lines -> text, or text 02 reading, each ended by 01."""
    return ''.join(t + ('\2' + r if r else '') + '\1' for t, r in (x.split('\t') for x in furi.split('\n'))) if furi else ''


def loose(s):
    return '\n'.join('%s\t%s' % (*x.split('\2'), '')[:2] for x in s.split('\1')[:-1])


def squeeze(db, path):
    """The word list as one compressed text per column, a line per word. Everything else about a word is one record: its spelling
    and part of speech, a line per definition (D) and a line per sentence (S). Records of neighbours share a compressed chunk
    named after its first word. A sentence of two words is stored with both. Its text is the joined furigana and its id
    comes from the text, so neither is stored."""
    out = sqlite3.connect(path)
    out.execute('pragma page_size=4096')
    out.executescript(PACKED)
    for table in ('meta', 'source', 'kanji'):
        rows = db.execute('select * from %s' % table).fetchall()
        if rows:
            out.executemany('insert into %s values(%s)' % (table, ','.join('?' * len(rows[0]))), rows)
    for name in COLUMNS:
        value = {'r': "case when r = w then '' else r end", 'asks': 'ix in (select word from use)'}.get(name, name)
        cells = ['' if v is None else repr(v) if isinstance(v, float) else str(v) for v, in db.execute('select %s from word order by ix' % value)]
        assert not any('\n' in c for c in cells)
        out.execute('insert into col values(?,?)', (name, deflate('\n'.join(cells))))

    sent = {r[0]: r[1:] for r in db.execute('select id, text, furi, source, fragment, toks, chars from sent')}
    defs, use = {}, {}
    for word, *r in db.execute('select word, easy, source, ord, furi, text from def order by word, easy desc, ord'):
        defs.setdefault(word, []).append(r)
    for word, *r in db.execute('select word, sent, start, len, q, class, easy, standard, own from use order by word, sent'):
        use.setdefault(word, []).append(r)
    records, size, first = [], 0, 0

    def flush(after):
        nonlocal records, size, first
        if records:
            out.execute('insert into chunk values(?,?)', (first, deflate('\0'.join(records))))
        records, size, first = [], 0, after

    for ix, segs, rs, pos in db.execute('select ix, segs, rs, pos from word order by ix'):
        lines = ['\t'.join((tight(segs), rs.replace('\t', '\1'), pos))]
        for easy, source, order, furi, text in defs.get(ix, []):
            lines.append('D%d,%d,%d\t%s' % (easy, source, order, tight(furi or text + '\t')))
        for sid, start, n, q, cls, easy, standard, own in use.get(ix, []):
            text, furi, source, fragment, toks, chars = sent[sid]
            assert sid == int.from_bytes(hashlib.sha256(text.encode()).digest()[:8], 'big') >> 11 and chars == u16(text)
            assert loose(tight(furi)) == furi and ''.join(x.split('\t')[0] for x in furi.split('\n')) == text
            # Each word of the sentence: distance from the end of the one before, length, word, kind and maybe difficulty.
            at, near = 0, []
            for t in filter(None, toks.split(';')):
                f = t.split(',')
                near.append(','.join([str(int(f[0]) - at)] + f[1:]))
                at = int(f[0]) + int(f[1])
            lines.append('S%d,%d,%r,%d,%d,%d,%d,%d,%d\t%s\t%s' % (start, n, q, cls, easy, standard, own, source, fragment, tight(furi), ';'.join(near)))
        record = '\n'.join(lines)
        assert '\0' not in record and all(x.count('\t') == {'D': 1, 'S': 2}[x[0]] for x in lines[1:]) and lines[0].count('\t') == 2
        records.append(record)
        size += len(record.encode())
        if size >= CHUNK:
            flush(ix + 1)
    flush(0)
    out.commit()
    n = sum(inflate(d).count('\0') + 1 for d, in out.execute('select data from chunk'))
    assert n == db.execute('select count(*) from word').fetchone()[0]
    out.execute('vacuum')
    assert out.execute('pragma integrity_check').fetchone()[0] == 'ok'
    out.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--words', type=int, default=0, help='only the N most useful words')
    ap.add_argument('--data', default=DATA, help='another data folder, for tests')
    ap.add_argument('--out', default=os.path.join(ROOT, 'ios', 'Yomeru', 'Resources'))
    ap.add_argument('--plain', default='', help='keep the plain database here')
    a = ap.parse_args()
    data_dir = a.data
    os.makedirs(a.out, exist_ok=True)
    left_out, dropped = [], {}

    def drop(why):
        dropped[why] = dropped.get(why, 0) + 1

    raw = open(os.path.join(data_dir, 'build', 'words.json'), 'rb').read()
    file = json.loads(raw)
    words = sorted(file['words'], key=lambda w: w['rank'])
    kana = {w['id']: w['b'] for w in words if only_kana(w['w'])}  # still known to the sentences, by their difficulty
    words = [w for w in words if w['id'] not in kana]
    dropped['words without kanji'] = len(kana)
    if a.words:
        words = words[:a.words]
    index = {w['id']: i for i, w in enumerate(words)}
    assert len(index) == len(words), 'word ids are not unique'

    part = os.path.join(a.out, 'pack.sqlite.part')
    plain = a.plain or os.path.join(DATA, 'build', 'pack_plain.sqlite.part')
    for path in (part, plain):
        if os.path.exists(path):
            os.remove(path)
    db = sqlite3.connect(plain)
    db.executescript(SCHEMA)

    sources = {}

    def source(kind, label):
        return sources.setdefault((kind, label), len(sources) + 1)

    # definitions: the local file first, then the open one
    defs = {}
    for path in ('local', 'build'):
        d = opened(os.path.join(data_dir, path, 'defs.sqlite'))
        if not d:
            left_out.append('data/%s/defs.sqlite' % path)
            continue
        furi = 'furi' if 'furi' in columns(d, 'defs') else "''"
        for r in d.execute('select word_id, src, kind, text, ord, %s furi from defs order by word_id, ord' % furi):
            if r['word_id'] in index and r['kind'] in KINDS:
                text = clean(r['text'])
                if text:
                    f = pairs(r['furi']) if r['furi'] else None
                    if f and ''.join(x.split('\t')[0] for x in f.split('\n')) != text:
                        f = None
                    defs.setdefault((index[r['word_id']], r['kind']), {}).setdefault(r['src'], {}).setdefault(text, (r['ord'], f or ''))
        d.close()
    # our own: common words the children's dictionary lacks, and from level 4 on words a cross-reference got wrong
    with open(os.path.join(ROOT, 'tools', 'easy_defs.tsv'), encoding='utf-8') as own:
        for line in own:
            if line.startswith('#'):
                continue
            wid, marked = line.rstrip('\n').split('\t')
            if wid not in index:
                continue
            ix, common = index[wid], words[index[wid]]['lv'] <= 3
            if not (common and (ix, 'easy') in defs):
                parts = [(a or c, b) for a, b, c in re.findall(r'\{([^|}]*)\|([^}]*)\}|([^{}]+)', marked)]
                for kind in KINDS[:1] if common else KINDS:
                    defs[ix, kind] = {'yomeru': {''.join(a for a, _ in parts): (0, pairs(parts))}}
    # modern names (tools/add_more.py): one sentence each in data/local/names.tsv
    more, tsv = os.path.join(ROOT, 'data', 'build', 'more.json'), os.path.join(data_dir, 'local', 'names.tsv')
    if os.path.exists(more) and os.path.exists(tsv):
        with open(more, encoding='utf-8') as f, open(tsv, encoding='utf-8') as g:
            lines = [l.rstrip('\n').split('\t') for l in g]
            for wid, src in json.load(f).items():
                if 'names' in src and wid in index and (index[wid], 'standard') not in defs:
                    defs[index[wid], 'standard'] = {'yomeru': {clean(lines[src['names']][4]): (0, '')}}
    # 三省堂 sends a second reading to the first one (好き ずき -> すき): it has the same meaning
    same = {}
    for ix, w in enumerate(words):
        if (ix, 'standard') in defs or (ix, 'easy') in defs:
            same.setdefault(w['w'], ix)
    for ix, w in enumerate(words):
        if (ix, 'standard') not in defs and (ix, 'easy') not in defs and w['w'] in same:
            for kind in KINDS:
                if (same[w['w']], kind) in defs:
                    defs[ix, kind] = defs[same[w['w']], kind]
    # 三省堂 explains every word it has; the easy text of another dictionary shows only where 三省堂 lacks the meaning of the sentence
    sankoku = set()
    has_def, meanings = set(), {}  # meanings: (word, easy) -> {text: ord}
    order = {s: i for i, s in enumerate(DEF_ORDER)}
    for (ix, kind), by in defs.items():
        # the first dictionary that explains the word, its meanings in its order; one that only names another word comes last
        found, names = [], {words[ix]['w'], words[ix]['r']}
        for src in sorted(by, key=lambda s: (order.get(s, 99), s)):
            rows = [(*one_sentence(t, f, names), one_sentence(t, f)[0]) for t, (_, f) in sorted(by[src].items(), key=lambda x: x[1][0])]
            found.append((src, [x for x in rows if not POINTER.match(x[0]) and x[0].rstrip('。') not in names], rows))
        src, good, rows = next((x for x in found if x[1]), found[0])
        if kind == 'easy' and not good and (ix, 'standard') in defs:
            continue
        kept = meanings.setdefault((ix, int(kind == 'easy')), {})
        n = len(set(kept.values()))
        for text, f, before in good or rows[:1]:
            if text not in kept and n < 9:
                db.execute('insert into def values(?,?,?,?,?,?)', (ix, int(kind == 'easy'), source('dictionary', LABEL.get(src, src)), text, f, n))
                kept[text] = n
                n += 1
            if text in kept:
                kept.setdefault(before, kept[text])  # meanings.tsv names a meaning by this text
        has_def.add(ix)
        if kind == 'standard' and src == 'sankoku8':
            sankoku.add(ix)
    # which meaning a sentence uses (ios/tools/meanings.py); the first one where nothing is known, -1 where none of a dictionary's fits
    chosen, misused = {}, set()  # misused: only a name or another word there
    tags = os.path.join(data_dir, 'local', 'meanings.tsv')
    if os.path.exists(tags):
        with open(tags, encoding='utf-8') as f:
            for line in f:
                x = line.rstrip('\n').split('\t')
                if len(x) == 5 and x[0] in index:
                    ix, sent, easy, standard, own = index[x[0]], int(x[1]), *x[2:]
                    if own == '×':
                        misused.add((ix, sent))
                    elif own and not easy and not standard:  # no dictionary has it: a meaning in Claude's words
                        easy = own = one_sentence(clean(own), '')[0]
                        kept = meanings.setdefault((ix, 1), {})
                        if own not in kept:
                            n = len(set(kept.values()))
                            db.execute('insert into def values(?,?,?,?,?,?)', (ix, 1, source('dictionary', 'Claude'), own, '', n))
                            kept[own] = n
                    chosen[ix, sent] = (easy, standard)

    def which(ix, sent, own=None):
        """(easy meaning, standard meaning, is it known to be the right one?)"""
        several = len(set(meanings.get((ix, 0), {}).values())) > 1
        if own is not None:  # the dictionary's own example
            k = meanings.get((ix, 0), {}).get(one_sentence(clean(own), '')[0])
            return -1, k or 0, k is not None
        picked = chosen.get((ix, sent))
        if not picked or not any(picked) or (ix in sankoku and picked[1] and picked[1] not in meanings[ix, 0]):
            return -1 if ix in sankoku else 0, 0, not several
        easy, standard = found(ix, picked)
        if ix in sankoku and standard >= 0:
            return -1, standard, True
        return easy, standard, ix not in sankoku

    def found(ix, picked):
        return tuple(meanings.get((ix, e), {}).get(t, 0) if t else -1 for t, e in zip(picked, (1, 0)))

    # sentences
    uses, with_use = 0, set()
    bank = opened(os.path.join(data_dir, 'local', 'sentences.sqlite'))
    if bank:
        tables = {r[0] for r in bank.execute("select name from sqlite_master where type='table'")}
        books = {r['id']: (r['title'], r['author']) for r in bank.execute('select * from book')} if 'book' in tables else {}
        ids, seen = {}, {}
        for r in bank.execute('select * from sent'):
            text, furi, keys = r['text'], pairs(r['furi']), r.keys()
            if not is_clean(text) or furi is None or ''.join(x.split('\t')[0] for x in furi.split('\n')) != text:
                drop('sentences with markup or broken furigana')
                continue
            toks = []
            for t in json.loads(r['toks']):
                start, n, wid, kind = int(t[0]), int(t[1]), t[2], int(t[3])
                b = float(t[4]) if len(t) > 4 and t[4] is not None else kana.get(wid)
                b = '' if b is None else ',%g' % b
                toks.append('%d,%d,%d,%d%s' % (start, n, index.get(wid, -1), kind, b))
            book = books.get(r['ref'].split('#')[0]) if r['src'] == 'book' else None
            src = source('book', '%s『%s』' % (clean(book[1]), clean(book[0]))) if book else source(r['src'], LABEL.get(r['src'], clean(r['src'])))
            # The id comes from the text, so that the log still means the same sentence after the bank is rebuilt.
            sid = int.from_bytes(hashlib.sha256(text.encode()).digest()[:8], 'big') >> 11
            if sid in seen:
                assert seen[sid][2][1] == text, 'two sentences share an id'
                ids[r['id']] = seen[sid]  # the same text from another place: its uses belong to the first
                continue
            ids[r['id']] = seen[sid] = (sid, u16(text), (sid, text, furi, src, clean(r['ref']), r['chars'], r['fragment'], ';'.join(toks),
                                             r['adult'] if 'adult' in keys else 0))
        used, rows = {}, {}
        for r in bank.execute('select * from use order by own is null, rowid'):
            ix, s = index.get(r['word_id']), ids.get(r['sent_id'])
            if ix is None or s is None:
                continue
            if not (0 <= r['start'] and r['len'] > 0 and r['start'] + r['len'] <= s[1]):
                drop('uses outside their sentence')
                continue
            if (ix, s[0]) in misused:
                drop('uses that are only a name')
                continue
            cls = r['class'] if 'class' in r.keys() else 1
            easy, standard, sure = which(ix, s[0], r['own'])
            rows.setdefault(ix, {}).setdefault(s[0], (sure, r['own'] is not None, s[2], (r['start'], r['len'], r['q'], cls, easy, standard)))
        # A sentence whose meaning is not known to be the one shown is left out when the word has another one.
        for ix, by in rows.items():
            certain = {k: v for k, v in by.items() if v[0]}
            for sid, (_, own, row, x) in (certain or by).items():
                db.execute('insert into use values(?,?,?,?,?,?,?,?,?)', (ix, sid, *x, int(own)))
                uses += 1
                with_use.add(ix)
                used[sid] = row
            if certain and len(certain) < len(by):
                dropped['uses with an uncertain meaning'] = dropped.get('uses with an uncertain meaning', 0) + len(by) - len(certain)
        for sid in sorted(used):
            db.execute('insert into sent values(?,?,?,?,?,?,?,?,?)', used[sid])
        n_sent = len(used)
        bank.close()
    else:
        n_sent = 0
        left_out.append('data/local/sentences.sqlite')

    for i, w in enumerate(words):
        x = w.get('x') or {}
        for key in ('id', 'w', 'r'):
            assert is_clean(w[key]) and w[key], 'bad word %r' % w['id']
        db.execute('insert into word values(%s)' % ','.join('?' * 21), (
            i, w['id'], w['w'], w['r'], '\t'.join(w.get('rs') or []), w['z'], w['p'], w['b'], w['bs'], 7 if w.get('far') else w['lv'], w['origin'],
            pairs(w['segs']) or '%s\t%s' % (w['w'], w['r']), '\t'.join(w['comps']), clean(w['pos']), int(bool(w.get('adult'))), int(bool(w.get('est'))),
            *(x.get(k) for k in ('t', 'g', 'kg', 'kf', 'z'))))

    # kanji readings (KANJIDIC2)
    kanji = opened(KANJI_DB)
    need = {c for w in words for c in w['w'] if '\u3400' <= c <= '\u9fff'}
    # One line per school year: 1 to 6 in the order of 学年別漢字配当表, then the rest of 常用漢字表 in its order.
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'school_order.txt'), encoding='utf-8') as f:
        school = {c: (year, i) for year, line in enumerate(f, 1) for i, c in enumerate(line.strip())}
    if kanji:
        for r in kanji.execute('select c, data from kanji'):
            if r['c'] in need:
                d = json.loads(r['data'])
                yomi = '\n'.join(clean(' '.join(d.get(k) or [])) for k in ('on', 'kun'))
                db.execute('insert into kanji values(?,?,?,?)', (r['c'], yomi, *school.get(r['c'], (8, 0))))
        kanji.close()
    else:
        left_out.append('kanji readings')

    db.executemany('insert into source values(?,?,?)', [(i, k, l) for (k, l), i in sources.items()])
    meta = {
        'format': FORMAT, 'words_sha': hashlib.sha256(raw + str(a.words).encode() + b'-kana').hexdigest()[:16], 'words': len(words), 'sentences': n_sent,
        'uses': uses, 'left_out': ', '.join(left_out),
    }
    db.executemany('insert into meta values(?,?)', [(k, str(v)) for k, v in meta.items()])
    db.commit()
    squeeze(db, part)
    db.close()
    os.replace(part, os.path.join(a.out, 'pack.sqlite'))
    if not a.plain:
        os.remove(plain)
    print('pack.sqlite %.1f MB' % (os.path.getsize(os.path.join(a.out, 'pack.sqlite')) / 1e6))
    print('%d words, %d without a definition, %d without a sentence; %d sentences, %d uses' % (
        len(words), len(words) - len(has_def), len(words) - len(with_use), n_sent, uses))
    for why, n in dropped.items():
        print('dropped: %s: %d' % (why, n))
    if left_out:
        print('left out, not there yet:', ', '.join(left_out))
    return 0


if __name__ == '__main__':
    sys.exit(main())
