# Streets and roadside furniture, map-wide (WP-A)

Audit gaps 2, 3 and 4 ("outside Zarzecze everything looks low quality"): pavements, street lamps and road furniture existed only on a few core streets, picked by street name. They now come from one rule set for the core, every streamed chunk and the Przegibek corridor (`src/world/StreetFurniture.ts`). Includes the merge of WP-B (settlements, `adfdf60`) and WP-D (rail line 139, `df65f23`).

## Files

| Path | What |
|---|---|
| `scenes.json`, `scenes-night.json` | The audit's scenes (15 places, street level and aerial; 5 places at night), unchanged. |
| `before/`, `before-night/` | `main` at `0cb55bb`, before WP-A (also before WP-B and WP-D). Each PNG has a state JSON with the audit's metrics eval. |
| `after/`, `after-night/` | The same scenes on this branch, after the merge with WP-B and WP-D. |
| `before/mobile-zywiec.png`, `after/mobile-zywiec.png` | Mobile tier (390x844), ul. Sienkiewicza, Żywiec. `after-night/mobile-zywiec-night.png` shows the same spot at 21:30. |
| `close/c-*.png` (`close/scenes-close.json`) | Close-ups: zebra with D-6 and the shelter (Żywiec), the ŻYWIEC town sign, a guardrail on a Przegibek bend, the core's sign. |
| `close/rail-*.png` (`close/scenes-rail.json`) | The rail line: the pavement stops at the ballast at the ul. Beskidzka level crossing, and no lamps stand beside the DW 945/946 bridge over the track. |
| `measurements/chunk-tour.json` | What every owner built, counted in the game (`scripts/chunk-tour.js`), plus the post-in-house check. |
| `measurements/hitches-*.txt`, `drive-slices-mobile-cpu4.txt` | Hitches on mobile at 4x CPU (drives, teleports) and the streaming scheduler's worst slice during play. |
| `measurements/draw-calls-furniture-on-off.txt` | Draw calls and triangles with the `furniture` switch on and off (48 frames: min, average, max). |
| `scripts/chunk-tour.js`, `scripts/drive-slices.js` | The scripts behind those numbers. |

## Numbers (built in the game, chunk tour over all 71 chunks)

