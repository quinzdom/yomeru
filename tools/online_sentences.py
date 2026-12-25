#!/usr/bin/env python3
"""Candidate sentences from public Japanese text for the words that have fewer than WANT sentences in the bank.

Run:  uv run --no-project --with pyarrow --with pyahocorasick python -I tools/online_sentences.py

Reads data/raw/online: wiki40b-ja.parquet (huggingface.co/datasets/range3/wiki40b-ja), fineweb-edu-ja-*.parquet
(hotchpotch/fineweb-2-edu-japanese), opensubtitles-ja.txt.gz (OPUS OpenSubtitles v2024), ted2020-ja.txt.gz (OPUS TED2020).
Writes sentences.jsonl there; build_sentences.mjs reads it like any other source and judges every sentence.

With --easy (after a build): looks for words that have fewer than WANT sentences a person at the word's own level can read, and
adds sentences whose other kanji all occur in words no harder than the word itself.
"""
import glob, gzip, json, math, os, re, sqlite3, sys
import ahocorasick, pyarrow.parquet as pq

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW, WANT, CAP = os.path.join(ROOT, 'data/raw/online'), 5, 30
words = json.load(open(os.path.join(ROOT, 'data/build/words.json'), encoding='utf-8'))['words']
bank = sqlite3.connect(os.path.join(ROOT, 'data/local/sentences.sqlite'))
# sentences of these collections do not count, so that a second run finds the same words
have = dict(bank.execute("select u.word_id, count(*) from use u join sent s on s.id=u.sent_id where s.fragment=0 and s.src not in ('subtitles','ted','web','wikipedia') group by 1"))
KANJI, KATA = re.compile(r'[一-鿿㐀-䶿々]'), re.compile(r'[ァ-ヴー]')
EASY = '--easy' in sys.argv
B, level, before = {w['id']: w['b'] for w in words}, {}, []
if EASY:
    # the easiest word a kanji is in tells how early it is met
    for w in words:
        for c in KANJI.findall(w['w']): level[c] = min(level.get(c, 99), w['b'])
    have = {}
    for wid, start, size, toks in bank.execute("select u.word_id, u.start, u.len, s.toks from use u join sent s on s.id=u.sent_id where s.fragment=0"):
        unknown = sum((1 - 1 / (1 + math.exp(-1.7 * (B[wid] - (B.get(i, 9) if i else b if b is not None else 9))))) * (0.15 if kind == 3 else 1)
                      for a, z, i, kind, b in ((*t, None)[:5] for t in json.loads(toks)) if kind != 4 and i != wid and not (a < start + size and a + z > start))
        if unknown <= 0.5: have[wid] = have.get(wid, 0) + 1
    before = open(os.path.join(RAW, 'sentences.jsonl'), encoding='utf-8').read().splitlines()
    CAP = 12
auto, n = ahocorasick.Automaton(), {}
for w in words:
    if have.get(w['id'], 0) >= WANT: continue
    form = w['w']
    if w['pos'].startswith(('動詞', '形容詞')) and len(form) > 1 and re.match(r'[ぁ-ん]', form[-1]):
        form = form[:-2] if form.endswith('する') and len(form) > 2 else form[:-1]
    if len(form) == 1 and not KANJI.match(form): continue
    n[w['id']] = 0
    auto.add_word(form, auto.get(form, []) + [w['id']])
auto.make_automaton()
print(len(n), 'words wanted', '(easy sentences)' if EASY else '')
JA = re.compile(r'^[「『]?[ぁ-んァ-ヴー一-鿿々０-９0-9、。！？「」『』・…〜（）]+$')

def good(s):
    return (8 <= len(s) <= 45 and JA.match(s) and re.search(r'[ぁ-ん]', s) and s[-1] in '。！？' and not re.search(r'[。！？].|…|（|^[、・）」』ぁぃぅぇぉゃゅょっー]', s)
            and s.count('「') == s.count('」') and s.count('『') == s.count('』') and len(re.findall(r'[0-9０-９]', s)) <= 4 and s.count('、') <= 3)

def parquet(path, column='text'):
    f = pq.ParquetFile(path)
    for b in f.iter_batches(batch_size=2000, columns=[column]):
        yield from b.column(0).to_pylist()

def split(texts):
    for i, t in enumerate(texts):
        for line in re.split(r'\n|_START_\w+_|_NEWLINE_', t):
            for s in re.findall(r'[^。！？]+[。！？]', line): yield i, s.strip()

def lines(path):
    with gzip.open(path, 'rt', encoding='utf-8') as f:
        for i, s in enumerate(f):
            s = re.sub(r'\s+', '、', s.strip().strip('-－ '))
            yield i, s if s[-1:] in '。！？' else s + '。'

# spoken and plain text first: the word list of what is still wanted shrinks as we go
SOURCES = [('subtitles', lambda: lines(os.path.join(RAW, 'opensubtitles-ja.txt.gz'))), ('ted', lambda: lines(os.path.join(RAW, 'ted2020-ja.txt.gz')))]
SOURCES += [('web', lambda p=p: split(parquet(p))) for p in sorted(glob.glob(os.path.join(RAW, 'fineweb-edu-ja-*.parquet')))]
SOURCES += [('wikipedia', lambda: split(parquet(os.path.join(RAW, 'wiki40b-ja.parquet'))))]
seen, total = {json.loads(l)['text'] for l in before}, 0
with open(os.path.join(RAW, 'sentences.jsonl.part'), 'w', encoding='utf-8') as out:
    for l in before: out.write(l + '\n')
    for k, (src, read) in enumerate(SOURCES):
        cap, kept = CAP // 2 if src == 'subtitles' else CAP, 0
        for i, s in read():
            if not good(s) or s in seen: continue
            hits = []
            for end, ids in auto.iter(s):
                form = words_form = None
                for wid in ids:
                    if n[wid] < cap: hits.append((end, wid))
            fresh = []
            for end, wid in hits:
                form = wid.split('|', 1)[1]
                size = next(z for z in (len(form), len(form) - 1, len(form) - 2) if z > 0 and s[end - z + 1:end + 1] == form[:z])
                a, b = s[end - size:end - size + 1] if end - size >= 0 else '', s[end + 1:end + 2]
                first, last = s[end - size + 1], s[end]
                # a piece of a longer word is no example of it
                if (KANJI.match(first) and a and KANJI.match(a)) or (KATA.match(first) and a and KATA.match(a)): continue
                if (KANJI.match(last) and b and KANJI.match(b)) or (KATA.match(last) and b and KATA.match(b)): continue
                if EASY and (len(s) > 30 or any(level.get(c, 99) > B[wid] + 0.3 for c in KANJI.findall(s) if c not in form)): continue
                fresh.append(wid)
            if not fresh: continue
            seen.add(s); kept += 1
            for wid in set(fresh): n[wid] += 1
            out.write(json.dumps({'src': src, 'ref': '%s%d-%d%s' % (src, k, i, 'e' if EASY else ''), 'text': s}, ensure_ascii=False) + '\n')
        total += kept
        print(src, kept, 'kept; words with 3 or more:', sum(v >= 3 for v in n.values()), 'none:', sum(v == 0 for v in n.values()), flush=True)
os.replace(os.path.join(RAW, 'sentences.jsonl.part'), os.path.join(RAW, 'sentences.jsonl'))
print(total, 'sentences')
