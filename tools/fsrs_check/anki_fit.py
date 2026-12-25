"""Fit the simulated learners with Anki's own optimiser, for comparison.

Usage: python3.13 -B anki_fit.py SITE_PACKAGES WORK_DIR items.json OUT.json
Uses a new, empty collection in WORK_DIR; never the user's.
"""
import contextlib, io, json, os, sys

sys.dont_write_bytecode = True
site, work, src, out = sys.argv[1:5]
sys.path.insert(0, site)
import anki.buildinfo
import anki.scheduler_pb2 as pb
from anki.collection import Collection

work = os.path.abspath(work)
assert "Anki2" not in work and "Library" not in work, "work folder must not be Anki's"
path = os.path.join(work, "fit-%d.anki2" % os.getpid())
col = Collection(path)
result = {}
for learner in json.load(open(src)):
    items = []
    for card in learner["items"]:
        reviews = [pb.FsrsReview(rating=g, delta_t=t) for g, t in card]
        for k in range(1, len(reviews)):
            if card[k][1] > 0:
                items.append(pb.FsrsItem(reviews=reviews[: k + 1]))
    with contextlib.redirect_stdout(io.StringIO()):  # hides "blocked main thread" notices
        r = col._backend.compute_fsrs_params_from_items(items)
    result[learner["name"]] = [round(float(x), 6) for x in r.params]
col.close()
for s in ("", "-wal", "-shm", "-journal"):
    if os.path.exists(path + s):
        os.remove(path + s)
json.dump(result, open(out, "w"))
print(anki.buildinfo.version, len(result), "learners;", next(iter(result.values())))
