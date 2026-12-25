"""Compare learners.sqlite with the raw files, by a second route that shares no code with build.py.

    uv run --quiet --python 3.13 --with pyarrow python -I /Users/yuta/Documents/yomeru/tools/learners/check.py [how many people, default 5] [seed, default 20261223]

People are drawn at random with a fixed seed from those with reviews. For each: number of reviews, their order and every value,
review numbers per card, removed history, first answers (rating, day, time, order), counts in person. Any difference is printed.
"""
import sqlite3, sys, os, json, random, collections, pyarrow.parquet as pq
SRC = '/private/tmp/claude-501/s/011021304471/scratchpad/srsdata/'; DB = '/Users/yuta/Documents/yomeru/data/local/learners/learners.sqlite'
num = int(sys.argv[1]) if len(sys.argv) > 1 else 5; seed = int(sys.argv[2]) if len(sys.argv) > 2 else 20261223
db = sqlite3.connect('file:%s?mode=ro' % DB, uri=True); q = lambda s, *a: db.execute(s, a).fetchall()
deck_cards = {}; deck_notes = {}
for name in ('core2000_sorted', 'core2k6k_optimized', 'core2.3k_v3', 'tango_n5', 'kic_2026', 'dl_japanese_vocab'):
    d = sqlite3.connect('file:%sdecks/%s.apkg.sqlite?mode=ro&immutable=1' % (SRC, name), uri=True)
    for c, n in d.execute('select id, nid from cards'): deck_cards[c] = n
    for n, f in d.execute('select id, flds from notes'): deck_notes[n] = deck_notes.get(n, '') + chr(31) + f       # a note can be printed differently in two decks
meta = dict(q('select key, value from meta')); words = open(meta['words_json_path'], 'rb').read(); hira = lambda s: ''.join(chr(ord(c) - 96) if '\u30a1' <= c <= '\u30f6' else c for c in s)
people = [r[0] for r in q('select user from person where n_rev > 0 order by user')]; draw = random.Random(seed).sample(people, min(num, len(people)))
print('people drawn', draw if num <= 10 else num, 'seed', seed); wrong = 0; done = collections.Counter()
def tell(ok, *what):
    global wrong
    if not ok: wrong += 1; print('   DIFFERENT', *what)
import hashlib
if hashlib.sha256(words).hexdigest() != meta['words_json_sha256']: print('words.json has changed since this table was built: run build.py again')
else:
    W = {w['id']: w for w in json.loads(words)['words']}; rows = q('select n.word_id, n.spelling, n.reading, m.how from note_word n join note_match m on m.rowid = n.rowid')
    bad = [r for r in rows if r[0] and (r[0] not in W or r[3] == 'same' and (W[r[0]]['w'] != r[1] or hira(r[2]) not in {hira(x) for x in [W[r[0]]['r']] + W[r[0]]['rs']}))]
    print('words: %d rows, %d matched, %d of them with the same spelling and reading' % (len(rows), sum(r[0] is not None for r in rows), sum(r[3] == 'same' for r in rows))); tell(not bad, 'word ids', bad[:5])
