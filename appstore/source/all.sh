# All trailers: 886 x 1920 for the App Store, 1080 x 1920 for social media.
cd "$(dirname "$0")"; for w in 886 1080; do for n in brainrot tasteful best; do node render.mjs $n $w || exit 1; done; done
node render.mjs algorithms 1080
