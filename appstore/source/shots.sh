# Store pictures, 1320 x 2868, English and Japanese.
cd "$(dirname "$0")"; mkdir -p ../screenshots/en ../screenshots/ja
names=(1-sentence 2-answer 3-review 4-level 5-kanji 6-based)
for l in en ja; do for i in 0 1 2 3 4 5; do o="$PWD/../screenshots/$l/${names[$((i+1))]}.png"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --allow-file-access-from-files --hide-scrollbars --force-device-scale-factor=1 --window-size=1320,2868 --virtual-time-budget=3000 --screenshot="$o" "file://$PWD/shots.html?i=$i&l=$l" 2>/dev/null
ffmpeg -v error -y -i "$o" -pix_fmt rgb24 "$o.tmp.png" && mv "$o.tmp.png" "$o"; done; done
