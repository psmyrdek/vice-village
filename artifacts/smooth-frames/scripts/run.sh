#!/bin/bash
# run.sh <label> [desktop|mobile]: both drives on both tiers (one after the other: they share the GPU), into $OUT/<label>-<tier>.json
set -u
OUT=${OUT:?}; L=$1; T=${2:-both}; cd "$(dirname "$0")/../../.."
[ $T != mobile ] && npm run -s shot -- "$OUT/$L-desktop.png" --state --cold-shaders --viewport 1728x1050 --dpr 2 --pixel-ratio auto --eval @artifacts/smooth-frames/scripts/drive.js > "$OUT/$L-desktop.log" 2>&1; echo "desktop $?"
[ $T != desktop ] && npm run -s shot -- "$OUT/$L-mobile.png" --state --cold-shaders --mobile --cpu 4 --pixel-ratio auto --eval @artifacts/smooth-frames/scripts/drive.js > "$OUT/$L-mobile.log" 2>&1; echo "mobile $?"
