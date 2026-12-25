#!/bin/zsh
# Build Yomeru, install it on the simulator and open it.
#   ios/tools/sim.sh [--no-build] [launch arguments]     e.g. ios/tools/sim.sh -YomeruTest YES
# -YomeruTest YES: an empty test log that is thrown away; the real log is never touched. With -YomeruKeep YES it is kept.
# Environment: YOMERU_SIM (simulator name or id), YOMERU_BUILD (folder for build products).
set -e
cd "$(dirname "$0")/.."
DEVICE=${YOMERU_SIM:-iPhone 18 Pro}
BUILD=${YOMERU_BUILD:-$HOME/Library/Caches/yomeru-build}
[[ -f Yomeru/Resources/pack.sqlite ]] || python3 -I tools/pack.py
xcrun simctl bootstatus "$DEVICE" -b >/dev/null
if [[ "$1" == "--no-build" ]]; then
  shift
else
  LOG=$(mktemp)
  if ! xcodebuild -project Yomeru.xcodeproj -scheme Yomeru -destination "platform=iOS Simulator,name=$DEVICE" \
      -derivedDataPath "$BUILD" -jobs 5 -quiet build >"$LOG" 2>&1; then
    grep -E "error:" "$LOG" | sort -u || tail -20 "$LOG"
    exit 1
  fi
  grep -E "warning:" "$LOG" | grep -v appintents | sort -u || true
  rm -f "$LOG"
  xcrun simctl install "$DEVICE" "$BUILD/Build/Products/Debug-iphonesimulator/Yomeru.app"
fi
open -g -a Simulator 2>/dev/null || true
xcrun simctl launch --terminate-running-process "$DEVICE" xyz.dcdnt.yomeru "$@"
