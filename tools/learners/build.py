"""What real people answered on Japanese words: build data/local/learners/learners.sqlite.

    uv run --quiet --python 3.13 --with pyarrow python -I /Users/yuta/Documents/yomeru/tools/learners/build.py

One command, one to four minutes depending on what else runs, three processes, under 2 GB. The result replaces the old
file in one step, so a reader never sees half a table. Run it again whenever data/build/words.json changes (meta holds the
hash that was used). When the raw files are gone, or with --refresh, it works from the old table alone: it matches the words
again and rebuilds everything that depends on them. Then: check.py compares the table with the raw files,
kind_of_test.py holds the evidence about the large deck, describe.py prints what the typical person does.

SOURCE. 294 of the 9,934 people in "anki-revlogs-10k-id" (open-spaced-repetition, public, numbers instead of names)
hold 100 or more notes of six shared Japanese decks. A note keeps the id its deck gave it, so the word is known.
The review files were fetched into a temporary folder (--src) that may be cleared at any time.

TABLES
  note_word(note_id, deck, word_id, spelling, reading, pos_in_deck)       key: note_id + deck. A note can be in several decks.
        spelling and reading as on the card. word_id is an id of words.json, or null. How it was found, or why not:
        note_match. A word_id does NOT promise the same spelling: 来る on the card is matched to くる in the list.
        For questions about reading the written form keep only rows where the part of word_id after "|" equals spelling.
  person(user, decks, n_first, n_rev, again_first, first_day, last_day, use_first, use_memory, why)       all 294
        decks: all they hold, most studied first. again_first: share of Again among the first answers of the kind read.
        Days count from the person's first review of anything.
  first(user, word_id, spelling, reading, deck, test, seq, day, rating, ms)
        the first-ever answer per person, word and kind of test. seq: words of these decks this person had started before.
        first_more has the same rowid and says more: note, card, position in the deck, seq_all (cards of any deck started
        before), met_before (1: the word had been answered on another card or in another test), new_today (words started
        earlier that day).
  rev(user, card_id, word_id, test, n, day, elapsed_days, elapsed_s, state, rating, ms)
        every review of these decks in the order it happened (order by rowid). n = 1 is the first one kept.
        elapsed -1: no earlier review kept. state: 0 new, 1 learning, 2 review, 3 relearning, 4 filtered deck.
        rating: 1 Again, 2 Hard, 3 Good, 4 Easy. ms: time from the front to the answer button, cut by Anki, mostly at 60 s.
  card(user, card_id, note_id, deck, word_id, test, hidden, deleted, n_rev, first_day, seq_all)       every reviewed card
        hidden 1: the person had studied this card before and reset it, and the export dropped those reviews. 2: probably.
        n = 1 of such a card is NOT a first meeting, so it is not in first. Leave it out of memory work that starts at the
        first review:  select ... from rev join card using (user, card_id) where hidden = 0
        card_id is the deck's own. Cards a person added to a note get note_id * 10 + 1, 2, 3.
  person_more, person_deck, day, note_match, rule, meta
        the numbers behind the rules, the decks each person holds, load per day, matching, how many people pass each rule.

KIND OF TEST. read: the front shows the written word: core2000_sorted with its part of speech and an example sentence,
core2.3k_v3 alone (a few with a hint), kic_2026 alone, core2k6k_optimized not known whether with a sentence.
  listen: the front plays the word and prints it with its reading (tango_n5 only).
  produce: English front (core2k6k_english only, one person).    unknown: everything else.
  Taken from the template in the deck file for core2000_sorted, core2.3k_v3, kic_2026 and tango_n5.
  The file core2k6k_optimized.apkg must NOT be trusted for the 6,000-word deck. Its front is English, its card order is
  its own, and it holds one extra note. Only one person has that note, and only that person followed that order: that is
  core2k6k_english, produce. The others hold the same 5,999 words from uploads we do not have, in the order of
  "Optimized-Voc-Index", either as one deck (core2k6k_optimized) or in three parts (core2k6k_part1..3).
  What those show was judged from the answers (kind_of_test.py). One deck: exactly the words that are hard in the known
  reading deck are hard here (agreement 1.00 after removing noise, 90% range 0.99 to 1.12), so read, by inference
  (person_deck.basis = 'answers'). Three parts: 0.78 [0.65, 0.98] and 0.66 [0.51, 0.83] with the two known reading decks,
  which agree 0.90 [0.85, 0.94] with each other. That is not enough, so unknown.
  This was judged for whole groups. It cannot be told person by person.
  A second card of a note is unknown. If a person has several cards per note in an upload we do not hold, all are unknown.
  dl_japanese_vocab is the same deck as kic_2026 (same notes, words and order), so only kic_2026 appears.

REMOVED HISTORY. The export keeps a card's reviews only from its last reset on. The original row numbers are still there:
a jump just before a card's first row is exactly the number of rows removed. Where another card of the person, without
any reviews, stands between the two, the jump may belong to that one: then hidden = 2 if this person's certain resets
are common enough to explain at least half of such jumps, otherwise 0.

RULES, written down before testing what the first answers are worth (describe.py), and not changed after. How these shares
are spread between people had been seen. The limits are in RULES below.
  use_first   enough     at least 200 first answers of the kind read
              again      Again on 10% to 90% of them
              days       given on at least 5 days, at most half of them on one day
              fresh      at most 10% of the person's cards had been reset (removed history)
              pace       median time at least 1 second
              (describe.py: outside the rule, people who press Again on more than 90% also give telling first answers, those
              under 10% hardly. person_more has the numbers for a wider or narrower choice.)
  use_memory  enough     at least 1,000 reviews one day or more after the last one
              pass       50% to 98% of those passed
              days       on at least 30 days
              fresh      at most 10% of the cards had been reset
              filtered   at most 20% of the reviews in filtered decks
              single     at most 10% of the words studied on two cards
              pace       median time at least 1 second
"""
import argparse
import bisect
import collections
import gzip
import hashlib
import html
import json
import multiprocessing
import os
import re
import shutil
import sqlite3
import statistics
import tempfile
import time
import unicodedata

