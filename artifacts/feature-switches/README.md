# Feature switches and hitch telemetry

Tools: `src/debug/features.ts` (the switches), `src/debug/gameFeatures.ts` (how each is wired),
`src/debug/hitches.ts` (long-frame records), `vite.config.ts` (dev-server endpoint that saves them
to `.vv-debug/hitches/`), `--features` / `--hitches` in `scripts/shot.mjs`. Usage is in AGENTS.md,
"Debugging & Screenshots".

## Files

| File | What |
|---|---|
| `scenes.json`, `before/`, `after/` | Same three scenes before any code change and with the final code, all switches on. Mean pixel difference 2.9 / 2.1 / 2.0 (of 255), the same as two runs of the same code (2.7 / 2.1 / 1.9): traffic, wind and skid marks differ between runs. |
| `toggle-each-desktop-night.json` | Every switch turned off and on again at night in rain (`scripts/toggle-each.js`): draw calls, triangles and frame JS with it off. All 25 come back to the starting numbers (591 calls, 2.85 M triangles). |
| `drive-scenes.json` | The two runs driven by the autopilot (`artifacts/round-4/scripts/drive-runs.js`): `zywiec` (car, 3.5 km) and `przegibek` (road bike, 2.4 km). |
| `hitches-desktop-before-fix.json` | Hitch summary of `zywiec`, desktop 1440x810. |
| `hitches-mobile-cpu4-before-fix.json`, `hitches-mobile-cpu4-after-fix.json` | Both runs with `--mobile --cpu 4`, without and with the fix below. |
| `scripts/toggle-each.js`, `scripts/run-start.js`, `scripts/trails-build.js` | Per-switch check; bisecting the hitch at a run's start; the MTB trails build. |

Command for the drives:

```bash
node scripts/shot.mjs out/ --scenes artifacts/feature-switches/drive-scenes.json --mobile --cpu 4 \
  --hitches --eval @artifacts/round-4/scripts/drive-runs.js
```

## What is drawn and what costs a frame (desktop, night, light rain, `toggle-each`)

Calls and triangles with each switch off (baseline 591 calls, 2850 k triangles):
`shadows` 327 / 2375 k, `trees` 382 / 2505 k, `shadowFar` 429 / 2579 k, `shadowNear` 483 / 2645 k,
`buildings` 513 / 2721 k, `grass` 568 / **1180 k** (grass is 58 % of all triangles), `traffic`
567 / 2848 k, `chunks` 550 / 2827 k. Everything else changes fewer than 15 calls at this spot.

## Hitches found

The phone profile (`--mobile --cpu 4`) runs at a steady 16.7 ms median frame (p99 18 ms). The
long frames all come from building things on the main thread in one go:

1. **MTB trails scenery built in one go: 888 ms at 4x CPU (a 1.02 s frame), 215 ms on desktop.**
   `MtbTrailsScenery.setTileLod()` calls `ensureBuilt()` (ribbons, forest, trailhead, posts for
   all trails) synchronously the first time any trail chunk's terrain tile exists, at any level
   of detail. Far tiles reach 5 tiles out, so a player riding up to Przełęcz Przegibek gets this
   about 4 km before the pass, in play. In the drives it showed up in the `przegibek` run
   (`shader-compile` / `scenery-build`, 956 ms before the fix, 1103 ms after: same build, run to
   run noise). `scripts/trails-build.js` measures it alone. Not fixed: the options (build in
   slices over several frames, build it behind the loading screen, or build only on `high`
   tiles) change when and how the trails appear, which is the owner's decision. It is now named
   in hitch records as `scenery mtb trails`.
2. **High-detail terrain tiles: 26 to 80 ms each at 4x CPU** (`tile-build`). The streamer's 5 ms
   budget is checked only between tiles, and one high tile (161 x 161 vertices) costs 6 to 18 ms
   on desktop. Tiles along the Soła were the worst, because `riverCarveDepth()` (`mapData.ts`)
   tested every segment of every river whose bounding box held the point: 14.6 % of the CPU
   profile, the largest single function. **Fixed** (below).
3. **Chunk content mounted in one fetch callback: 10 to 92 ms at 4x CPU** (`chunk-build`),
   7 to 20 ms on desktop. When the car crosses a chunk line at 160 to 190 km/h, three chunks and a
   tile land within one or two frames: 92 ms and 111 ms frames on `zywiec`. Not fixed: needs
   `buildChunkScene` split into steps across frames (roads, houses, trees, signs).
4. **Not a game hitch: the autopilot's setup.** A 60 to 80 ms (desktop) / 200 to 250 ms (4x CPU)
   frame at every run start stayed with all 25 switches off and with the UI hidden. It was
   `__vv.autopilot({ run })` sampling the 3.5 km route every 2 m with `findNearestRoadPoint`.
   This also showed that long tasks reached the recorder one frame late. Both are fixed in the
   tools: records take pending long tasks (`takeRecords()`), and the autopilot reports its setup,
   so it is classed `debug-tool`.

Desktop (`zywiec`, before the fix): 2 hitches in 130 s, p99 17.6 ms. One was the autopilot setup
(78 ms) and one was three chunks plus a tile after the jump (61 ms).

## The fix: segment index for `riverCarveDepth()`

Each river now keeps its segments in 48 m cells, grown by its carve half-width, so a terrain
query only measures the few segments near it. Every segment that can be within `carveHalf` of a
point is in that point's cell, so the result is the same:

- `computeTerrainHeight` hashed over 345,794 points (dense around every river, plus a 23 m grid
  over all terrain tiles): identical hash `56d6fc00` with the old and the new code, in 72 ms
  instead of 140 ms.
- High tile build (`__vv.tileCost`), 4x CPU: tiles on the Soła 1_3 / 2_2 / 2_3 went from
  72 / 74 / 76 ms to 32 / 35 / 36 ms; 1_2 from 48 to 27 ms. Desktop 17 to 18 ms became 7.5 to 8.6 ms.
  Tiles away from rivers are unchanged (6 to 7 ms desktop).
- Drives at 4x CPU: `zywiec` `tile-build` hitches 5 (547 ms in total, worst 185 ms) became
  3 (210 ms, worst 82 ms); worst streaming section 75.5 ms became 37 ms. `przegibek` frames over
  50 ms went from 9 to 5 (`tile-build` 7 became 3, 445 ms became 217 ms). Medal times are unchanged
  (123.5 / 123.7 s, 375.3 / 375.3 s).