for u in draw:
    cards = {x['card_id']: x['note_id'] for x in pq.read_table(SRC + 'data10k/cards/user_id=%d/data.parquet' % u).to_pylist()}
    log = pq.read_table(SRC + 'data10k/revlogs/user_id=%d/data.parquet' % u).to_pylist()
    want = {}                                                                # card -> note, for every card on a note of the decks
    for x in log:
        c = x['card_id']
        if c in cards:
            if cards[c] in deck_notes: want[c] = cards[c]
        elif c in deck_cards: want[c] = deck_cards[c]
    mine = [x for x in log if x['card_id'] in want]
    # the table's own numbers for cards a person added: note * 10 + 1, 2, ... in the order of the real ids, over all cards of the note
    name = {}; extra = collections.defaultdict(list)
    for c, n in {**{c: n for c, n in cards.items() if n in deck_notes}, **want}.items():
        if c in deck_cards: name[c] = c
        else: extra[n].append(c)
    for n, cs in extra.items():
        for i, c in enumerate(sorted(cs)): name[c] = n * 10 + i + 1
    table = q('select card_id, rating, state, ms, day, elapsed_days, elapsed_s, n from rev where user = ? order by rowid', u)
    count = collections.Counter(); raw = []
    for x in sorted(range(len(mine)), key=lambda i: (mine[i]['review_time'], i)):
        x = mine[x]; count[x['card_id']] += 1
        raw.append((name[x['card_id']], x['rating'], x['state'], x['duration'], x['day_offset'], x['elapsed_days'], x['elapsed_seconds'], count[x['card_id']]))
    p = q('select n_first, n_rev, first_day, last_day, again_first from person where user = ?', u)[0]
    tell(len(raw) == len(table) == p[1], u, 'number of reviews', len(raw), len(table), p[1]); tell(raw == table, u, 'order or values of reviews', next(((i, a, b) for i, (a, b) in enumerate(zip(raw, table)) if a != b), ''))
    # removed history, by walking through the rows in their original order
    rows = sorted(log, key=lambda x: x['__index_level_0__']); allids = sorted(cards); jumps = {}; pair = {}
    for i, x in enumerate(rows):
        a = rows[i - 1] if i else None
        if a is None or a['card_id'] != x['card_id']:
            gone = x['__index_level_0__'] - (a['__index_level_0__'] if a else -1) - 1; lo = a['card_id'] if a else 0
            pair[x['card_id']] = (gone, lo)
    import bisect
    clear = {c: (g, bisect.bisect_left(allids, c) - bisect.bisect_right(allids, lo)) for c, (g, lo) in pair.items() if c in want}
    h1 = {c for c, (g, b) in clear.items() if g > 0 and b == 0}; h2 = {c for c, (g, b) in clear.items() if g > 0 and b > 0}
    near = sum(b == 0 for g, b in clear.values()); far = len(clear) - near; take2 = h2 if len(h1) / max(1, near) >= 0.5 * len(h2) / max(1, far) else set()
    start = {}
    for x in mine: start.setdefault(x['card_id'], x)
    h1 |= {c for c, x in start.items() if x['state'] != 0 and c not in take2}
    t = dict(q('select card_id, hidden from card where user = ?', u)); tell(set(t) == {name[c] for c in want}, u, 'set of reviewed cards')
    tell({c for c, h in t.items() if h == 1} == {name[c] for c in h1} and {c for c, h in t.items() if h == 2} == {name[c] for c in take2}, u, 'removed history', len(h1), len(take2), collections.Counter(t.values()))
    # first answers
    info = {c: (w or (s, r), k, d, n) for c, w, s, r, k, d, n in q('select c.card_id, n.word_id, n.spelling, n.reading, c.test, c.deck, c.note_id from card c join note_word n on n.note_id = c.note_id and n.deck = c.deck where c.user = ?', u)}
    back = {name[c]: c for c in want}; lost = {info[name[c]][:2] for c in h1 | take2}; got = {}; words = []; known = set(); seq = {}
    for x in raw:
        w, k, d, n = info[x[0]]
        if x[7] == 1:
            if (w, k) not in lost and (w, k) not in got: got[w, k] = (x[1], x[4], x[3], len(known - {w}), d)
            known.add(w)
    f = {(w or (s, r), k): (g, dd, ms, sq, d) for w, s, r, d, k, sq, dd, g, ms in q('select word_id, spelling, reading, deck, test, seq, day, rating, ms from first where user = ?', u)}
    tell(got == f and len(f) == p[0], u, 'first answers', len(got), len(f), p[0], [(k, got.get(k), f.get(k)) for k in set(got) | set(f) if got.get(k) != f.get(k)][:3])
    read = [v for (w, k), v in got.items() if k == 'read']; again = sum(v[0] == 1 for v in read) / len(read) if read else None
    tell((again is None and p[4] is None) or abs(again - p[4]) < 1e-9, u, 'share of Again', again, p[4]); tell((raw[0][4], raw[-1][4]) == p[2:4], u, 'first and last day')
    # what is printed on the card: ten first answers looked up in the deck file by eye
    for (w, k), v in random.Random(u).sample(sorted(got.items(), key=str), min(10, len(got))):
        n = next(info[c][3] for c in info if info[c][0] == w and info[c][1] == k and info[c][2] == v[4]); s = q('select spelling from note_word where note_id = ? and deck = ?', n, v[4])[0][0]
        import re, html, unicodedata
        flds = unicodedata.normalize('NFKC', html.unescape(deck_notes[n])).replace(' ', '').replace('~', '〜'); done['spellings looked up'] += 1; tell(s in flds or s in re.sub(r'\[[^\]]*\]|<[^>]*>', '', flds), u, 'spelling not in the note', s)
    done['people'] += 1; done['reviews'] += len(raw); done['cards'] += len(want); done['first answers'] += len(got); done['reset cards'] += len(h1) + len(take2); done['deleted cards'] += sum(c not in cards for c in want)
    if num <= 10: print('  person %d: %d reviews, %d cards (%d reset, %d deleted since), %d first answers, Again %s' % (u, len(raw), len(want), len(h1) + len(take2), sum(c not in cards for c in want), len(got), 'none' if again is None else '%.1f%%' % (100 * again)))
print('compared', dict(done)); print('differences:', wrong); sys.exit(1 if wrong else 0)