SCRATCH = '/private/tmp/claude-501/s/011021304471/scratchpad/'
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))) + '/'
RULES = dict(first_n=200, again=(0.10, 0.90), first_days=5, one_day=0.5, hidden=0.10, pace_ms=1000,
             late_n=1000, passed=(0.50, 0.98), late_days=30, filtered=0.20, siblings=0.10)

# ------------------------------------------------------------------ the decks


def open_deck(src, name):
    return sqlite3.connect('file:%sdecks/%s.apkg.sqlite?mode=ro&immutable=1' % (src, name), uri=True)


def text(s):
    return unicodedata.normalize('NFKC', html.unescape(re.sub('<[^>]*>', ' ', s))).replace('~', '〜').strip()


def deck_notes(src, name, fields):
    """Notes in card order: note id, id of the first card, the wanted fields as plain text (None if the note type lacks them), all fields."""
    db = open_deck(src, name)
    models = json.loads(db.execute('select models from col').fetchone()[0])
    at = {int(k): {f['name']: i for i, f in enumerate(m['flds'])} for k, m in models.items()}
    for note, mid, flds, card in db.execute('select n.id, n.mid, n.flds, c.id from notes n join cards c on c.nid = n.id and c.ord = 0 order by c.due'):
        raw = flds.split('\x1f')
        yield note, card, [text(raw[at[mid][f]]) if f in at[mid] else None for f in fields], raw


def load_decks(src):
    """-> decks {name: [(note, printed word, printed reading, English)] in study order}, cards {card id: note}, the extra note of one file"""
    voc = ['Vocabulary-Kanji', 'Vocabulary-Kana', 'Vocabulary-English']
    decks, cards = {}, {}
    for name, fields in (('core2000_sorted', voc), ('core2.3k_v3', ['Word', 'Reading', 'Glossary']), ('kic_2026', ['Expression', 'Reading', 'Meaning']),
                         ('tango_n5', ['Jp Expression No Furigana', 'Jp Expression No Furigana', 'Meaning'])):
        decks[name] = []
        for note, card, f, _ in deck_notes(src, name, fields):
            cards[card] = note
            decks[name].append((note, *f))
    twin = [(note, *f) for note, _, f, _ in deck_notes(src, 'dl_japanese_vocab', ['Expression', 'Reading', 'Meaning'])]
    assert twin == decks['kic_2026'], 'dl_japanese_vocab is no longer the same deck as kic_2026'
    six = list(deck_notes(src, 'core2k6k_optimized', voc))
    extra = {note for note, _, f, _ in six if f[0] is None}
    assert len(six) == 6000 and len(extra) == 1
    cards.update((card, note) for note, card, _, _ in six)
    decks['core2k6k_english'] = [(note, *(f if note not in extra else [text(raw[0]), text(raw[1]).split(' ')[0], text(raw[1])])) for note, _, f, raw in six]
    decks['core2k6k_optimized'] = [(note, *f) for _, note, f in sorted((int(raw[16]), note, f) for note, _, f, raw in six if note not in extra)]
    return decks, cards, extra


def split_parts(src, people, decks):
    """The three-part upload: which words are in each part is read off the people who hold the parts as separate decks."""
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    core = {n for n, *_ in decks['core2k6k_optimized']}
    ids = pa.array(sorted(core), pa.int64())
    seen = collections.Counter()
    for u in people:
        c = pq.read_table('%sdata10k/cards/user_id=%d/data.parquet' % (src, u), columns=['note_id', 'deck_id'])
        c = c.filter(pc.is_in(c['note_id'], value_set=ids))
        held = collections.defaultdict(set)
        for n, d in zip(c['note_id'].to_pylist(), c['deck_id'].to_pylist()):
            held[d].add(n)
        seen.update(frozenset(s) for s in held.values() if len(s) in (1999, 2000))
    parts = []
    for s, k in seen.most_common():
        if k >= 3 and not any(s & p for p in parts):
            parts.append(s)
    assert len(parts) == 3 and set().union(*parts) == core, 'the three parts were not found'
    parts.sort(key=min)
    for i, s in enumerate(parts):
        decks['core2k6k_part%d' % (i + 1)] = [r for r in decks['core2k6k_optimized'] if r[0] in s]
    return parts

# ------------------------------------------------------------------ words: what is printed on the card -> words.json


