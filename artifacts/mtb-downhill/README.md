# MTB trails that go downhill

The four MTB trails from Przełęcz Przegibek (listonosz, szus, agrafki, maslo) used to run east
along the stream, parallel to the contours: a quarter of each was near flat. They are laid again by
`scripts/build-mtb-trails.mjs` around a descent objective: every move of the search goes down, a
near-flat move costs six times more, and the script refuses a result (keeping the previous file)
when a trail climbs, has a near-flat stretch over 60 m, or misses its own grade limits.

## Metrics (bench surface, every 2 m, grades over 10 m)

`node scripts/trail-report.mjs`, `__vv.trailStats()` (src/world/trailStats.ts). Flat = |grade| < 4 %.

| trail | length m | drop m | avg % | >6 % | >12 % | >20 % | flat % | longest flat m | steepest % | ground climb m | max fill m |
|---|---|---|---|---|---|---|---|---|---|---|---|
| listonosz before | 1491 | 173.5 | 11.6 | 66 | 38 | 20 | 25.9 | 54 | -40 | 3.4 | 1.65 |
| listonosz after | 1098 | 157.2 | 14.3 | 84 | 64 | 22 | 12.9 | 34 | -39 | 0.5 | 0.91 |
| szus before | 1259 | 180.0 | 14.3 | 78 | 55 | 28 | 15.9 | 36 | -58 | 4.6 | 4.23 |
| szus after | 780 | 145.4 | 18.6 | 92 | 76 | 42 | 2.6 | 10 | -43 | 0 | 0.52 |
| agrafki before | 1731 | 183.7 | 10.6 | 61 | 37 | 17 | 28.2 | 82 | -40 | 9.7 | 2.40 |
| agrafki after | 767 | 140.1 | 18.3 | 96 | 77 | 31 | 0.5 | 4 | -44 | 0 | 0.75 |
| maslo before | 1778 | 193.2 | 10.9 | 64 | 41 | 14 | 22.0 | 58 | -34 | 4.2 | 2.72 |
| maslo after | 1366 | 182.2 | 13.3 | 92 | 61 | 9 | 2.8 | 14 | -31 | 0 | 0.65 |

The trails are shorter because they no longer lose height slowly along the valley: from the pad
(≈ 316 m above the lake) only the valley head below the pass can be reached without climbing, and
it ends at the valley road ≈ 130–190 m lower. listonosz keeps the most flat (its first ~150 m run
north along the pass ridge at ≈ 7 %, and the road crossing counts as flat).

Medal reference times (autopilot, `artifacts/round-4/scripts/drive-runs.js`, desktop, no snags):
szus 55.4 s (was 117.5), agrafki 61.4 s (177.1), listonosz 92.1 s (160), maslo 112.4 s (185.3).
zywiec, przegibek, pomost and zapora are unchanged in `runRoutes.json`.

## The four lines

- **szus** (black, downhill): off the pad down the spur east of it and the valley head, direct,
  42 % of it steeper than 20 %, tables and drops, to the valley road at s 9900 from the south.
  Its average (18.6 %) is a little over the 10–18 % band of the brief: kept, it is the downhill line.
- **agrafki** (black, technical): the first leg is held to a 64 m strip down the steep face just
  east of the pad (≈ 45 %), so the line zig-zags with a hairpin and S-bends (8 berms), then tight
  bends and drops down the valley head to the road at s 9965 from the west. The face is only
  ≈ 50 m high, so there is one real hairpin, not a long ladder of them.
- **listonosz** (red, all-mountain): north along the pass ridge, high on the north side of the
  valley under the road's upper loop, across the road's lower hairpin leg at s 10060 and down to
  the valley road at s 9780 from the north. It no longer reaches s 9660: the hamlet's houses
  block every descending line further east, so it ends west of them (the simplest option that
  keeps a distinct long descent with a crossing).
- **maslo** (blue, flow): laid first (least room), down the pass massif's flank and the gully at
  x ≈ -2800, then the stream's south bank to the valley road at s 9440; 5 berms, 7 tables,
  rollers.

Plan maps (hillshade, 10 m contours, roads, houses; red listonosz, black szus, purple agrafki,
blue maslo; orange berms, yellow tables, cyan rollers / drops): `plan-before.png`,
`plan-after.png` (`scripts/plan-map.mjs`).

## Planner changes

- Descent cost; hairpin moves (`hairpin`) and strips (`corridor`) for switchbacks.
- Smoothing never moves a point onto ground higher than its neighbours (it used to lift
  listonosz 1.75 m onto a bump the search went round).
- Crossings are approached square to the road from 22 m out, a run-out keeps straight on: the
  autopilot used to hit the bollards on listonosz at 54 km/h after a 45° kink 12 m before them.
- Debug: `ORDER=`, `DUMP=`, `REACH=` (see the script's header).

## Bug fixed on the way (map-wide)

`ForestStreamer.ts`: woods from the land cover are a jittered 7.5 m lattice per 400 m unit, and a
point jittered over the unit's edge was tested against the unit's clearance raster, which did not
cover it, so it was never cleared off roads or trails. Trees stood on the trails at x = -3200 and
-2800 (maslo's autopilot hit one) and could stand on any road at a unit edge. A point now belongs
to the unit it falls in.

## Checks

- `npm run build` clean; no page errors in any capture.
- `__vv.trailCheck` (all four, `checks-after.json`): offSurface 0, ribbon missing 0, ribbon vs
  ground -0.02..+0.22 m (the top is a table), nearest solid 1.19–1.24 m (the start fence's rail end
  and listonosz's crossing rails), bollard gap 0.8–1.1 m from the line.
- `__vv.frozen().drift` empty.
- `node scripts/road-check.mjs`: identical to main (21a7bb6) apart from its run time.
- No forest tree collider within 3 m of any trail line.
- Mobile, `--cpu 4 --hitches`, autopilot down szus: p50 18 ms, p99 150 ms, 402 hitches in 99 s,
  330 of them `gpu-or-idle`, 40 `scenery-build`. The same on the deployed game (old szus, 115 s):
  p50 50 ms, p99 142 ms, 355 hitches, 338 `gpu-or-idle`, 7 `scenery-build`. More scenery-build
  hitches because the new descent passes the same forest and trail jobs twice as fast.

## World consistency (rule 7)

Nothing in how the trails are built, ridden or shared changed (mtbTrails.ts, MtbTrailsBuilder.ts,
the movers): only the lines and their features. The cases therefore behave as before, on the new
lines:
- road bike, walker: can use the trails (the bench is a height query everyone reads); cars are kept
  off by the bollards at every road meeting and the start fence;
- parked bikes and car, NPC traffic: unaffected (traffic stays on the road; the crossings leave the
  carriageway as road);
- rain: wet dirt grip (`setWetness`); night and fog: no lighting on the trails, as before;
- villagers: their behaviour near the trails is unchanged (not checked again here);
- the playable strip (`TRAIL_PLAY_HALF`) and the forest clearing follow the new lines.
Not re-tested per case for this change: night, rain and the road bike on the new lines.

## Files

- `before/`, `after/`: `scenes-before.json` / `scenes-after.json` (same aerial frames; rider's eye
  at 25 % and 60 % of each trail, so those move with the line), `after/mobile-*`: `scenes-mobile.json`
  with `--mobile`. Time 11, clear. All pngquant'ed.
- `stats-before.json`, `stats-after.json`, `checks-after.json`.
- `scripts/`: probes used to read the terrain (`probe.mjs` runs them), `reach.png`, `zoom.png`,
  `map2.png` from the first session.
