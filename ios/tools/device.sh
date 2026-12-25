#!/bin/zsh
# Build Yomeru (Release, signed with the team set in the project), and install it on your iPhone. It never opens the app: the user wants to do that.
# A free Apple Account's install stops opening after 7 days; run this again to renew it.
#   ios/tools/device.sh [device-udid]      (default: the first paired iPhone)
# Installing again keeps the answers on the phone. Build folder: YOMERU_BUILD.
set -e
cd "$(dirname "$0")/.."
BUILD=${YOMERU_BUILD:-$HOME/Library/Caches/yomeru-build}
# The words are packed again only when something they are made from is newer than the pack.
PACK=Yomeru/Resources/pack.sqlite
if [[ ! -f $PACK || -n "$(find ../data/build ../data/local ../tools/easy_defs.tsv tools/pack.py tools/school_order.txt -name phone_backup -prune -o -type f ! -name 'pack_plain*' ! -name .DS_Store -newer $PACK -print | head -1)" ]]; then
  python3 -I tools/pack.py
fi

DEVICE=$1
if [[ -z "$DEVICE" ]]; then
  LIST=$(mktemp)
  xcrun devicectl list devices --quiet --json-output "$LIST" >/dev/null 2>&1 || true
  DEVICE=$(python3 -I -c '
import json, sys
try:
    devices = json.load(open(sys.argv[1]))["result"]["devices"]
except Exception:
    devices = []
for device in devices:
    hardware, connection = device.get("hardwareProperties", {}), device.get("connectionProperties", {})
    if hardware.get("reality") == "physical" and hardware.get("platform") == "iOS" \
            and connection.get("pairingState") == "paired":
        print(hardware.get("udid", ""))
        break
' "$LIST")
  rm -f "$LIST"
fi
if [[ -z "$DEVICE" ]]; then
  echo "No paired iPhone found. Connect it with a cable, unlock it and try again." >&2
  exit 1
fi

echo "Building for $DEVICE…"
if ! OUTPUT=$(xcodebuild -project Yomeru.xcodeproj -scheme Yomeru -configuration Release -destination "id=$DEVICE" \
    -derivedDataPath "$BUILD" -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
    -quiet build 2>&1); then
  print -r -- "$OUTPUT" | grep -E "error" >&2 || print -r -- "$OUTPUT" | tail -20 >&2
  echo "Build failed." >&2
  exit 1
fi
APP=$BUILD/Build/Products/Release-iphoneos/Yomeru.app

# The answers on the phone are saved here first; without a good copy nothing is installed. YOMERU_FIRST=1 for a phone that has no Yomeru yet.
if [[ -z "$YOMERU_FIRST" ]]; then
  COPY=../data/local/phone_backup/$(date +%Y-%m-%d-%H%M%S)-before-install
  mkdir -p "$COPY"
  xcrun devicectl device copy from --device "$DEVICE" --domain-type appDataContainer --domain-identifier xyz.dcdnt.yomeru \
    --source "Library/Application Support" --destination "$COPY" >/dev/null
  LOGFILE=$(find "$COPY" -name log.sqlite | head -1)
  [[ -n "$LOGFILE" && "$(sqlite3 "$LOGFILE" 'pragma integrity_check')" == ok ]] || { echo "No good copy of the phone's answers; not installed." >&2; exit 1; }
  echo "Saved $COPY"
fi

echo "Installing…"
xcrun devicectl device install app --device "$DEVICE" "$APP" >/dev/null
echo "Installed, not opened."