KANJI = re.compile('[\u4e00-\u9fff々〆]')
SMALL = set('a an the to of in on at be is are one ones esp something someone somebody sb sth etc with for and or by from as it its that this used not very'.split())


def hira(s):
    return ''.join(chr(ord(c) - 96) if '\u30a1' <= c <= '\u30f6' else c for c in s)


def ruby(s):        # 一[いち] 日[にち] -> いちにち
    return re.sub(r' ?([^ \[\]]+)\[([^\]]*)\]', r'\2', s).replace(' ', '')


def plain(s):       # 一[いち] 日[にち] -> 一日
    return re.sub(r'\[[^\]]*\]', '', s).replace(' ', '')


def tokens(s):
    return {t[:-1] if len(t) > 3 and t.endswith('s') else t for t in re.findall('[a-z]+', s.lower()) if t not in SMALL}


def variants(sp, rd):
    """Printed text -> groups of (spelling, reading). A comma separates groups: two words, or two readings, on one card.
    Within a group the full form comes first: (お)金 gives お金, then 金; 真っ白い/な gives 真っ白い."""
    sp, rd = plain(re.sub(r' \([^)]*\)', '', sp)), ruby(rd)
    a, b = ([x for x in re.split('[、,・]', s) if x] for s in (sp, rd))
    if len(a) != len(b):
        a, b = (a * len(b), b) if len(a) == 1 else (a, b * len(a)) if len(b) == 1 else (a[:1], b[:1])
    out = []
    for x, y in zip(a, b):
        group = []
        for keep in (r'\1', ''):
            pair = tuple(re.sub(r'\(([^)]*)\)', keep, t).replace('〜', '').split('/')[0] for t in (x, y))
            if all(pair) and pair not in group:
                group.append(pair)
        if group and group not in out:
            out.append(group)
    return out


def shorter(sp, rd):
    """The same word without な, の, する and so on, or without a polite お."""
    kanji = bool(KANJI.search(sp))
    for e in (('な', 'の', 'する', 'に', 'と', 'した', 'だ', 'たる', 'で', 'を') if kanji else ('する', 'な')):
        stem = sp[:-len(e)]
        if sp.endswith(e) and rd.endswith(e) and (KANJI.search(stem) if kanji else len(stem) >= 2):
            yield stem, rd[:-len(e)]
    if sp[:1] in ('お', 'ご', '御') and rd[:1] in ('お', 'ご') and KANJI.search(sp[1:]):
        yield sp[1:], rd[1:]


class Words:
    def __init__(self, path):
        raw = open(path, 'rb').read()
        self.sha, self.words = hashlib.sha256(raw).hexdigest(), json.loads(raw)['words']
        self.by, self.seq = collections.defaultdict(list), collections.defaultdict(list)
        for w in self.words:
            self.by[w['w']].append(w)
            self.seq[w['id'].split('|')[0]].append(w)

    def exact(self, sp, rd):
        for w in self.by.get(sp, ()):
            if hira(rd) in {hira(x) for x in [w['r']] + w['rs']}:
                return w['id']


class Dictionary:
    """JMdict, only what is needed to see that two spellings are one word."""

    def __init__(self, path):
        self.entry, self.kanji, self.kana = {}, collections.defaultdict(list), collections.defaultdict(list)
        for x in gzip.open(path).read().decode('utf-8').split('<entry>')[1:]:
            seq = re.search(r'<ent_seq>(\d+)', x).group(1)
            kana = [(re.search('<reb>(.*?)</reb>', m).group(1), set(re.findall('<re_restr>(.*?)</re_restr>', m)), '<re_nokanji/>' in m)
                    for m in re.findall(r'<r_ele>(.*?)</r_ele>', x, re.S)]
            self.entry[seq] = (kana, [html.unescape(g) for g in re.findall(r'<gloss[^>]*>(.*?)</gloss>', x)], len(re.findall('<(?:ke|re)_pri>', x)))
            for t in re.findall('<keb>(.*?)</keb>', x):
                self.kanji[t].append(seq)
            for t, *_ in kana:
                self.kana[hira(t)].append(seq)

    def find(self, sp, rd):
        """entries written like this and read like this"""
        h = hira(rd)
        if KANJI.search(sp) or sp in self.kanji:
            return [q for q in dict.fromkeys(self.kanji.get(sp, ())) if any(hira(t) == h and (not only or sp in only) and not nk for t, only, nk in self.entry[q][0])]
        return list(dict.fromkeys(self.kana.get(h, ()))) if hira(sp) == h else []

    def by_meaning(self, found, english):
        """several entries fit: the one whose English shares most with the card, then the one marked common; None if still level"""
        t = tokens(english)
        score = sorted(((round(max((len(t & g) / (len(t | g) or 1) for g in map(tokens, self.entry[q][1])), default=0), 6), self.entry[q][2], q) for q in found), reverse=True)
        return score[0][2] if t and score[0][0] > 0 and score[0][:2] > score[1][:2] else None


