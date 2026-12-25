"""Extracts first-ever answers from a PRIVATE local copy of an Anki collection, for replay.js.

    python3 -I tools/bench/extract_anki.py <collection.anki2> <out.json> [--notetype "KIC Stage 1"]

The database is opened read-only and immutable. The output holds one person's answers:
write it to a temporary folder, never into the project. Only counts are printed.
"""
import argparse, collections, json, os, re, sqlite3, sys, unicodedata

ap = argparse.ArgumentParser()
ap.add_argument("db"); ap.add_argument("out"); ap.add_argument("--notetype", default="KIC Stage 1")
a = ap.parse_args()
project = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../.."))
if os.path.realpath(a.out).startswith(project + os.sep):
    sys.exit("refusing to write personal answers inside the project")

db = sqlite3.connect(f"file:{os.path.realpath(a.db)}?mode=ro&immutable=1", uri=True)
db.create_collation("unicase", lambda x, y: (x.casefold() > y.casefold()) - (x.casefold() < y.casefold()))
mid = db.execute("select id from notetypes where name = ?", (a.notetype,)).fetchone()
if not mid:
    sys.exit("note type not found")
names = [r[0] for r in db.execute("select name from fields where ntid = ? order by ord", mid)]
ei, ri = names.index("Expression"), names.index("Reading")

def clean(s):
    s = re.sub(r"<[^>]*>", "", s).replace("&nbsp;", " ").replace("&amp;", "&")
    return unicodedata.normalize("NFKC", s).strip()

def kana(s):  # 外[がい] 交[こう] -> がいこう
    s = re.sub(r" ?([^ \[\]]+?)\[([^\]]*)\]", r"\2", clean(s))
    return s.replace(" ", "")

def strip(s):  # NFKC has turned full-width ～（）／ into ~()/
    s = re.sub(r"\((?:する|な|に|の|と)\)", "", s.replace(" ", ""))
    return s.strip("~〜")

rows = db.execute("""
    select n.flds, r.ease, r.id from cards c join notes n on n.id = c.nid
    join revlog r on r.id = (select min(id) from revlog x where x.cid = c.id and x.type != 4 and x.ease between 1 and 4)
    where n.mid = ? order by r.id""", mid).fetchall()
out, count, seen = [], collections.Counter(), set()
for flds, ease, t in rows:
    count["answered cards"] += 1
    f = flds.split("\x1f")
    w, r = strip(clean(f[ei])), strip(kana(f[ri]))
    if re.search(r"[、,/()~〜・]", w):
        count["skipped: several forms on one card"] += 1; continue
    if not re.fullmatch(r"[\u3040-\u30ffー]+", r):
        count["skipped: reading not plain kana"] += 1; continue
    if (w, r) in seen:
        count["skipped: repeated word"] += 1; continue
    seen.add((w, r))
    out.append({"w": w, "r": r, "known": ease > 1, "t": t})
count["kept"] = len(out)
count["kept, passed first time"] = sum(x["known"] for x in out)
fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as fh:
    json.dump(out, fh, ensure_ascii=False)
for k, v in count.items():
    print(f"{v:6d}  {k}")
