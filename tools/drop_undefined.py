#!/usr/bin/env python3
"""Take the added words that have no definition anywhere (mostly verb forms such as 出ます, 書いた) out of words.json and more.json.
Run after tools/build_local_defs.py:  python3 -I tools/drop_undefined.py"""
import json, os, sqlite3, collections
B = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'data', 'build')
def write(name, x):
    with open(os.path.join(B, name + '.new'), 'w', encoding='utf-8') as f: json.dump(x, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(os.path.join(B, name + '.new'), os.path.join(B, name))
D, more = (json.load(open(os.path.join(B, n), encoding='utf-8')) for n in ('words.json', 'more.json'))
known = {i for i in more if 'names' in more[i]} | {l.split('\t')[0] for l in open(os.path.join(B, '../../tools/easy_defs.tsv'), encoding='utf-8')}
for f in ('defs.sqlite', '../local/defs.sqlite'):
    known |= {r[0] for r in sqlite3.connect('file:%s?mode=ro' % os.path.join(B, f), uri=True).execute('select distinct word_id from defs')}
spelled = {w['w'] for w in D['words'] if w['id'] in known}
keep = [w for w in D['words'] if w['w'] in spelled or w['id'] not in more]
gone = {w['id'] for w in D['words']} - {w['id'] for w in keep}
for i, w in enumerate(keep): w['rank'] = i + 1
D['words'] = keep
D['meta']['counts']['words'] = len(keep)
write('more.json', {k: v for k, v in more.items() if k not in gone}); write('words.json', D)
print(len(gone), 'dropped;', len(keep), 'words left')
