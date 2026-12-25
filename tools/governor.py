#!/usr/bin/env python3
"""
Live compute governor for Yomeru on a 16 GB / 8-core Mac.

Serializes long-running, un-timed heavy node/python compute jobs using SIGSTOP/SIGCONT
so at most MAX_ACTIVE run at once (FIFO by PID), preventing swap thrashing and thermal
throttling without killing anything or confusing Claude Code.

Safety rules:
  - Never pauses anything whose ancestor chain includes `timeout` (avoids false timeouts).
  - Never pauses short jobs (< MIN_AGE_SEC) or unit tests (`node --test`).
  - Never pauses Claude, Antigravity, http.server, MCP servers, or system processes.
  - On exit (SIGTERM/SIGINT/SIGHUP or stopfile), immediately SIGCONT-resumes every PID it paused.

Usage:
  python3 tools/governor.py                 # run daemon (auto-exits after 15m idle)
  python3 tools/governor.py --resume-all    # immediately resume any paused PIDs and stop daemon
  python3 tools/governor.py --status        # print current state
"""
import atexit
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

SCRATCH = Path("/private/tmp/claude-501/s/011021304471/scratchpad")
STATE_FILE = SCRATCH / "governor.state.json"
LOG_FILE = SCRATCH / "governor.log"
PID_FILE = Path("/tmp/yomeru-governor.pid")
STOP_FILE = Path("/tmp/yomeru-governor.stop")
LEGACY_LOCK_PID = SCRATCH / "heavy.lock" / "pid"

MAX_ACTIVE = int(os.environ.get("YOMERU_GOV_MAX_ACTIVE", "1"))
MIN_AGE_SEC = int(os.environ.get("YOMERU_GOV_MIN_AGE", "8"))
POLL_SEC = 2.0
IDLE_EXIT_SEC = 900  # auto-exit cleanly after 15 min of no heavy compute

SELF_PID = os.getpid()
STOPPED_PIDS: set[int] = set()
RUNNING = True

HEAVY_CMD_RE = re.compile(
    r"(?:/Users/yuta/Documents/yomeru|/private/tmp/claude-501/s/|"
    r"\b(?:build_sentences|build_words|build_local_defs|rate_words|bench\.js|race\.js|"
    r"feedbench\.js|conformance\.js|seeds\.mjs|aa\.mjs|hang\.mjs|runsim\.mjs|q5a\.mjs|"
    r"tune\.mjs|c2\.py|p1\.py|why\.mjs)\b)"
)
EXCLUDE_RE = re.compile(
    r"(?:governor\.py|Claude Helper|Antigravity|script-docs|http\.server|"
    r"node --test|crashpad_handler|language_server)"
)


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}\n"
    try:
        SCRATCH.mkdir(parents=True, exist_ok=True)
        with open(LOG_FILE, "a") as f:
            f.write(line)
    except OSError:
        pass


def parse_etime(s: str) -> int:
    # [[dd-]hh:]mm:ss
    s = s.strip()
    days = 0
    if "-" in s:
        d, s = s.split("-", 1)
        days = int(d)
    parts = [int(x) for x in s.split(":")]
    if len(parts) == 2:
        return days * 86400 + parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]
    return 0


def snapshot_procs() -> dict[int, dict]:
    out = subprocess.check_output(
        ["ps", "-ax", "-o", "pid=,ppid=,pcpu=,rss=,etime=,stat=,command="],
        text=True,
        stderr=subprocess.DEVNULL,
    )
    procs: dict[int, dict] = {}
    for line in out.splitlines():
        parts = line.strip().split(None, 6)
        if len(parts) < 7:
            continue
        try:
            pid = int(parts[0])
            ppid = int(parts[1])
            pcpu = float(parts[2])
            rss_kb = int(parts[3])
            age = parse_etime(parts[4])
            stat = parts[5]
            cmd = parts[6]
        except ValueError:
            continue
        procs[pid] = {
            "pid": pid,
            "ppid": ppid,
            "pcpu": pcpu,
            "rss_mb": round(rss_kb / 1024, 1),
            "age": age,
            "stat": stat,
            "cmd": cmd,
        }
    return procs


def has_timeout_ancestor(pid: int, procs: dict[int, dict]) -> bool:
    cur = pid
    seen = set()
    while cur in procs and cur not in seen:
        seen.add(cur)
        cmd = procs[cur]["cmd"]
        # Match `timeout 100 ...` or `/opt/homebrew/bin/timeout ...`
        first = cmd.split(None, 1)[0]
        if os.path.basename(first) in ("timeout", "gtimeout"):
            return True
        cur = procs[cur]["ppid"]
    return False


def is_descendant_of(pid: int, ancestor_pid: int, procs: dict[int, dict]) -> bool:
    cur = pid
    seen = set()
    while cur in procs and cur not in seen:
        if cur == ancestor_pid:
            return True
        seen.add(cur)
        cur = procs[cur]["ppid"]
    return False


def is_heavy_worker(p: dict, procs: dict[int, dict]) -> bool:
    pid = p["pid"]
    if pid == SELF_PID:
        return False
    cmd = p["cmd"]
    if EXCLUDE_RE.search(cmd):
        return False
    first = os.path.basename(cmd.split(None, 1)[0])
    if first not in ("node", "python3", "python3.13", "python"):
        return False
    if not HEAVY_CMD_RE.search(cmd):
        return False
    if p["age"] < MIN_AGE_SEC and pid not in STOPPED_PIDS:
        return False
    if has_timeout_ancestor(pid, procs):
        return False
    # Ignore pure parent wrapper like `node build_sentences.mjs` when it spawned a child node worker
    for other in procs.values():
        if other["ppid"] == pid and os.path.basename(other["cmd"].split(None, 1)[0]) in ("node", "python3", "python3.13"):
            return False
    return True


