# HANDOFF: MTB trails that go downhill (WIP, stopped mid-task)

## Task as given

User (translated from Polish): "The MTB trails are designed wrongly. Many of them traverse the slope instead of letting you ride downhill. Build completely new shapes for the existing four trails so there is actually more riding downhill."

The full brief:

1. Measure the current four trails (listonosz, szus, agrafki, maslo) first: length, drop, share > 6 % / > 12 % down, near-flat share (|grade| < 4 %), climbing, longest traverse, average grade. Take before captures (aerial plus rider's eye) with scenes.json and pinned time/weather.
2. Design four new, distinct fall-line lines:
   - DH: steep and direct, with 20–35 % sections.
   - Flow: berms.
   - Technical: tight switchbacks through the forest.
   - Long all-mountain descent.

   Average grade 10–18 %. No climbing. Any traverse is a link of at most about 60 m. Start at the pass and end at the road. If the playable area forbids good lines, extend it minimally.
3. Keep these working:
   - run-ins and run-outs onto the graded road, with no embankments;
   - tread that hugs the ground;
   - berms;
   - trees cleared;
   - edge colliders that do not snag on the inside of turns;
   - bollards, signposts, and start gates with the brake hold.
4. Rewrite `scripts/build-mtb-trails.mjs` around a descent objective with switchbacks. Add a report (a node script and `__vv.trailStats()`). The planner fails when a trail climbs or exceeds the traverse cap.
5. Run `node scripts/build-run-routes.mjs`. Drive all four with the MTB autopilot (`artifacts/round-4/scripts/drive-runs.js`) and put the times into `MEASURED`. Check that the other four Odcinki are unchanged.
6. After:
   - metrics before/after;
   - captures, desktop and `--mobile`;
   - a mobile `--cpu 4 --hitches` descent;
   - clean `npm run build`;
   - no page errors;
   - `__vv.frozen().drift` empty;
   - `node scripts/road-check.mjs` unchanged;
   - pngquant;
   - README.

Do not push, open a PR or merge. Commit on the branch with a squash-ready message ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## State of this branch

Done:

- `src/world/trailStats.ts`: the metrics, measured on the bench the game builds (mtbTrails.ts) every 2 m with grades over 10 m, plus ground climbs and maximum fill. It is not yet wired as `__vv.trailStats()`. To wire it: add `trailStats: () => allTrailStats(getTerrainHeight)` in `src/debug/DebugApi.ts` next to `trails:`, and import `allTrailStats` from `../world/trailStats` and `getTerrainHeight` from mapData.
- `scripts/trail-report.mjs [--json out]`: prints the metrics in node.
- `artifacts/mtb-downhill/stats-before.json` and `before/*.png`: the before captures, from `scenes-before.json`, written by `make-scenes.mjs`. The aerials are fixed frames; the rider's-eye shots are at 25 % and 60 % of each trail.
- `scripts/build-mtb-trails.mjs`: rewritten, but **it does not run yet**. It fails on listonosz's second leg (see "Next steps"). Because it throws before writing, `src/world/mtbTrails.json` is still the OLD trails. It contains:
  - a new descent cost in `plan()`: moves never climb more than CLIMB_TOL; a near-flat move pays `flatCost`; side slope pays `sideCost`; steep faces get `steepBonus`;
  - new TRAILS specs;
  - no more swirl;
  - validation through trailStats after writing, which restores the previous file and exits 1 when a trail fails MAX_FLAT 60 m, the rise limit, the average band or the over-6 % share.
- `scripts/` (here) holds the probes, run as `node artifacts/mtb-downhill/scripts/probe.mjs @artifacts/mtb-downhill/scripts/zoom.mjs out.ppm x0,x1,z0,z1,cell [trails.json]`. Also here:
  - `reach.png`: the ground reachable from the pass without climbing;
  - `zoom.png`: slope classes, 5 m contours, road and old trails over the valley head;
  - `map2.png`: the wider relief.

## Before metrics (old trails)

| trail | length | drop | avg % | >6 % | >12 % | >20 % | flat % | longest flat | steepest | ground climb (sum) | max fill |
|---|---|---|---|---|---|---|---|---|---|---|---|
| listonosz | 1491 | 173.5 | 11.6 | 66 | 38 | 20 | 25.9 | 54 m | -40 % | 3.4 m | 1.65 |
| szus | 1259 | 180 | 14.3 | 78 | 55 | 28 | 15.9 | 36 m | -58 % | 4.6 m | 4.23 |
| agrafki | 1731 | 184 | 10.6 | 61 | 37 | 17 | 28.2 | 82 m | -40 % | 9.7 m | 2.4 |
| maslo | 1778 | 193 | 10.9 | 64 | 41 | 14 | 22.0 | 58 m | -34 % | 4.2 m | 2.72 |

All four ran east along the stream, parallel to the contours, to road ends far east (s 9195–9420). The drop was spread over 1.3–1.8 km. Medal reference times: listonosz 160 s, szus 117.5 s, agrafki 177.1 s, maslo 185.3 s.

## Terrain findings (they drive the design)

- **The pass is a saddle.** The ridges north (~340 m) and south (up to 508 m) stand higher than the pad (≈316 m).
- **Only the valley head below the pass is reachable without climbing** (`reach.png`). It is bounded by:
  - the road's upper loop to the north;
  - the pass massif to the west and south;
  - the gully at x ≈ -2750 to the east (for z > -8250).

  The spur at (-2550, -8000), 308 m, is **not** reachable. Usable vertical is ~150–190 m, from the pad down to the valley road (h 170 at s 9960, 130 at s 9440, 121 at s 9230). A longer descent is impossible without climbing, so the trails have their own playable strip (`TRAIL_PLAY_HALF` 32 m, mapData `clampToPlayableArea`). No area extension is needed: it follows the trail lines automatically, and ForestStreamer clears trees around them.
- **Valley head features:**
  - The stream thalweg runs from about (-3000, -8300) 252 east to (-2700, -8300) 185, then (-2600, -8400) 169, then along the road to (-2150, -8250) 126. That is ≈18 % in the head and ≈10 % below x = -2700.
  - The north face, between the road's east leg (z ≈ -8410, h 290–305) and the stream, is ≈40 %: the switchback site.
  - The pass massif's east flank falls ~25 % east of the pad.
  - The gully at x -2800 → -2750 (z -8050 → -8250) drains NE into the stream.
- **Road sides** (uphill side = where a run-in may come from). `side` in a leg: +1 is the road's left normal (-dz, dx).
  - s 9300–9440: south is uphill, side -1.
  - s 9480–9840: the stream is south of the road, so north is uphill, side +1.
  - s 9880–9920: south is slightly uphill, side -1.
  - s 9960–10080: the road runs N–S and west is uphill, side -1. A crossing from the west runs out east.
- **Hamlet buildings** sit on the slope at x -2460..-2265, z -8520..-8370. They block a lot of the north-bank slope between the s 10060 crossing and the valley road.

## Design intended (specs in the planner)

| trail | character | level | line | end | target | steepest straight |
|---|---|---|---|---|---|---|
| szus | DH | black | off the pad straight down the fall line into the thalweg | road s 9900, side -1 | -25 % | -36 % |
| agrafki | technical | black | tight switchbacks (maxTurn 2, low turn cost, smooth 8, steepBonus) down the north face | road s 9965 from the west, side -1 | -17 % | — |
| listonosz | all-mountain | red | high on the north side, crossing road s 10060 west→east, down the hamlet slope | valley road s 9660 from the north, side +1 | -13 % | — |
| maslo | flow, berms | blue | pass massif flank, gully, stream south bank | road s 9360, side -1 | -11 % | — |

The laying order is listonosz, agrafki, szus, maslo. Each trail keeps 7 m off the ones laid before it.

## Exact next steps

1. **Fix listonosz's second leg.** Run `node scripts/build-mtb-trails.mjs --png .vv-debug/mtb/plan.ppm`. It fails with "no descent from (-2547, -8482) to (-2309, -8389)": the buildings block the hamlet slope, and descent-only moves cannot get there. Options:
   - end at s 9760–9800 (-2407..-2446, -8415), north side; the terrain table in this session showed (-2445, -8440) ≈ 159 against the road at 155–157;
   - aim for a west-side gap between the buildings;
   - drop the crossing and end at s 10000 instead.
2. Get all four laid. Then iterate the specs (target/steep/flatCost/hScale, keepOff) until the validation passes and the lines look right. Check them on the PPM and the aerial captures. Raise `hScale` if the search is slow.
3. Check the features block. It has the KIND map (szus now table + drop), berms from curvature and the road spans. Also check the switchback bends on agrafki: berm `h` and the bench through hairpins, since mtbTrails.ts forces the bench to be non-increasing.
4. Wire `__vv.trailStats()`. Run `npm run build`.
5. Run `node scripts/build-run-routes.mjs`. Drive the four with the autopilot:

   ```
   npm run shot -- --state --eval @artifacts/round-4/scripts/drive-runs.js
   ```

   Set `window.RUN_IDS` through a scene eval to choose the runs. Watch for snags on the inside of switchbacks: trees are kept ≥ 3.05 m from the line (MtbTrailsBuilder buildForest), so widen that if the pilot clips them. Put the times and revisions into `MEASURED`, re-run build-run-routes, and confirm zywiec, przegibek, pomost and zapora are unchanged.
6. After captures:
   - `node artifacts/mtb-downhill/make-scenes.mjs > artifacts/mtb-downhill/scenes-after.json`, then shoot into `after/`;
   - the same scenes with `--mobile`;
   - a mobile `--cpu 4 --hitches` descent;
   - `__vv.trailCheck(id)` for all four (offSurface, ribbon float/sink, minClear);
   - `__vv.frozen()`;
   - `node scripts/road-check.mjs`, compared with main;
   - pngquant;
   - `artifacts/mtb-downhill/README.md` with the before/after table and the rule-7 cases: road bike / car / walker on the trails (bollards keep cars out), night, rain grip (wet dirt in `setWetness`), villagers.
7. Squash-ready commit.
