# Round 4: Odcinki on fixed routes, with guidance

Each of the five segments is now a fixed route from A to B. `scripts/build-run-routes.mjs` computes it from the game's own data and writes `src/world/runRoutes.json`. Road routes are the shortest path over the core OSM roads plus every chunk road. The climb is a stretch of the Przegibek corridor route. The walk ends on the Halny pier deck, and the boat route comes from an A* search over the lake as `isPointInLake` sees it. Each route has ordered checkpoints that must be passed. The old "700 m further away" rule is gone: a run now ends if the mover is more than a set distance from the route (40 m car, 32 m bikes, 24 m on foot, 140 m boat) for 5 s, or three times that distance at once. Every start gate stands in the world and on both maps from the beginning. Medal times come from the debug autopilot driving each route with the real controls and physics.

| Segment | Mover | A → B | Length | Gold / silver / bronze | Autopilot, clean |
|---|---|---|---|---|---|
| `zywiec` | car | OSP Zarzecze (ul. Beskidzka) → Most na Sole w Żywcu | 4.19 km, two bridges | 1:53 / 2:11 / 2:41 | 1:46.9 |
| `przegibek` | road bike | ul. Bielska hairpins → Przełęcz Przegibek | 2.41 km, +162 m | 6:35 / 7:38 / 9:23 | 6:15.3 |
| `oczkow` | MTB | top of ul. Głogowa → Zatoka w Oczkowie | 1.89 km, about −100 m | 4:15 / 4:56 / 6:04 | 4:02.6 |
| `pomost` | on foot | dance hall → end of the Halny pier | 0.69 km | 2:09 / 2:30 / 3:04 | 2:02.3 |
| `zapora` | boat | off the Halny pier → Zapora w Tresnej | 3.74 km | 3:49 / 4:26 / 5:27 | 3:37.5 |

Medal times are the autopilot's clean time ×1.05 (gold), ×1.22 (silver) and ×1.5 (bronze). With the final code, a clean drive gets gold on all five segments: 1:46.3, 6:15.7, 4:03.3, 2:02.1 and 3:36.7 (`checks/drive-runs.json`).

Two weaker drives show that a first try can still earn a medal (`checks/drive-runs-first.json`). One was the first autopilot version, which slowed for every corner of the OSM polylines and ran into an NPC car: 2:16.7 on the car route, silver. The other was the MTB route before the downhill fix: 4:46.5, which is under the new bronze time.

In a storm, with the autopilot trusting 0.72× the cornering grip, it drove 1:54.1 on the car route and the same times as in the dry on both bike routes (`checks/drive-runs-storm.json`).

## Guidance

