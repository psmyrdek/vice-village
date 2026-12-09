# Collision and tree support audit — partial delivery

Base: `1319959` on `fix/car-interaction-label`. This is a draft stacked against that branch, not a claim that the original world-wide task is fully accepted.

## Evidence

- `audit.json`: deterministic current audit of 6,234 procedural house instances, core + all 67 content chunk files; 460,571 asphalt triangles from the actual core and streamed road builders. 6,361 building colliders including existing landmark slices. Zero certain errors / review findings within the stated scope.
- `before-summary.json` and `before.json.gz`: pre-change builder results from git commit `1319959`, including source IDs, coordinates, roads and measured errors. Full report is gzip-compressed to keep the diff reviewable. Counts represent findings, with multiple categories/roads/corners possible for a single house.
- `regressions.json`: real CarPhysics, both BikePhysics modes and WalkerPhysics; deterministic 1/120 s updates, forward/reverse, three headings. 24 free-corner + solid-wall runs and 16 detections of injected enclosing AABBs. No point teleporting substitutes for motion.
- `trees.json`: all 15 species variants; 61 woody supports with endpoints tested inside actual stem/crown triangle surfaces via ray parity, also after rotation/lean/nonuniform scaling. Original poplar air gap: 1.6769 m. The outer generator's actual trunk/cone instances already share solid volume; it remains unchanged.
- `cost.json`: Node CPU microbenchmark, not a browser performance/FPS claim. 200,000 identical probes, five measured trials after warm-up. Geometry changes add no tree draw calls: 15 variant draws remain 15. Template vertices grow from 9,420 to 13,080. Building collider count is unchanged; 141 retained houses move by up to 7.368 m to clear final footprints from neighbouring roads. The generated road index is 130,760 bytes / 41,384 gzip bytes.

## How to reproduce

```
node scripts/check-world-collisions.mjs --baseline
npm run test:collisions
node scripts/benchmark-collisions.mjs
npm run test:plaza
npm run test:perf
npm run test:radio
npm run test:sky
npm run test:lights
npm run build
```

All commands above passed locally. The build retains Vite's large-chunk warning. CI results are separate from these local checks. The workflow now validates PRs but skips Pages configuration, upload and deployment for them.

When chunk road data changes, run `node scripts/generate-collision-roads.mjs`; CI rejects a stale index. IDs use source road IDs + endpoint coordinates and house input coordinates because these building extracts contain no OSM building ID. Array indices are not durable IDs.

## Geometry and tolerances

House oracle reads wall meshes through `matrixWorld * instanceMatrix`, excluding roofs, signs and canopies. Their rectangular BoxGeometry bounds are their actual solid walls; the 6 cm foundation lip is included by the collider. Ten centimetres permits that lip and Float32 world-space quantisation; it does not permit metre-scale invisible wedges. Coverage checks inspect every rectangle corner, and excess checks inspect every collider corner. Rendered asphalt uses exact triangle clipping in XZ and height intervals, with minimum overlap width > 0.1 m. Raw road corridor checks use exact segment/rectangle distances and actual widths, with 0.1 m penetration tolerance. Straight-road mover envelopes read the radii/span from real physics instances; junction steering/dead-end overrun is covered only by representative motion fixtures, not a whole-map autopilot.

Placement retains the original input rejection policy, then clears the final normalized foundation against core and neighbouring roads with a 1.2 m verge. It does not remove additional houses. Core OSM yaw is corrected to agree with the shared extractor convention. The clearance bound is conservative at segment ends; relocation is capped at twelve passes and audited afterwards.

## Developer diagnostics

Start the dev server and open `?collisions=1`. This adds one bounded line draw (up to 128 nearby colliders), refreshed at 5 Hz, showing oriented ground footprints. Touching sources are available as `window.__game.collisionDebug.hits`; there are no persistent gameplay labels or logs. Cleanup: `window.__game.collisionDebug.dispose(); window.__game.collisionDebug = null`. Boat mode hides this land-mover overlay.

## Remaining acceptance and limitations

No screenshot was attached to the request as received. Browser runtime discovery returned no available browser. Consequently there are **no before/after screenshots and no visual/runtime-browser acceptance**. Do not treat triangle checks as proof of appearance, culling correctness or frame-rate improvement.

The automatic world audit certifies procedural house walls/foundations against asphalt, not every prop, tree collider, imported landmark, bridge barrier, train, parked vehicle or water obstacle. Existing OSP/T-REX slice regression remains separate. It does not certify every possible building/building or road-junction driving manoeuvre. Full visual review of the relocated houses and species silhouette is still required. Existing tree trunk collider sizing was retained; exact alignment for every species scale/lean is still outside this partial PR. The outer tree generator already had connected geometry but still has its existing collision behaviour.

Height intervals distinguish stacked roads/solids during audit and house contact, but placement clearance remains conservative in XZ, including near bridges. Day/night/weather do not alter solid footprints. Cars, both bikes and the walker use the shared exact rectangle contact; NPCs probe scenery along their own route at 5 Hz. Parked-vehicle and existing dynamic colliders are preserved. Water/boat collision handling is unchanged. Contact at an actual wall/body edge remains valid, and corrected inside-box normals also expel a bike placed inside a solid.

Streaming checks exercise real content fetch/mount/unload methods while omitting unrelated terrain tile construction. They cover reload IDs, duplicates, road-registration cleanup, cancellation, stale response after departure/return and disposal. Failed construction does not register roads; graphics resource cleanup for a deliberately throwing partial builder is not yet a tested failure case.