def match(W, J, sp, rd, english):
    """-> word_id or None; how it was found (same, form, spelling) or why not; JMdict number or None"""
    groups = variants(sp, rd)
    if not groups:
        return None, 'nothing printed', None
    if len(groups) > 1:
        ids = {next((i for i in (W.exact(*v) for v in g) if i), None) for g in groups}
        if len(ids) == 1 and None not in ids:
            i = ids.pop()
            return i, 'form', i.split('|')[0]
        return None, 'two words or two readings on one card', None
    group, listed = groups[0], None
    for v in group:
        i = W.exact(*v)
        if i:
            return i, 'same' if plain(sp) == i.split('|')[1] else 'form', i.split('|')[0]
    for how, pairs in (('spelling', group), ('form', [y for v in group for y in shorter(*v)])):
        for v in pairs:
            i = W.exact(*v) if how == 'form' else None
            if i:
                return i, how, i.split('|')[0]
            found = J.find(*v)
            if not found:
                continue
            q = found[0] if len(found) == 1 else J.by_meaning(found, english)
            if q is None:
                return None, 'several dictionary words fit', None
            if q in W.seq:
                return W.seq[q][0]['id'], how, q
            listed = listed or q
    if listed:
        return None, 'not in words.json', listed
    return None, 'reading differs from words.json' if group[0][0] in W.by else 'not a dictionary word', None


def match_all(W, J, printed):
    """printed: rows (note, deck, position, printed word, printed reading, English) -> rows for note_word and note_match, word, pos"""
    memo, word, pos, rows, how = {}, {}, {}, [], []
    for n, d, p, sp, rd, en in printed:
        if (n, sp, rd) not in memo:
            memo[n, sp, rd] = match(W, J, sp, rd, en)
        w, h, q = memo[n, sp, rd]
        word[n, d], pos[n, d] = (w, plain(sp), ruby(rd)), p
        rows.append((n, d, w, plain(sp), ruby(rd), p))
        how.append((n, d, h, q, sp, rd, en))
    return rows, how, word, pos

# ------------------------------------------------------------------ one person, from the raw files


BY_FILE = {'core2000_sorted': 'read', 'core2.3k_v3': 'read', 'kic_2026': 'read', 'tango_n5': 'listen', 'core2k6k_english': 'produce'}
STATS = ['n_cards', 'hidden', 'n_late', 'pass_late', 'days_late', 'ms_late', 'filtered', 'n_deleted', 'longest_break', 'all_reviews', 'all_cards', 'all_days']


def share(a, b):
    return a / b if b else None


def median(v):
    return statistics.median(v) if v else None


def which_deck(groups, S, held):
    """groups {the person's own deck id: core notes} -> {note: deck name}. The same notes exist in several uploads."""
    union, two, parts = set().union(*groups.values()), S['core2000_sorted'], S['parts']
    if S['extra'] & held:
        return {n: 'core2k6k_english' for n in union}
    if len(union & two) >= 0.995 * len(union):
        return {n: 'core2000_sorted' if n in two else 'core2k6k_optimized' for n in union}
    out, rest = {}, {}
    for d, s in groups.items():
        if len(s) >= 500 and len(s & two) >= 0.995 * len(s):
            out.update((n, 'core2000_sorted') for n in s & two)
            s = s - two
        if s:
            rest[d] = s
    left = set().union(*rest.values())
    there = [len(left & p) / len(p) for p in parts]
    inside = sum(len(s) for s in rest.values() if len(s) >= 200 and any(len(s & p) >= 0.99 * len(s) for p in parts))
    in_parts = inside >= 0.9 * len(left) or (max(there) > 0.5 and min(there) < 0.01)
    for n in left:
        out[n] = 'core2k6k_part%d' % (1 + next(i for i, p in enumerate(parts) if n in p)) if in_parts else 'core2k6k_optimized'
    return out


def removed_history(started, own_all, rec):
    """started: every card in the log as (first row number, last row number, card id). -> {recognised card: 1 certain, 2 probable}"""
    jump, near, far, before, prev = {}, [0, 0], [0, 0], -1, None
    for lo, hi, a in started:
        if a in rec:
            between = bisect.bisect_left(own_all, a) - (bisect.bisect_right(own_all, prev) if prev is not None else 0)
            (far if between else near)[lo > before + 1] += 1
            if lo > before + 1:
                jump[a] = 2 if between else 1
        before, prev = hi, a
    certain, either = near[1] / max(1, sum(near)), far[1] / max(1, sum(far))
    return {a: j for a, j in jump.items() if j == 1 or certain >= 0.5 * either}


