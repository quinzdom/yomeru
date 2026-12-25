#!/bin/zsh
# One heavy command at a time on this Mac; others wait in line.   tools/heavy.sh node bench.js ... --jobs 4
# Uses an atomic kernel flock (no TOCTOU race) + honors legacy heavy.lock for already-running callers.
# Also caps BLAS/libuv threads to 4 (M3 performance cores) so heavy jobs don't thermally throttle the Mac.

SCRATCH=/private/tmp/claude-501/s/011021304471/scratchpad
mkdir -p "$SCRATCH"
FLOCK_FILE="$SCRATCH/heavy.flock"
LEGACY_LOCK="$SCRATCH/heavy.lock"

export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}"
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-4}"
export OPENBLAS_NUM_THREADS="${OPENBLAS_NUM_THREADS:-4}"
export VECLIB_MAXIMUM_THREADS="${VECLIB_MAXIMUM_THREADS:-4}"
export YOMERU_MAX_JOBS="${YOMERU_MAX_JOBS:-4}"

exec /usr/bin/python3 -c '
import fcntl, os, signal, subprocess, sys, time

flock_path, legacy_dir, cmd = sys.argv[1], sys.argv[2], sys.argv[3:]
if not cmd:
    sys.exit(0)

fd = os.open(flock_path, os.O_CREAT | os.O_RDWR, 0o644)
fcntl.flock(fd, fcntl.LOCK_EX)

# Wait for any pre-upgrade legacy heavy.sh process still holding heavy.lock
pid_file = os.path.join(legacy_dir, "pid")
while os.path.isdir(legacy_dir):
    try:
        with open(pid_file) as f:
            old_pid = int(f.read().strip())
        os.kill(old_pid, 0)
        time.sleep(1.5)
    except Exception:
        break

# Publish our PID in legacy heavy.lock so any pre-upgrade waiters also wait for us
try:
    os.makedirs(legacy_dir, exist_ok=True)
    with open(pid_file, "w") as f:
        f.write(f"{os.getpid()}\n")
except OSError:
    pass

child = None
def forward(sig, _frame):
    if child and child.poll() is None:
        try:
            child.send_signal(sig)
        except OSError:
            pass

for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(s, forward)

try:
    os.nice(5)
except OSError:
    pass

try:
    child = subprocess.Popen(cmd)
    rc = child.wait()
finally:
    try:
        if os.path.isfile(pid_file):
            with open(pid_file) as f:
                if f.read().strip() == str(os.getpid()):
                    os.unlink(pid_file)
                    os.rmdir(legacy_dir)
    except OSError:
        pass
    fcntl.flock(fd, fcntl.LOCK_UN)
    os.close(fd)

sys.exit(rc)
' "$FLOCK_FILE" "$LEGACY_LOCK" "$@"
