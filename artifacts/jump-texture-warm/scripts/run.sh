#!/bin/sh
# Runs the jump sequence on desktop and on the mobile tier with a 4x slower CPU.
# Usage: sh artifacts/jump-texture-warm/scripts/run.sh <before|after>
set -e
A=artifacts/jump-texture-warm
OUT=$A/$1
mkdir -p $OUT
SCENE="--pos -418,700 --snap --vehicle car --time 13 --weather clear --hitches --state --eval @$A/scripts/jump-seq.js"
node scripts/shot.mjs $OUT/desktop-seq.png $SCENE > $OUT/desktop-seq.log 2>&1 &
node scripts/shot.mjs $OUT/mobile-seq.png --mobile --cpu 4 $SCENE > $OUT/mobile-seq.log 2>&1 &
wait
node $A/scripts/report.mjs $OUT/desktop-seq.json $OUT/mobile-seq.json