def raw_person(u, G):
    """-> cards [(name, note, deck, test, hidden, deleted, n_rev, first_day, seq_all)], reviews, stats, decks, load per day"""
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    S, row = G['S'], '__index_level_0__'
    c = pq.read_table('%sdata10k/cards/user_id=%d/data.parquet' % (G['src'], u))
    own_all = sorted(c['card_id'].to_pylist())
    c = c.filter(pc.is_in(c['note_id'], value_set=G['note_ids']))
    r = pq.read_table('%sdata10k/revlogs/user_id=%d/data.parquet' % (G['src'], u))
    agg = r.select(['card_id', row, 'review_time', 'day_offset']).group_by('card_id')
    agg = agg.aggregate([(row, 'min'), (row, 'max'), ('review_time', 'min'), ('day_offset', 'min')]).to_pydict()
    log = sorted(zip(agg[row + '_min'], agg[row + '_max'], agg['card_id'], agg['review_time_min'], agg['day_offset_min']))
    started = sorted(x[3] for x in log)
    # the person's cards on notes of these decks, and those deleted since: their ids are the deck's own
    rec = {a: (n, d, 0) for a, n, d in zip(*(c[k].to_pylist() for k in ('card_id', 'note_id', 'deck_id')))}
    rec.update((x[2], (G['cards'][x[2]], None, 1)) for x in log if x[2] not in rec and x[2] in G['cards'])
    hidden = removed_history([x[:3] for x in log], own_all, rec)
    # which upload, which kind of test
    groups, deck, held = collections.defaultdict(set), {}, {n for n, _, _ in rec.values()}
    for n, d, _ in rec.values():
        if n in S['core']:
            groups[d].add(n)
        else:
            deck[n] = G['notes'][n]
    if None in groups and len(groups) > 1:          # deleted cards have no deck id left: judge them with the largest group
        big = max((d for d in groups if d is not None), key=lambda d: len(groups[d]))
        groups[big] |= groups.pop(None)
    if groups:
        deck.update(which_deck(groups, S, held))
    of_note, size, several = collections.defaultdict(list), collections.Counter(), collections.Counter()
    for a in sorted(rec):
        of_note[rec[a][0]].append(a)
    for n, cs in of_note.items():
        size[deck[n]] += 1
        several[deck[n]] += len(cs) > 1
    test, name = {}, {}
    for n, cs in of_note.items():
        d, k = deck[n], 0
        for a in cs:
            if a in G['cards']:
                name[a] = a
                test[a] = BY_FILE.get(d) or ('read' if d == 'core2k6k_optimized' and several[d] <= 0.1 * size[d] and len(cs) == 1 else 'unknown')
            else:
                k += 1
                name[a], test[a] = n * 10 + k, 'unknown'
    # reviews, in time order as in the file
    f = r.filter(pc.is_in(r['card_id'], value_set=pa.array(sorted(rec), pa.int64())))
    f = [f[k].to_pylist() for k in ('card_id', 'day_offset', 'elapsed_days', 'elapsed_seconds', 'state', 'rating', 'duration', 'review_time')]
    count, rev, first_day, seq_all = collections.Counter(), [], {}, {}
    for a, day, ed, es, state, rating, ms, t in zip(*f):
        count[a] += 1
        if count[a] == 1:
            first_day[a], seq_all[a] = day, bisect.bisect_left(started, t)
            if state != 0:
                hidden.setdefault(a, 1)
        rev.append((name[a], test[a], count[a], day, ed, es, state, rating, ms))
    cards = [(name[a], rec[a][0], deck[rec[a][0]], test[a], hidden.get(a, 0), rec[a][2], count[a], first_day[a], seq_all[a]) for a in sorted(rec) if count[a]]
    late = [x for x in rev if x[4] >= 1]
    load = {x['values']: x['counts'] for x in pc.value_counts(r['day_offset']).to_pylist()}
    studied = sorted(d for d in load if rev and rev[0][3] <= d <= rev[-1][3])
    stats = dict(n_cards=len(cards), hidden=share(sum(x[4] > 0 for x in cards), len(cards)), n_late=len(late), pass_late=share(sum(x[7] > 1 for x in late), len(late)),
                 days_late=len({x[3] for x in late}), ms_late=median([x[8] for x in late]), filtered=share(sum(x[6] == 4 for x in rev), len(rev)), n_deleted=sum(x[5] for x in cards),
                 longest_break=max((b - a for a, b in zip(studied, studied[1:])), default=None), all_reviews=r.num_rows, all_cards=len(log), all_days=len(load))
    done, decks = collections.Counter(x[2] for x in cards), []
    for d in sorted(size, key=lambda d: (-done[d], -size[d])):
        kinds = collections.Counter(test[a] for a in rec if deck[rec[a][0]] == d and a in G['cards'])
        kind = kinds.most_common(1)[0][0] if kinds else 'unknown'
        decks.append((u, d, size[d], done[d], round(sum(deck[x[0]] == d for x in rec.values()) / size[d], 2), kind, 'none' if kind == 'unknown' else 'file' if d in BY_FILE else 'answers'))
    new_all, these = collections.Counter(x[4] for x in log), collections.Counter(x[3] for x in rev)
    return cards, rev, stats, decks, [(d, new_all[d], load[d], these[d]) for d in sorted(load)]

# ------------------------------------------------------------------ one person, what follows from the reviews and the words


def first_answers(u, cards, starts, word, pos):
    """starts: the first kept review of every card, in time order, as (card, day, rating, ms).
    -> rows for first and first_more, {day: words started}, share of words studied on two cards"""
    info = {}
    for name, n, d, test, hidden, _, _, _, seq_all in cards:
        w = word[n, d]
        info[name] = (n, d, test, hidden, seq_all, w, w[0] or w[1:3])
    lost = {(x[6], x[2]) for x in info.values() if x[3]}            # reset cards: the first meeting is gone
    met, begun, done, today, first, more = {k for k, _ in lost}, set(), set(), collections.Counter(), [], []
    for name, day, rating, ms in starts:
        n, d, test, _, seq_all, w, key = info[name]
        if (key, test) not in lost and (key, test) not in done:
            done.add((key, test))
            first.append((u, *w, d, test, len(begun) - (key in begun), day, rating, ms))
            more.append((u, n, name, pos[n, d], seq_all, int(key in met or key in begun), today[day]))
        if key not in begun:
            begun.add(key)
            today[day] += 1
    twice = collections.Counter(x[6] for x in info.values())
    return first, more, today, share(sum(v > 1 for v in twice.values()), len(twice))


