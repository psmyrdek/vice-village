# World collision audit — houses, trees, streaming, NPC awareness

Base: `1319959` (stacked draft on `fix/car-interaction-label`). This branch audits and fixes ghost collisions: movers stopping on invisible volume (AABB corners of rotated houses, oversized/fixed tree boxes, orphan colliders) and movers passing through real solids (colliders smaller than meshes, houses standing on the carriageway).

## Evidence files

- `audit.json` — deterministic current audit of 6,234 procedural house instances (core + all 67 content chunk files) against 460,571 asphalt triangles from the actual road builders; 6,361 building colliders. 54,992 straight-road mover-envelope checks with radii/span read from real physics instances. 141 retained houses relocate (max 7.368 m); none into water. Result: **0 certain findings, 558 review** — all 558 are `house-house-overlap` pairs whose OSM footprints already shared ground **before** this change; the diffing rerun (`applyRelocations:false`) proves the relocation step created **zero** of them.
- `before-summary.json` / `before.json.gz` — the same oracle run against the base builder at `1319959`: **30,948 certain** (24,936 solid-outside-collider pass-through gaps, 5,921 collider-outside-solid ghost corners, 41 rendered-asphalt-overlap, 50 solid-on-carriageway, 15 mover-clearance) and 980 review (including 964 inherited house-house overlaps). Counts are findings; one house can raise several categories/corners.
- `tree-colliders.json` — trunk circle colliders certified against the actual stem triangles: 2,895 species-variant × parameter-extreme combos; worst ghost 0.0248 m (inside the prism inset of the hexagon it approximates), worst clip 0.006 m. Outer generator: 785 instanced chunk trunks certified (worst ghost 0.0043 m, clip 0). Crowns stay soft by design — branches give way.
- `sensitivity.json` — 10 defects injected into freshly built real core scenes; the auditor had to name the exact category each time: orphan collider, missing collider, instance yaw +0.44 rad, scale 0.5, translated 3 m, collider slid 4 m onto a real road (ghost), solid + collider driven onto a real carriageway (intrusion + mover-clearance), relocation into the lake, an exact-depth 3 m house-house pair, and a negative case (height-stacked pair must stay silent). Case 0 re-proves the unmodified core yields zero certain findings, so no detection is background noise. Tolerances were never relaxed.
- `regressions.json` — real CarPhysics/BikePhysics/WalkerPhysics at 1/120 s: 24 free-corner + solid-wall runs, 16 detections of injected enclosing AABBs; 4 trunk-mover cases on the fattest legal trunk (0.678 m oak): head-on stop at the measured surface, a diagonal pass where the circle collider equals the empty path bit-for-bit while the AABB mutant wedges, and inside-trunk escape. 7 NPC `sceneryBlockedAhead` fixtures (in-lane, beyond braking reach, beside the lane, 0.15 m thin wall, height-separated, wall around a curve seen by the arc probe, straight-ahead ghost the curve clears). Overlay unit checks: hit IDs, caller array untouched, 5 Hz gate, 12-gon at true radius, 128-obstacle cap, visibility clear, dispose.
- `trees.json` — 61 woody supports on 15 species variants tested inside actual stem/crown triangle surfaces after rotation/lean/nonuniform scaling (original poplar air gap: 1.6769 m).
- `chunk lifecycle` (printed by `check-chunk-collisions.mjs`) — real fetch/mount/unload: reload ID stability, stale response after departure/return, cancellation, dispose. A deliberately throwing builder (`bridges:[null]` after road meshes exist) disposed its 2,875 owned geometries, left the road registry and mount state untouched, and every unload kept the 3 shared kit geometries alive (verified with a `BufferGeometry.dispose` event spy). All 67 chunk files build **6,834 per-instance tree circle colliders**, deterministic across rebuilds.
- `cost.json` — Node CPU microbenchmark (v24, this machine), not a browser FPS claim: 200,000 identical probes × 5 trials; exact-OBB vs old-AABB medians 9.663/6.688 ms. No new tree draw calls: 15 variant draws remain 15.

## Browser verification (screenshots)

Captured with headless Chrome (1280×800, deviceScaleFactor 1, ANGLE/SwiftShader so WebGL is guaranteed live), dev server, identical pose and dismissed opening cinematic on both sides. The *before* images run the base builder at `1319959` with only the same dev spawn query temporarily patched in (never committed).

- `house-clearance-before.png` / `house-clearance-after.png` — car parked at `?at=-589.34,2303.59,-2.439&mode=car` in chunk -1_2, looking along the 7.37 m move line at the furthest relocated house (old footprint −579, 2315.8 → new −574.2, 2321.4). Base: the house body stands on the verge/roadside; this branch: it clears the carriageway with the 1.2 m verge.
- `house-clearance-overlay.png` — same pose, `&collisions=1`: collider outlines hug the visible solids (48 obstacles drawn, no AABB wedge around the rotated footprint).
- `poplar-support-before.png` / `poplar-support-after.png` — foot at `?at=-363.20,394.4,0&mode=foot` facing the roadside poplar at −363.2, 387.4: the former 1.68 m air gap between cross-arm and trunk is closed.
- `trunk-collider-overlay.png` — same pose with `&collisions=1`: the trunk draws as a 12-gon at its measured reach; 68 streamed colliders around the spot.

Capture QA (programmatic, since no human eye was in the loop): every shot reports `ready=true`, exact spawn coordinates/heading, the subject projecting into frame centre, and overlay shots showing pure overlay-green pixels (0 in plain shots). Headless Chrome's default Metal path renders no world content — captures above force SwiftShader; treat them as correctness evidence of geometry/pose, not of in-browser appearance under a real GPU.

## Reproduce

```
node scripts/check-world-collisions.mjs --baseline   # regenerates before.json.gz from 1319959
npm run test:collisions                              # audit + sensitivity + tree cert + regressions + streaming
node scripts/benchmark-collisions.mjs
npm run test:plaza && npm run test:perf && npm run test:radio && npm run test:sky && npm run test:lights
npm run build
```

All passed locally (Node v24). CI validates PRs and skips Pages/deploy for them.

## Developer capture state

Dev server only: `?at=x,z[,heading]&mode=car|foot|roadbike|mtb|boat` spawns that mover directly at the pose (clamped to the playable area, rejected for malformed values or where the mover cannot physically be: land movers in water and vice versa) through the same `reset`/`setMode` paths as riding, so parked vehicles, colliders and NPC traffic stay consistent. `&collisions=1` adds the bounded obstacle overlay (≤128 nearby shapes, 5 Hz, no DOM or logs; `window.__game.collisionDebug.dispose()` cleans up). Normal startup is unchanged; hidden mode values fall back to defaults.

## Scope and limits

The oracle certifies procedural house walls/foundations and per-instance tree trunks against asphalt, roads, water and each other, with stable IDs, chunks, coordinates and measured metres. Not certified here: imported props, bridge barriers, trains, water obstacles (plaza/landmark regression stays separate). Junction steering and dead-end overrun are covered by representative motion fixtures, not whole-map autopilot. Review-category house-house overlaps are inherited OSM adjacency, listed with pair IDs and penetration depth; `assert` gates only `certain == 0`. Screenshots establish appearance at the captured poses, not frame rate. Day/night/weather do not alter solid footprints; parked vehicles remain solid for every mover including NPC traffic.
