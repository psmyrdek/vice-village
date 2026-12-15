# Terrain, roads and grass during driving

Baseline 831ec2a uses the same profiler as the changed game. Each before/after pair uses scenes.json and the same shot defaults. The five JPEGs in each directory show core (Zarzecze), outer (night rain), town (Żywiec), dam (Tresna) and pass (Przegibek in snow). Mobile is portrait, landscape uses 844×390 and desktop uses the desktop tier. Traffic, walkers, wind and snow can move between shots.

Main view averages over eight frames per scene and five scenes, excluding shadow and post passes

- Mobile portrait went from 862,092 to 736,616 triangles and 178.8 to 175.6 calls.
- Mobile landscape went from 1,034,169 to 946,405 triangles and 292.6 to 284 calls.
- Desktop went from 1,901,810 to 1,806,181 triangles and 297 to 288.6 calls.

All 15 pairs had zero invalid pixels, bad normals or frozen transform drift. At the dam all 99 terrain tile hashes and the expanded grass blade hash matched. Toggling the entire chunkCull switch within one mobile frame produced identical RGB in four views. At the dam 30,063 pixels differed by up to 4/255. The baseline also differs there (100,602 pixels, up to 23/255 in a separate run). All terrain draw ranges were restored.

Two 20 s mobile Chrome drives at 4× CPU slowdown during other capture work gave inconsistent results. Median frame times were 75.5 and 83.4 ms before, 114.1 and 73.5 ms after. Sampled allocations were 8.73 and 9.65 MiB/s before, 11.76 and 6.73 after. These runs establish no sustained FPS or allocation improvement. Physical iPhone Safari remains untested.

Run from the repository root, varying the output directory and replacing --mobile with --mobile --viewport 844x390 or omitting it for desktop.

```sh
npm run shot -- /tmp/vv-captures/ --scenes artifacts/mobile-perf/render/scenes.json --mobile --eval @artifacts/mobile-perf/scripts/passes.js
npm run shot -- /tmp/vv-check/ --scenes artifacts/mobile-perf/render/scenes.json --mobile --eval @artifacts/mobile-perf/scripts/cull-check.js
npm run shot -- --state --mobile --pos 2468,-2984 --snap --weather clear --time 15 --eval @artifacts/mobile-perf/scripts/geometry.js
npm run shot -- --state --mobile --cpu 4 --vehicle car --pos -35,205 --time 13 --weather clear --eval @artifacts/mobile-perf/scripts/drive.js --alloc 20000 --hitches
```
