#!/bin/zsh
# Offload heavy yomeru compute (bench.js, race.js, feedbench.js, conformance.js) to any Linux SSH box.
#
# Quickstart (Ubuntu 24.04 on Vultr / DigitalOcean / Linode / GCP / AWS):
#   1. Create an Ubuntu 24.04 VM with your SSH key (~1 min)
#   2. export YOMERU_REMOTE=root@<server-ip>
#   3. tools/cloud_run.sh --setup
#   4. tools/cloud_run.sh --run "node tools/bench/bench.js main --runs 24 --jobs 16 --json out.json" --pull out.json
#
# Privacy: excludes ios/, data/local/, and data/raw/ by default (no personal Anki/dicts/books).
# Pass --with-local only if you explicitly want to copy local datasets to a private server.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REMOTE="${YOMERU_REMOTE:-}"
REMOTE_DIR="${YOMERU_REMOTE_DIR:-~/yomeru}"
WITH_LOCAL=0
ACTION=""
CMD=""
PULL_PATH=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote) REMOTE="$2"; shift 2 ;;
    --with-local) WITH_LOCAL=1; shift ;;
    --setup) ACTION="setup"; shift ;;
    --sync-only) ACTION="sync"; shift ;;
    --run) ACTION="run"; CMD="$2"; shift 2 ;;
    --pull) PULL_PATH="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "Unknown arg: $1 (see --help)" >&2; exit 2 ;;
  esac
done

if [[ -z "$REMOTE" ]]; then
  echo "Set YOMERU_REMOTE=user@host (or pass --remote user@host). Run with --help for setup steps." >&2
  exit 2
fi

SSH_OPTS=(-o StrictHostKeyChecking=accept-new -o ControlMaster=auto -o ControlPath=/tmp/yomeru-ssh-%r@%h:%p -o ControlPersist=10m)

sync_up() {
  local excludes=(
    --exclude='.git/'
    --exclude='ios/'
    --exclude='data/local/'
    --exclude='data/raw/'
    --exclude='**/__pycache__/'
    --exclude='.DS_Store'
  )
  if [[ "$WITH_LOCAL" -eq 1 ]]; then
    excludes=(--exclude='.git/' --exclude='ios/' --exclude='**/__pycache__/' --exclude='.DS_Store')
  fi
  echo "Syncing $ROOT -> $REMOTE:$REMOTE_DIR ..."
  rsync -az --delete "${excludes[@]}" -e "ssh ${SSH_OPTS[*]}" "$ROOT/" "$REMOTE:$REMOTE_DIR/"
}

case "$ACTION" in
  setup)
    echo "Installing Node 22 + Python 3 on $REMOTE ..."
    ssh "${SSH_OPTS[@]}" "$REMOTE" 'bash -s' <<'REMOTE_EOF'
set -euo pipefail
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo apt-get install -y rsync python3
echo "Ready: node $(node -v), python $(python3 --version), CPUs $(nproc), RAM $(free -h | awk '/Mem:/{print $2}')"
REMOTE_EOF
    ;;
  sync)
    sync_up
    ;;
  run)
    sync_up
    echo "Running on $REMOTE ..."
    ssh "${SSH_OPTS[@]}" "$REMOTE" "cd $REMOTE_DIR && export YOMERU_MAX_JOBS=\$(nproc) && $CMD"
    if [[ -n "$PULL_PATH" ]]; then
      echo "Pulling $PULL_PATH back ..."
      rsync -az -e "ssh ${SSH_OPTS[*]}" "$REMOTE:$REMOTE_DIR/$PULL_PATH" "$ROOT/$PULL_PATH"
    fi
    ;;
  *)
    echo "Specify --setup, --sync-only, or --run \"<command>\". See --help." >&2
    exit 2 ;;
esac