| | Core before | Core after | Outside before | Outside after |
|---|---|---|---|---|
| Pavement (both sides summed) | ~2.9 km | 7.0 km | 0 | 58.0 km |
| Lamp poles | 29 | 407 | 0 | 2,524 |
| OSM zebra crossings (plus the core's 4 hand-placed) | 0 | 3 | 0 | 131 |
| Bus stops | 1 | 8 | 0 | 77 |
| Town signs (E-17a / E-18a) | 4 | 8 | 0 | 87 |
| U-1a delineators | core only | 27 | 0 | 843 |
| Guardrail | 0 | 15 m | 0 | 4.7 km |
| Speed bumps (OSM traffic_calming on game roads) | — | 0 | 0 | 3 |

- Road length: 20.6 km in the core and 141.6 km outside (WP-B added the corridor side streets). The plan in `streetPlan.json` asks for 7.6 km and 63.1 km of pavement. The built figure is lower because pavements stop at junction fillets, bridges, level crossings and plazas.
- WP-B's 97 corridor side streets (13.8 km) all have a plan. 25 of them get pavements (2.8 km): Strażacka, Zdrojowa, 11 Listopada and others in Międzybrodzie, where houses stand close on both sides. 61 get lamps. The rest are rural lanes, which get neither.
- Town signs: Bierna, Czernichów, Międzybrodzie Bialskie, Pietrzykowice, Tresna, Zarzecze, Łodygowice, Żywiec.

## Performance

- **Draw calls** with the `furniture` switch on and off (traffic, villagers, sky traffic and lake life off; the average over 48 frames):
  - Żywiec: mobile 401 → 443 (+10%), triangles 0.74 M → 0.87 M; desktop 544 → 593 (+9%).
  - Core (ul. Staszica): mobile 510 → 528 (+4%); desktop 821 → 843 (+3%).
  - Międzybrodzie: mobile 358 → 373 (+4%); desktop 431 → 450 (+4%).
- **Hitches, mobile at 4x CPU:**
  - Drives: Żywiec has 2, the same as before: the autopilot setup (`debug-tool`) and the forced build of chunk 1_3 during the scene's own `apply` jump. Przegibek has 2 (before: 2), both in the `apply` jump. None happen during play.
  - Teleport sequence: 1 hitch, 51.4 ms, `js:other` at the MTB trails during a terrain tile placeholder (before: 0). It isn't furniture: no chunk job ran in that frame.
  - Play-time streaming on the Żywiec drive: chunk jobs have a worst slice of 15.3 ms and a worst whole job of 159 ms, spread over frames. Nothing was forced. No slice reached a hitch.
- `__vv.frozen().drift` is empty after a night scene in Żywiec and a walk at Przegibek. No page errors in any capture.

## Decisions and world consistency

- **Pavements:**
  - They come from OSM `sidewalk=*` tags and mapped `footway=sidewalk` ways. Where neither exists, the rule is: main roads get a pavement on the built-up side, and a town street with houses close on both sides gets them on both.
  - A pavement never runs through a building. The script cuts it where the 2.2 m kerb-plus-walk strip would enter a footprint, using the real rotated footprint, not the collider box. Before the cut, 2% of the pavement ran into WP-B's real-size buildings. After it, 0%.
  - It stops 1.2 m short of the ballast at level crossings, where people cross on the road's panel (`RoadBuilder.buildPavementSteps`, which uses `RAIL_CROSSINGS`). It also stops at bridge decks.
  - It is a raised strip for every mover (+0.17 m on chunks). It is registered per owner and dropped when the chunk unloads.
- **Lamps:**
  - Spacing is 38 m on main roads and 45 m on residential streets, on built-up stretches, plus the OSM `street_lamp` nodes.
  - There are none beside a bridge deck: a pole on the ground below would light nothing.
  - The tour found 0 posts within 4 m of the line 139 centreline.
  - At night a fixed pool of PointLights (10 on desktop, 4 on mobile) follows the nearest lamps anywhere on the map.
- **No furniture in houses:**
  - Each sidecar now lists the houses that other owners (the core, neighbouring chunks) build near its roads (`houses` in `f_*.json`, 1,040 entries). Posts avoid them too.
  - Before this, chunk-edge lamps could stand in a neighbour's wall: the tour found 3 real cases. Now it finds 0.
- **Guardrails:**
  - They stand on the outer side of sharp bends and beside steep drops on rural roads. They are solid for the car, the bikes and the walker (`BRIDGE_BARRIERS`).
  - They break at every junction and side road, and wherever a house stands within 12 m behind the rail, because its gate and drive open onto the road there.
- **Merge:** no textual conflicts. WP-D's track clearance in chunk step 4 (trees) and WP-A's step 3b sit side by side. `basinRoadIndex.json` comes from main unchanged: WP-A doesn't touch roads, so it didn't need regenerating. `fetch-basin-furniture.mjs` was re-run on WP-B's chunk files from the cached Overpass answer. `node scripts/build-run-routes.mjs` leaves `runRoutes.json` unchanged. The Żywiec autopilot still takes silver (123.4 s).
- **Not handled:**
  - The track's crossing panel isn't widened to carry the pavement across, which would be WP-D's file.
  - OSM crossings on streets the game lacks (238) aren't built.
  - Międzybrodzie Kobiernickie has no locality in the data, so it gets no town sign.
  - Rain and fog weren't checked visually: no furniture depends on them.

## Exports for WP-C (`StreetFurniture.ts`)

- `getLampSpotsNear(x, z, r, out?)`, `getLampSpots()`, `getLampRevision()`: the lamp heads that are live now.
- `getBusStops()`: `BusStop { x, z, ux, uz, heading, name, shelter, seats: BenchSeat[], owner }`. `ux, uz` is the direction the buses travel; at `heading`, a waiting person faces the road.
- `PEDESTRIAN_CROSSINGS` (`RoadBuilder`) includes the OSM crossings of loaded chunks, added and removed live. `BUS_STOP_SEATS` holds the core's shelter seats.
- On each `street-furniture-<owner>` group, `group.userData.furniture` holds that owner's stats.

## Re-running

- `node scripts/fetch-basin-furniture.mjs` (`--refresh` refetches Overpass). Re-run it after any change to `osmZarzecze.json` or `c_*.json`: the plan is keyed by road shape.
- Captures:
  - `npm run shot -- artifacts/streets-furniture/after/ --scenes artifacts/streets-furniture/scenes.json --state`
  - the same with `scenes-night.json` into `after-night/`
  - `close/scenes-close.json` and `close/scenes-rail.json` into `close/`
- Tour: `npm run shot -- out.png --pos -418,700 --vehicle foot --time 14 --weather clear --no-ui --eval @artifacts/streets-furniture/scripts/chunk-tour.js`