def sig_send(pid: int, sig: int) -> bool:
    try:
        os.kill(pid, sig)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return False


def resume_all() -> None:
    pids = set(STOPPED_PIDS)
    if STATE_FILE.exists():
        try:
            data = json.loads(STATE_FILE.read_text())
            pids.update(data.get("stopped", []))
        except Exception:
            pass
    for pid in sorted(pids):
        if sig_send(pid, signal.SIGCONT):
            log(f"RESUMED pid={pid} (shutdown)")
        STOPPED_PIDS.discard(pid)
    write_state([], [], [])


def write_state(active: list[dict], queued: list[dict], timed: list[dict]) -> None:
    try:
        SCRATCH.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(
            json.dumps(
                {
                    "pid": SELF_PID,
                    "updated": time.strftime("%Y-%m-%dT%H:%M:%S"),
                    "load1": round(os.getloadavg()[0], 2),
                    "max_active": MAX_ACTIVE,
                    "active": [{"pid": p["pid"], "rss_mb": p["rss_mb"], "cmd": p["cmd"][:120]} for p in active],
                    "queued": [{"pid": p["pid"], "rss_mb": p["rss_mb"], "cmd": p["cmd"][:120]} for p in queued],
                    "timed_exempt": [{"pid": p["pid"], "cmd": p["cmd"][:120]} for p in timed],
                    "stopped": sorted(STOPPED_PIDS),
                },
                indent=2,
            )
        )
    except OSError:
        pass


def handle_exit(signum, frame):
    global RUNNING
    RUNNING = False


def main() -> None:
    if "--status" in sys.argv:
        if STATE_FILE.exists():
            print(STATE_FILE.read_text())
        else:
            print("governor not running")
        return

    if "--resume-all" in sys.argv:
        STOP_FILE.write_text("stop\n")
        if PID_FILE.exists():
            try:
                old_pid = int(PID_FILE.read_text().strip())
                os.kill(old_pid, signal.SIGTERM)
                time.sleep(0.5)
            except Exception:
                pass
        resume_all()
        STOP_FILE.unlink(missing_ok=True)
        PID_FILE.unlink(missing_ok=True)
        print("All paused jobs resumed and governor stopped.")
        return

    # Single-instance check
    if PID_FILE.exists():
        try:
            old_pid = int(PID_FILE.read_text().strip())
            os.kill(old_pid, 0)
            print(f"governor already running (pid={old_pid})")
            return
        except Exception:
            pass

    STOP_FILE.unlink(missing_ok=True)
    PID_FILE.write_text(f"{SELF_PID}\n")
    signal.signal(signal.SIGTERM, handle_exit)
    signal.signal(signal.SIGINT, handle_exit)
    signal.signal(signal.SIGHUP, handle_exit)
    atexit.register(resume_all)
    atexit.register(lambda: PID_FILE.unlink(missing_ok=True))

    log(f"STARTED governor pid={SELF_PID} max_active={MAX_ACTIVE}")
    last_busy = time.monotonic()
    current_active: set[int] = set()

    while RUNNING and not STOP_FILE.exists():
        procs = snapshot_procs()
        # Drop exited PIDs from our stopped/active sets
        for pid in list(STOPPED_PIDS):
            if pid not in procs:
                STOPPED_PIDS.discard(pid)
        current_active = {pid for pid in current_active if pid in procs}

        lock_owner = None
        if LEGACY_LOCK_PID.exists():
            try:
                lock_owner = int(LEGACY_LOCK_PID.read_text().strip())
            except Exception:
                lock_owner = None

        heavy = [p for p in procs.values() if is_heavy_worker(p, procs)]
        timed = [
            p
            for p in procs.values()
            if p["pid"] != SELF_PID
            and os.path.basename(p["cmd"].split(None, 1)[0]) in ("node", "python3", "python3.13")
            and HEAVY_CMD_RE.search(p["cmd"])
            and has_timeout_ancestor(p["pid"], procs)
        ]

        if heavy:
            last_busy = time.monotonic()
            # Priority: (1) heavy.lock holder, (2) already-chosen active job (run to completion), (3) oldest PID (strict FIFO)
            def sort_key(p):
                owns_lock = 0 if (lock_owner and is_descendant_of(p["pid"], lock_owner, procs)) else 1
                keep_active = 0 if p["pid"] in current_active else 1
                return (owns_lock, keep_active, p["pid"])

            heavy.sort(key=sort_key)
            active = heavy[:MAX_ACTIVE]
            queued = heavy[MAX_ACTIVE:]
            current_active = {p["pid"] for p in active}

            for p in active:
                if p["pid"] in STOPPED_PIDS or "T" in p["stat"]:
                    if sig_send(p["pid"], signal.SIGCONT):
                        log(f"CONT pid={p['pid']} rss={p['rss_mb']}MB cmd={p['cmd'][:100]}")
                    STOPPED_PIDS.discard(p["pid"])

            for p in queued:
                if p["pid"] not in STOPPED_PIDS and "T" not in p["stat"]:
                    if sig_send(p["pid"], signal.SIGSTOP):
                        STOPPED_PIDS.add(p["pid"])
                        log(f"STOP pid={p['pid']} rss={p['rss_mb']}MB cmd={p['cmd'][:100]}")

            write_state(active, queued, timed)
        else:
            write_state([], [], timed)
            if time.monotonic() - last_busy > IDLE_EXIT_SEC:
                log("Idle timeout reached, exiting cleanly.")
                break

        time.sleep(POLL_SEC)

    resume_all()
    log("EXITED cleanly.")


if __name__ == "__main__":
    main()
