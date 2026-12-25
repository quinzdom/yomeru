"""Make FSRS-6 reference values from the backend inside a local Anki install.

Reads only Anki's program files. Every collection it opens is a new, empty one
in the work folder given on the command line, filled with synthetic cards; the
user's own collection is never opened.

Usage (run with an Anki Python 3.13 and -B so nothing is written beside Anki):
    python3.13 -B anki_reference.py SITE_PACKAGES WORK_DIR OUT.json
"""
import json, os, random, sys, time

sys.dont_write_bytecode = True
site, work, out = sys.argv[1:4]
sys.path.insert(0, site)

import anki.buildinfo as buildinfo
import anki.scheduler_pb2 as pb
from anki.collection import Collection

work = os.path.abspath(work)
assert "Anki2" not in work and "Library" not in work, "work folder must not be Anki's"
os.makedirs(work, exist_ok=True)
path = os.path.join(work, "ref-%d.anki2" % os.getpid())
assert not os.path.exists(path)
col = Collection(path)

DEFAULT = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
           0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542]
LO = [0.05, 0.1, 0.3, 1.0, 3.0, 0.3, 1.0, 0.001, 0.8, 0.02, 0.2, 0.5, 0.01, 0.05, 0.5, 0.2, 1.0, 0.05, 0.02, 0.01, 0.1]
HI = [2.0, 5.0, 12.0, 40.0, 9.0, 1.5, 4.0, 0.5, 3.0, 0.6, 2.0, 3.0, 0.2, 0.7, 2.8, 1.0, 4.0, 1.5, 1.0, 0.5, 0.6]

rnd = random.Random(20261223)
DAY = 86400
col.set_config("fsrs", True)
col.set_config("loadBalancerEnabled", False)
deck = 1
next_day = col.sched.day_cutoff           # start of tomorrow's study day, seconds
noon_today = next_day - DAY + 3600        # one hour into today's study day


def set_params(w, retention, max_ivl=36500, learn=(1.0, 10.0), relearn=(10.0,)):
    conf = col.decks.config_dict_for_deck_id(deck)
    conf["fsrsParams6"] = list(w)
    conf["fsrsWeights"] = []
    conf["fsrsParams5"] = []
    conf["desiredRetention"] = retention
    conf["rev"]["maxIvl"] = max_ivl
    conf["new"]["delays"] = list(learn)
    conf["lapse"]["delays"] = list(relearn)
    col.decks.update_config(conf)


model = col.models.by_name("Basic")


def new_card(tag):
    note = col.new_note(model)
    note["Front"] = tag
    col.add_note(note, deck)
    return note.cards()[0].id


def random_history():
    """[grade, days since the previous review], first gap 0."""
    n = rnd.choice([1, 1, 2, 2, 3, 3, 4, 5, 6, 8, 10, 14])
    h = [[rnd.choice([1, 2, 3, 3, 4]), 0]]
    for _ in range(n - 1):
        gap = 0 if rnd.random() < 0.3 else max(1, round(rnd.lognormvariate(1.8, 1.3)))
        h.append([rnd.choices([1, 2, 3, 4], [2, 2, 5, 1.5])[0], min(gap, 400)])
    return h


rev_id = 0


def put_revlog(cid, history):
    """Write a review log whose study-day gaps are exactly the ones asked for."""
    global rev_id
    total = sum(g for _, g in history)
    day = -total
    rows = []
    for i, (grade, gap) in enumerate(history):
        day += gap if i else 0
        rev_id += 1
        ms = (noon_today + day * DAY) * 1000 + i * 60000 + rev_id
        kind = 0 if i == 0 else 1
        rows.append((ms, cid, -1, grade, max(1, gap), 1, 2500, 5000, kind))
    col.db.executemany("insert into revlog (id,cid,usn,ease,ivl,lastIvl,factor,time,type) values (?,?,?,?,?,?,?,?,?)", rows)


result = {"source": "Anki %s backend" % buildinfo.version, "params": [], "memory": [], "next": [], "learning": [], "fuzz": []}
param_sets = [(DEFAULT, 0.9)]
for k in range(9):
    w = [round(rnd.uniform(a, b), 4) for a, b in zip(LO, HI)]
    w[1] = round(max(w[1], w[0]), 4)
    w[2] = round(max(w[2], w[1]), 4)
    w[3] = round(max(w[3], w[2]), 4)
    param_sets.append((w, rnd.choice([0.8, 0.85, 0.9, 0.92, 0.95])))