def judge(first, siblings, stats):
    """the numbers the rules look at, both flags, and why"""
    read = [x for x in first if x[5] == 'read']
    grade, day, n = collections.Counter(x[8] for x in read), collections.Counter(x[7] for x in read), len(read)
    q = dict(n_read=n, days_new=len(day), max_day=share(max(day.values(), default=0), n), again=share(grade[1], n), hard=share(grade[2], n), good=share(grade[3], n), easy=share(grade[4], n),
             ms_first=median([x[9] for x in read]), siblings=siblings, **stats)
    L, pct, secs = RULES, lambda x: 'none' if x is None else '%.1f%%' % (100 * x), lambda x: 'none' if x is None else '%.1f s' % (x / 1000)
    within = lambda x, lim: x is not None and lim[0] <= x <= lim[1]
    fresh = (q['hidden'] is not None and q['hidden'] <= L['hidden'], 'fresh: reset %s' % pct(q['hidden']))
    one = [(n >= L['first_n'], 'enough %d' % n),
           (within(q['again'], L['again']), 'again %s%s' % (pct(q['again']), ' (hard %s)' % pct(q['hard']) if (q['hard'] or 0) >= 0.1 else '')),
           (len(day) >= L['first_days'] and q['max_day'] <= L['one_day'], 'days %d, largest %s' % (len(day), pct(q['max_day']))), fresh,
           (n > 0 and q['ms_first'] >= L['pace_ms'], 'pace ' + secs(q['ms_first']))]
    two = [(q['n_late'] >= L['late_n'], 'enough %d' % q['n_late']), (within(q['pass_late'], L['passed']), 'pass %s' % pct(q['pass_late'])),
           (q['days_late'] >= L['late_days'], 'days %d' % q['days_late']), fresh, ((q['filtered'] or 0) <= L['filtered'], 'filtered %s' % pct(q['filtered'])),
           ((siblings or 0) <= L['siblings'], 'single: two cards %s' % pct(siblings)), (q['n_late'] > 0 and q['ms_late'] >= L['pace_ms'], 'pace ' + secs(q['ms_late']))]
    fail = ['; '.join(t for ok, t in rules if not ok) for rules in (one, two)]
    why = 'first: %s | memory: %s' % (fail[0] or 'ok', fail[1] or 'ok') if q['n_cards'] else 'no reviews of these decks'
    return q, int(not fail[0]), int(not fail[1]), why


# ------------------------------------------------------------------ writing

MORE = ['n_read', 'days_new', 'max_day', 'again', 'hard', 'good', 'easy', 'ms_first', 'siblings'] + STATS
SCHEMA = """
create table note_word(note_id integer, deck text, word_id text, spelling text, reading text, pos_in_deck integer);
create table note_match(note_id integer, deck text, how text, jmdict text, printed text, printed_reading text, english text);
create table person(user integer primary key, decks text, n_first integer, n_rev integer, again_first real, first_day integer, last_day integer, use_first integer, use_memory integer, why text);
create table person_more(user integer primary key, %s);
create table person_deck(user integer, deck text, notes integer, reviewed integer, cards_per_note real, test text, basis text);
create table first(user integer, word_id text, spelling text, reading text, deck text, test text, seq integer, day integer, rating integer, ms integer);
create table first_more(user integer, note_id integer, card_id integer, pos_in_deck integer, seq_all integer, met_before integer, new_today integer);
create table rev(user integer, card_id integer, word_id text, test text, n integer, day integer, elapsed_days integer, elapsed_s integer, state integer, rating integer, ms integer);
create table card(user integer, card_id integer, note_id integer, deck text, word_id text, test text, hidden integer, deleted integer, n_rev integer, first_day integer, seq_all integer);
create table day(user integer, day integer, new_all integer, rev_all integer, new_words integer, rev_these integer);
""" % ', '.join(c + (' integer' if c.startswith(('n_', 'days', 'all_', 'longest')) else ' real') for c in MORE)


def put(db, table, rows):
    rows = list(rows)
    if rows:
        db.executemany('insert into %s values(%s)' % (table, ','.join('?' * len(rows[0]))), rows)


def put_person(db, u, cards, starts, stats, decks, days, n_rev, ends, word, pos):
    """everything of one person except rev"""
    first, more, today, siblings = first_answers(u, cards, starts, word, pos)
    q, use_first, use_memory, why = judge(first, siblings, stats)
    put(db, 'card', [(u, x[0], x[1], x[2], word[x[1], x[2]][0], *x[3:]) for x in cards])
    put(db, 'first', first)
    put(db, 'first_more', more)
    put(db, 'person', [(u, ','.join(x[1] for x in decks), len(first), n_rev, q['again'], *ends, use_first, use_memory, why)])
    put(db, 'person_more', [(u, *(q[k] for k in MORE))])
    put(db, 'person_deck', decks)
    put(db, 'day', [(u, d, new, load, today[d], these) for d, new, load, these in days])


