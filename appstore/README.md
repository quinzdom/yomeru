# App Store materials

| What | Where |
|---|---|
| Name, subtitle, description, keywords (JA, EN) | `listing.md` |
| Privacy policy page | `privacy.html` |
| Privacy label, age rating, review notes | `submission.md` |
| Icon, 1024 px, in the present colours | `icon-1024.png` (the app still has its old icon) |
| Pictures, 1320 × 2868 | `screenshots/en`, `screenshots/ja` |
| Trailers | `trailers/`: 886 × 1920 for the App Store, 1080 × 1920 for social media |

Remake: `python3 source/audio.py` (sound and timing), `../tools/heavy.sh zsh source/all.sh` (trailers), `zsh source/shots.sh` (pictures).
One frame sheet: `node source/render.mjs best --at 1,5,14 sheet.png`.
The app pictures in `source/screens` come from the iPhone 18 Pro Max simulator with an invented history.

`trailers/algorithms-1080x1920.mp4` (2 min) explains the algorithms. Its data come from the real engine with an invented learner: `node source/algorithms_data.mjs`, then `python3 source/algorithms_audio.py`, then `node source/render.mjs algorithms 1080`. Too long for the App Store (30 s).