for pi, (w, dr) in enumerate(param_sets):
    result["params"].append({"w": w, "retention": dr})
    set_params(w, dr)

    # 1. memory state after a whole review history
    for k in range(120 if pi == 0 else 40):
        cid = new_card("m%d-%d" % (pi, k))
        h = random_history()
        put_revlog(cid, h)
        r = col._backend.compute_memory_state(cid)
        result["memory"].append([pi, h, r.state.stability, r.state.difficulty])

    # 2. the four next states and intervals of a review card
    for k in range(120 if pi == 0 else 40):
        cid = new_card("n%d-%d" % (pi, k))
        s = round(min(9000.0, max(0.05, rnd.lognormvariate(2.3, 1.7))), 4)
        d = round(rnd.uniform(1, 10), 3)
        ivl = max(1, round(s * rnd.uniform(0.5, 1.6)))
        elapsed = 0 if rnd.random() < 0.12 else max(1, round(ivl * rnd.lognormvariate(0, 0.5)))
        data = json.dumps({"s": s, "d": d, "dr": dr, "decay": w[20], "lrt": noon_today - elapsed * DAY})
        due = col.sched.today - elapsed + ivl
        col.db.execute("update cards set type=2,queue=2,ivl=?,due=?,factor=2500,reps=5,lapses=0,data=? where id=?", ivl, due, data, cid)
        st = col._backend.get_scheduling_states(cid)
        row = []
        for g in ("again", "hard", "good", "easy"):
            n = getattr(st, g).normal
            if n.WhichOneof("kind") == "review":
                row.append([n.review.memory_state.stability, n.review.memory_state.difficulty, n.review.scheduled_days])
            else:
                rl = n.relearning
                row.append([rl.review.memory_state.stability, rl.review.memory_state.difficulty,
                            rl.review.scheduled_days, rl.learning.scheduled_secs])
        result["next"].append([pi, s, d, ivl, elapsed, row])

# 3. learning steps from a new card and from each step, default parameters
for steps in ([1.0, 10.0], [10.0], [1.0, 10.0, 60.0], []):
    set_params(DEFAULT, 0.9, learn=steps)
    cid = new_card("l%s" % steps)

    def dump(st):
        row = []
        for g in ("again", "hard", "good", "easy"):
            n = getattr(st, g).normal
            kind = n.WhichOneof("kind")
            if kind == "learning":
                row.append(["learning", n.learning.scheduled_secs, n.learning.remaining_steps,
                            n.learning.memory_state.stability, n.learning.memory_state.difficulty])
            else:
                row.append([kind, n.review.scheduled_days, 0,
                            n.review.memory_state.stability, n.review.memory_state.difficulty])
        return row

    result["learning"].append([steps, None, dump(col._backend.get_scheduling_states(cid))])
    for remaining in range(1, len(steps) + 1):
        cid = new_card("l%s-%d" % (steps, remaining))
        s, d = 2.3065, 2.1181
        data = json.dumps({"s": s, "d": d, "dr": 0.9, "decay": 0.1542, "lrt": int(time.time()) - 60})
        col.db.execute("update cards set type=1,queue=1,ivl=0,due=?,left=?,reps=1,data=? where id=?",
                       int(time.time()) - 1, remaining, data, cid)
        result["learning"].append([steps, remaining, dump(col._backend.get_scheduling_states(cid))])

# 4. the range of fuzzed intervals: many cards with the same state, different ids
set_params(DEFAULT, 0.9)
for s, d, ivl, elapsed in [(3, 5, 3, 3), (8, 5, 8, 8), (20, 4, 20, 20), (60, 6, 60, 60), (300, 5, 300, 300), (5, 5, 5, 1), (1.2, 8, 1, 1)]:
    seen = {}  # "hard/good/easy" -> how many cards got exactly that triple
    for k in range(600):
        cid = new_card("f%s-%d" % (s, k))
        data = json.dumps({"s": s, "d": d, "dr": 0.9, "decay": 0.1542, "lrt": noon_today - elapsed * DAY})
        col.db.execute("update cards set type=2,queue=2,ivl=?,due=?,factor=2500,reps=5,data=? where id=?",
                       ivl, col.sched.today - elapsed + ivl, data, cid)
        st = col._backend.get_scheduling_states(cid)
        key = "/".join(str(getattr(st, g).normal.review.scheduled_days) for g in ("hard", "good", "easy"))
        seen[key] = seen.get(key, 0) + 1
    result["fuzz"].append([s, d, ivl, elapsed, seen])

col.close()
for suffix in ("", "-wal", "-shm", "-journal"):
    if os.path.exists(path + suffix):
        os.remove(path + suffix)
def short(x):
    if isinstance(x, float):
        return float("%.8g" % x)
    if isinstance(x, list):
        return [short(v) for v in x]
    if isinstance(x, dict):
        return {k: short(v) for k, v in x.items()}
    return x


result = short(result)
with open(out, "w") as f:
    json.dump(result, f, separators=(",", ":"))
print(result["source"], {k: len(v) for k, v in result.items() if isinstance(v, list)})