def fast(path):
    db = sqlite3.connect(path, isolation_level=None)
    db.execute('pragma journal_mode=off')
    db.execute('pragma synchronous=off')
    db.executescript(SCHEMA)
    return db


def worker(args):
    people, G, path = args
    import pyarrow as pa
    pa.set_cpu_count(1)
    G['note_ids'] = pa.array(sorted(G['notes']), pa.int64())
    db = fast(path)
    db.execute('begin')
    for u in people:
        cards, rev, stats, decks, days = raw_person(u, G)
        at = {x[0]: G['word'][x[1], x[2]][0] for x in cards}
        put(db, 'rev', ((u, x[0], at[x[0]], *x[1:]) for x in rev))
        put_person(db, u, cards, [(x[0], x[3], x[7], x[8]) for x in rev if x[2] == 1], stats, decks, days, len(rev), (rev[0][3], rev[-1][3]) if rev else (None, None), G['word'], G['pos'])
    db.execute('commit')
    db.close()
    return len(people)


def from_raw(a, W, J, new, tmp, say):
    people = sorted(int(u) for u in json.load(open(a.src + 'people.json')))
    decks, cards, extra = load_decks(a.src)
    parts = split_parts(a.src, people, decks)
    rows, how, word, pos = match_all(W, J, [(r[0], d, i + 1, *r[1:]) for d, rs in decks.items() for i, r in enumerate(rs)])
    say('%d decks read, words matched' % len(decks))
    G = dict(src=a.src, cards=cards, word=word, pos=pos, notes={n: d for d in reversed(decks) for n, *_ in decks[d]},
             S=dict(core2000_sorted={r[0] for r in decks['core2000_sorted']}, core={r[0] for r in decks['core2k6k_english']}, parts=parts, extra=extra))
    size = {u: 300000 + os.path.getsize('%sdata10k/revlogs/user_id=%d/data.parquet' % (a.src, u)) for u in people}
    jobs = [[] for _ in range(a.jobs)]
    for u in sorted(people, key=lambda u: -size[u]):
        min(jobs, key=lambda j: sum(size[v] for v in j)).append(u)
    shard = [os.path.join(tmp, '%d.sqlite' % k) for k in range(a.jobs)]
    with multiprocessing.get_context('spawn').Pool(a.jobs) as pool:
        for n in pool.imap_unordered(worker, [(sorted(jobs[k]), G, shard[k]) for k in range(a.jobs)]):
            say('%d people done' % n)
    db = fast(new)
    for k, s in enumerate(shard):
        db.execute('attach ? as s%d' % k, (s,))
    db.execute('begin')
    put(db, 'note_word', rows)
    put(db, 'note_match', how)
    for t in ('person', 'person_more', 'person_deck', 'first', 'first_more', 'card', 'day', 'rev'):
        place = {u: (k, lo, hi) for k in range(a.jobs) for u, lo, hi in db.execute('select user, min(rowid), max(rowid) from s%d.%s group by user' % (k, t))}
        for u in people:                            # the rows of one person stand together, so whole stretches are copied
            if u in place:
                db.execute('insert into %s select * from s%d.%s where rowid between ? and ?' % (t, place[u][0], t), place[u][1:])
    db.execute('commit')
    for k in range(a.jobs):
        db.execute('detach s%d' % k)
    return db


def from_table(a, W, J, new, say):
    """the raw files are gone: keep the reviews, match the words again, rebuild what depends on them"""
    db = fast(new)
    db.execute('attach ? as old', (a.out,))
    rows, how, word, pos = match_all(W, J, db.execute('select m.note_id, m.deck, w.pos_in_deck, m.printed, m.printed_reading, m.english from old.note_match m join old.note_word w on w.rowid = m.rowid order by m.rowid').fetchall())
    say('words matched')
    db.execute('begin')
    put(db, 'note_word', rows)
    put(db, 'note_match', how)
    for u, n_rev, lo, hi in db.execute('select user, n_rev, first_day, last_day from old.person order by user').fetchall():
        cards = db.execute('select card_id, note_id, deck, test, hidden, deleted, n_rev, first_day, seq_all from old.card where user = ? order by rowid', (u,)).fetchall()
        starts = db.execute('select card_id, day, rating, ms from old.rev where user = ? and n = 1 order by rowid', (u,)).fetchall()
        stats = dict(zip(STATS, db.execute('select %s from old.person_more where user = ?' % ', '.join(STATS), (u,)).fetchone()))
        decks = db.execute('select * from old.person_deck where user = ? order by rowid', (u,)).fetchall()
        days = db.execute('select day, new_all, rev_all, rev_these from old.day where user = ? order by day', (u,)).fetchall()
        put_person(db, u, cards, starts, stats, decks, days, n_rev, (lo, hi), word, pos)
        db.create_function('w', 1, {x[0]: word[x[1], x[2]][0] for x in cards}.get)
        db.execute('insert into rev select user, card_id, w(card_id), test, n, day, elapsed_days, elapsed_s, state, rating, ms from old.rev where user = ? order by rowid', (u,))
    db.execute('commit')
    db.execute('detach old')
    return db