- **Lane:** chevrons flow forward along the surface ahead of the mover: road, bridge deck, kerb, the corridor road bed, the pier deck or water. It is 260 m long for the car and 520 m for the boat. Fog does not hide it, and it glows brighter at night. Off the route it turns red.
- **Checkpoint gate:** the next checkpoint is a gate of two glowing posts with a striped banner, and the one after it is shown fainter. The finish banner is chequered. A tall finish column in the mover's colour can be seen from far away.
- **Bend boards:** boards with arrows stand on the outside of the next bend: 3 for a normal bend, 4 for a sharp one and 5 for a hairpin.
- **HUD:** the panel shows a turn glyph (it bends by the turn's angle; a chequered flag for the finish) and the distance to the turn, which pulses inside 60 m. It also shows the distance left on the route, the clock and the next medal time.
- **Maps:** the minimap draws the route ahead in the mover's colour and the part already driven in grey, with the next checkpoint marked. It also shows the route out of a gate while you stand near it. The full map shows all five routes faintly, and the active one bold.
- **Draw cost:** 2 draw calls and 228 triangles while a run is on, nothing otherwise. Buffers are written in place, and the shaders are compiled in the prewarm.

## Checks (`checks/`, scripts in `scripts/`, all through `npm run shot -- --eval @…`)

- `verify-routes.json` (`scripts/verify-routes.js`):
  - Every route is continuous, with 4 m samples and no gaps.
  - Every route is on its mover's surface: car is road plus 116 bridge samples, bikes are on roads, the boat is on water above the dam, and the walk is road, then 28 m of sand around the clubhouse, then the pier deck.
  - No collider stands on any route.
  - Stepping a mover along each route passes every checkpoint in order and finishes.
  - Going around one checkpoint outside its radius, but inside the off-route limit, never finishes.
  - Jumping straight to the finish never finishes. In all of these the guidance is gone afterwards.
- `drive-runs*.json` (`scripts/drive-runs.js`): `__vv.autopilot` drives each route to the finish with real controls and physics (it steers at a point ahead, brakes for the bends it sees coming, and holds Shift). All five finish in the dry, in the storm and on the first, cruder autopilot. This includes the Przegibek corridor: its chunks stream in ahead of the bike all the way up to the pass.
- `verify-aborts.json` (`scripts/verify-aborts.js`): the eight ways a run ends early: getting out, changing mover, map jump, Backspace, car into the lake, leaving the route, time limit, and standing still for 30 s. After each one, the lane, gates, boards, finish column and map route are all gone. All 46 NPC cars are still moving.
- `persistence.json` (`scenes-persist.json`):
  - Best times and paints survive a reload.
  - If one route's revision changes, only that segment's best time is dropped, and paints opened earlier stay open.
  - A round-3 save (`vv.runs.v1`) is migrated: its times are dropped and its medal points are kept as opened paints.
- Render cost, same spot and frame phase (`after/cost-*.json`):
  - Desktop: 524 draw calls / 2.650 M triangles idle, 522 / 2.650 M running.
  - Mobile tier: 288 / 1.138 M idle, 286 / 1.138 M running.
  - The differences are NPC traffic. The guidance adds 2 draw calls and 228 triangles.
- Also: `__vv.frozen().drift` is empty, and `signAudit()` finds 331 posts, none in a carriageway or in water, with a minimum gap of 1.11 m. `npm run build` passes.

## Captures

`before/` was shot at the start of the round and `after/` at the end, with the same `scenes.json` and `scenes-mobile.json` (round 3's scenes). Starts are now lit from the beginning, so the OSP gate and its route preview show in `core-car-*`. Each `after/` run shot comes from `scenes-run.json` or `scenes-run-mobile.json`, set up with `scripts/run-to.js` (start the run, then step along the route). Each shot has its `state()` saved next to it.

| File | Shows |
|---|---|
| `after/start-gate-afar.png`, `-night` | The car start gate's column down ul. Beskidzka, before the place is found |
| `after/countdown-dusk.png`, `after/mobile-countdown.png`, `after/landscape/mobile-countdown.png` | Standing in the gate: countdown, ring filling, the route preview lane (car; boat on the water) |
| `after/car-turn-day.png` | Lane, bend boards on the outside, next gate; HUD: left turn in 40 m |
| `after/car-bridge-night.png` | Night: gate, boards and lane at the Żywiec junction |
| `after/car-fullmap.png`, `after/routes-map.png` | Full map: active route and progress; all five routes |
| `after/car-finish.png` | Finish on the Soła bridge: result in medal colour, finish flare |
| `after/bike-hairpin-fog.png`, `after/bike-hairpin-day.png` | Road bike on the Przegibek hairpins (fog, day), finish column at the pass |
| `after/mtb-turn-rain.png` | MTB in rain at Oczków |
| `after/foot-walkway.png`, `after/foot-pier-dusk.png` | On foot on ul. Plażowa, and on the pier at dusk (finish flag 70 m) |
| `after/boat-lake-fog.png`, `after/boat-dam-day.png` | Boat in morning fog on open water; approaching the dam |
| `after/mobile-car-turn.png`, `after/mobile-bike-night.png`, `after/landscape/*` | Phone, portrait and landscape |
