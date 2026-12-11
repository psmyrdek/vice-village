#!/bin/bash
# usage: perf-run.sh <worktree> <label> [out dir]
ROOT=$1; L=$2; O=${3:-/tmp/vv-perf}/$L; mkdir -p $O
cd $ROOT
cat > $O/static.json <<'J'
[{"name":"core","pos":[0,30,0],"snap":true,"vehicle":"car","time":17,"weather":"clear","ui":true,"eval":"(async()=>{await __vv.frames(400);return 1})()"},
 {"name":"zywiec","pos":[1927,2366,187],"snap":true,"vehicle":"car","time":17,"weather":"clear","ui":true,"eval":"(async()=>{await __vv.frames(400);return 1})()"}]
J
for M in desk mob; do
  F=""; [ $M = mob ] && F="--mobile --cpu 4"
  node scripts/shot.mjs $O/static-$M/ --scenes $O/static.json --state --hitches $F > $O/static-$M.log 2>&1
  node scripts/shot.mjs $O/prof-core-$M.png --pos 0,30,0 --snap --vehicle car --time 17 --weather clear --wait 4000 --profile 5000 $F > $O/prof-core-$M.log 2>&1
  node scripts/shot.mjs $O/prof-zyw-$M.png --pos 1927,2366,187 --snap --vehicle car --time 17 --weather clear --wait 4000 --profile 5000 $F > $O/prof-zyw-$M.log 2>&1
  node scripts/shot.mjs $O/drive-$M/ --scenes artifacts/feature-switches/drive-scenes.json --hitches --eval @artifacts/round-4/scripts/drive-runs.js $F > $O/drive-$M.log 2>&1
  node scripts/shot.mjs $O/tp-$M.png --pos -418,700 --snap --vehicle car --time 13 --weather clear --hitches --eval @artifacts/smart-streaming/scripts/teleport-seq.js $F > $O/tp-$M.log 2>&1
done
echo DONE $L