def finish(db, a, W, source):
    for s in ('first_user on first(user)', 'first_word on first(word_id)', 'rev_user on rev(user)', 'card_user on card(user, card_id)', 'day_user on day(user, day)',
              'note_word_note on note_word(note_id, deck)', 'note_match_note on note_match(note_id, deck)'):
        db.execute('create index ' + s)
    L, n = RULES, db.execute('select count(*) from person where n_rev > 0').fetchone()[0]
    db.execute('create table rule(flag text, name text, limits text, people integer, passed integer)')
    for flag, name, limits, sql in (
            ('use_first', 'enough', 'at least %d first answers, kind read' % L['first_n'], 'n_read >= %d' % L['first_n']),
            ('use_first', 'again', 'share of Again %g to %g' % L['again'], 'again between %g and %g' % L['again']),
            ('use_first', 'days', 'on %d days or more, one day at most %g' % (L['first_days'], L['one_day']), 'days_new >= %d and max_day <= %g' % (L['first_days'], L['one_day'])),
            ('use_first', 'fresh', 'cards reset at most %g' % L['hidden'], 'hidden <= %g' % L['hidden']),
            ('use_first', 'pace', 'median at least %d ms' % L['pace_ms'], 'ms_first >= %d' % L['pace_ms']),
            ('use_memory', 'enough', 'at least %d reviews after a day or more' % L['late_n'], 'n_late >= %d' % L['late_n']),
            ('use_memory', 'pass', 'share passed %g to %g' % L['passed'], 'pass_late between %g and %g' % L['passed']),
            ('use_memory', 'days', 'on %d days or more' % L['late_days'], 'days_late >= %d' % L['late_days']),
            ('use_memory', 'fresh', 'cards reset at most %g' % L['hidden'], 'hidden <= %g' % L['hidden']),
            ('use_memory', 'filtered', 'filtered decks at most %g' % L['filtered'], 'filtered <= %g' % L['filtered']),
            ('use_memory', 'single', 'words on two cards at most %g' % L['siblings'], 'siblings <= %g' % L['siblings']),
            ('use_memory', 'pace', 'median at least %d ms' % L['pace_ms'], 'ms_late >= %d' % L['pace_ms'])):
        put(db, 'rule', [(flag, name, limits, n, db.execute('select count(*) from person_more where ' + sql).fetchone()[0])])
    for flag in ('use_first', 'use_memory'):
        put(db, 'rule', [(flag, 'ALL', '', n, db.execute('select sum(%s) from person' % flag).fetchone()[0])])
    db.execute('create table meta(key text primary key, value text)')
    code = hashlib.sha256(open(os.path.abspath(__file__), 'rb').read()).hexdigest()
    put(db, 'meta', [('words_json_sha256', W.sha), ('words_json_words', str(len(W.words))), ('words_json_path', a.words), ('built_from', source),
                     ('people', str(db.execute('select count(*) from person').fetchone()[0])), ('people_with_reviews', str(n)), ('build_py_sha256', code), ('rules', json.dumps(RULES)), ('doc', __doc__)])
    db.execute('analyze')
    ok = db.execute('pragma quick_check').fetchone()[0]
    assert ok == 'ok', ok
    counts = {t: db.execute('select count(*) from ' + t).fetchone()[0] for t in ('note_word', 'person', 'first', 'first_more', 'card', 'day', 'rev')}
    assert counts['first'] == counts['first_more']
    db.close()
    return counts


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--src', default=SCRATCH + 'srsdata/')
    p.add_argument('--words', default=ROOT + 'data/build/words.json')
    p.add_argument('--jmdict', default=os.path.dirname(ROOT.rstrip('/')) + '/yomu/data/raw/JMdict_e.gz')
    p.add_argument('--out', default=ROOT + 'data/local/learners/learners.sqlite')
    p.add_argument('--tmp', default=SCRATCH + 'learn/table/' if os.path.isdir(SCRATCH + 'learn/table') else tempfile.gettempdir())
    p.add_argument('--jobs', type=int, default=3)
    p.add_argument('--refresh', action='store_true', help='use the old table instead of the raw files')
    a = p.parse_args()
    t0 = time.time()
    say = lambda s: print('%4.0f s  %s' % (time.time() - t0, s), flush=True)
    raw = not a.refresh and os.path.exists(a.src + 'people.json') and os.path.isdir(a.src + 'data10k/revlogs') and os.path.isdir(a.src + 'decks')
    W, J = Words(a.words), Dictionary(a.jmdict)
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    tmp, new = tempfile.mkdtemp(prefix='build-', dir=a.tmp), '%s.%d.tmp' % (a.out, os.getpid())
    try:
        db = from_raw(a, W, J, new, tmp, say) if raw else from_table(a, W, J, new, say)
        say('tables filled')
        counts = finish(db, a, W, 'raw files' if raw else 'the table itself, words matched again')
        os.replace(new, a.out)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        if os.path.exists(new):
            os.remove(new)
    say('%s written, %d MB, from %s\n        %s\n        words.json %s, %d words' % (a.out, os.path.getsize(a.out) / 1e6, 'raw files' if raw else 'the old table', counts, W.sha[:16], len(W.words)))


if __name__ == '__main__':
    main()
