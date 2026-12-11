# WP-C: life map-wide (traffic, villagers, lake and sky life)

Audit gaps 1, 6 and 9 (`docs` audit of why the map outside the Zarzecze core looked empty): NPC traffic only on 9 core routes; villagers capped, banned at night and with nowhere to gather outside the core; lake and sky life anchored on Zarzecze. This package brings all four to the whole map, merged with WP-B (settlements and POIs), WP-D (line 139) and WP-A (street furniture).

## What changed

| File | What |
|---|---|
| `src/world/trafficNetwork.ts` (new) | One routing graph for the core, the basin and the corridor (1171 nodes, 1271 edges, 533 junctions after WP-B's corridor side streets): way-sharing nodes, core/basin stitching, one-way counter-clockwise roundabouts (closed rings and named `Rondo …` pieces), road class from tag or raw width, cars per km by class scaled by how built-up the street is, "live" edges only where the chunk's asphalt is loaded. |
| `src/world/TrafficSystem.ts` (rewritten) | A fixed pool (36 desktop, 20 mobile), cars in a ring around the mover (≤ 700 m, shrunk to fit the pool, so the density near the player is the same on both tiers), spawned and recycled out of view only (anywhere behind a jump's veil), own path per car with junction curves, give way at junctions and roundabouts, minor-road yield, closed level-crossing gates (every WP-D crossing), **zebra crossings** (gives way to anyone waiting at or on one; the player on foot once on the stripes), villagers, the parked car and bikes, honking at the player, lamps at night, slower on wet roads. No car is put down between closed barriers. |
| `src/world/Villagers.ts` | No core limits (`CORE_HALF`, the night ban and the 50 % cut are gone). Crowd size from the houses around, walkers where houses are, hikers at the pass. Lit = within 26 m of a street lamp (WP-A). Pavements per side from the registered raised strips (WP-A's kostka anywhere): walkers keep to the side with a pavement, the left verge facing traffic elsewhere; the core street-name list is gone. Gathering spots from `lifePlaces.ts`. Nobody is put down on the railway (3.5 m of line 139's centre line). `getCrossers()` for the zebra rule. |
| `src/world/lifePlaces.ts` (new) | The adapter: lamp and place sources. Registered: `street-furniture` lamps (`getLampSpotsNear`), `bus-stops` (`getBusStops()`: seats, facing), `pois` (WP-B `getPoisNear`: church, school/kindergarten, shop/supermarket/market/service/fuel, civic/fire station, restaurant/café/hotel, marina→pier; not at the Halny pier or the Dino forecourt, which have bespoke spots). Fallback: village squares at main-road and four-way junctions (with ≥ 4 houses), the Tresna square, and the two beaches (WP-B has no beach POIs). |
| `src/world/LakeLife.ts` | Boats at Zatoka w Oczkowie, off Zadziele, at Tresna and on Jezioro Międzybrodzkie (at its own level); loops fitted to open water. Swimming areas with pedalos at Zadziele and Oczków from `beachShore()`, the one shore search shared with the beach-goers. Places far from the camera are hidden. |
| `src/world/SkyTrafficSystem.ts` | Flights centred on the mover and kept above the highest ground under them; the glider off Góra Żar; gulls over the nearest open water; hawks re-centred round the mover. |
| `src/world/mapData.ts`, `src/vehicle/CarPhysics.ts` | `getWheelSurfaceY(x, z, onRoad)`: the height a wheel stands on (bridge deck, else terrain plus kerbs / kostka / islands or the asphalt's lift). The player's car and every NPC car use it. |
| `src/main.ts`, `src/debug/DebugApi.ts` | Wiring; `__vv.trafficStats()` (with `zebras`), `__vv.lakeLife()`, `state().traffic`; `__vv.colliders()` also lists the guardrail segments (`BRIDGE_BARRIERS`, label `barrier`), which every mover collides with. |

### Cases decided (AGENTS.md rule 7)
- **Place:** same rules in the core, the basin, the corridor and below the dam; how many cars and people follows road class, houses and the hour, not the region. The only place-specific spots left are built scenes (the Halny pier anglers, the football pitch, the Dino forecourt, the Centrum shelter bench).
- **Night:** fewer cars by the hourly curve (core 8–11 → 1–5 at night), villagers only near street lamps; without a lamp source the fallback is a built-up street.
- **Rain / wet grip:** cars slower, crowds smaller, bus-stop and sheltered spots stay.
- **Rail:** cars stop at every closed crossing (gates from `getTrafficGates()`, one generic check), none spawns between barriers, villagers wait at the barriers and are never put down on the track.
- **Zebras:** drivers yield to villagers waiting at or crossing a zebra and to the player on foot once on the stripes (nobody can tell a player at the kerb means to cross). A car already at the line drives through.
- **Player in a vehicle:** villagers cross only with a gap in traffic and the player's vehicle; the parked car and bikes stay obstacles to traffic.
- **Left unhandled:** NPC cars are not obstacles for the boat (they never reach water). Plac Świętego Ambrożego (a closed 84 m loop round the church) is treated as one-way like a roundabout. Rondo Caputy is cut at the map's southern edge, so cars reaching its end are recycled out of view.

## NPC cars standing on the road (the sunk van)

Report: a white box van sunk 30–40 cm into the asphalt next to the player on an MTB (main `7a8f0a0`). The models are not the cause: all six put the tyre bottoms at the root's y 0. **Cause:** the body was set at the road height under its *centre* and tilted to the terrain *normal* there, smoothed over time. That ignores what each tyre stands on: a bridge deck or raised strip under one axle, a change of slope between the axles (a 5.1 m van's wheelbase reaches furthest), the old normal lagging behind on a crest. **Fix:** each car stands on its four real tyre contacts (the model's axles and track) on `getWheelSurfaceY()`, the same height the player's car stands on. The body sits on the plane through them, lifted if one tyre stands higher (a twist), with no smoothing lag. Hidden cars get the same pose the moment they are drawn.

Assertion: `__vv.traffic()[i].wheelGap` (worst tyre-to-ground gap of that car, m, + floating / - sunk, a hidden car measured at the pose it would get) and `__vv.trafficStats().wheelGap {maxAbs, drawnMaxAbs, worst}`.

Map-wide sweep (`scripts/wheel-gap-sweep.js`, 17:00, 25 samples per place over ~5 s each, drawn and hidden cars), on the final code (main `1deaf63`: real relief and graded road beds). The "checkpoint 2" column was measured before the real relief:

| Place | Cars sampled | max \|gap\| | checkpoint 2 |
|---|---|---|---|
| core Beskidzka | 700 | 0.084 (ul. Wesoła, 19,-379) | 0.007 |
| core Staszica | 650 | 0.038 | 0.003 |
| Żywiec, Sienkiewicza split | 650 | 0.054 | 0.039 |
| Żywiec, Rondo Jänicha | 550 | 0.044 | 0.007 |
| Tresna, dam | 475 | 0.087 (ul. Żywiecka, 2697,-2595) | n/a |
| Tresna, ul. Wąska (dam NMT) | 375 | 0.31 floating (ul. Górska, 2151,-2362) | 0.439 |
| Oczków | 275 | 0.017 | 0.021 |
| Międzybrodzie | 250 | 0.030 | 0.015 |
| Przegibek hairpins | 300 | 0.041 | 0.028 |
| Pietrzykowice | 500 | 0.030 | 0.025 |

Seven of ten places stay under 5 cm; nothing sinks. The rest are the ground, not the placement: a rigid body on four tyres cannot fit ground that is not a plane, so one tyre floats. Under the worst cars (`__vv.ground()` on a 9 × 3 m grid under each): at the ul. Górska / Nad Jeziorem junction the bed twists across the junction mouth (~6 cm over the wheelbase); on ul. Żywiecka by the dam the ground drops 0.4 m within 1.5 m just past the right-hand tyres, where the graded carriageway ends before the drawn lane does; in the core the 8 cm cases are at junction mouths of the graded beds. The player's car stands on the same ground. These are findings for the road-bed owner (`roadGrading.ts`, carriageway width at junctions and on the dam NMT), not something to hide in the cars. Capture: `after/van-beside-road.png` (a van on Sienkiewicza by Rondo Jeziorskiego, gap 0).

## Split carriageways (road surface engine, main `5c32a43`)

The 34 one-way carriageways (12 pairs round splitter islands, `NetworkRoad.oneway` / `flow`) are one-way edges in the traffic graph, driven in their flow direction only. The lane runs along the carriageway's own centreline (offset ≤ 0.75 m to the right, away from the island), so no car crosses an island. Split nodes are ordinary graph nodes, where the two-way trunk meets both carriageways. Checked at the Sienkiewicza / Krakowska / DW 946 pairs by Rondo Jeziorskiego (`scenes-split.json`, `after/split-sienkiewicza-*.png`). Every pair flows right-hand: Sienkiewicza west carriageway southbound, east northbound; DW 946 north side westbound, south side eastbound. In the sweep no car ran against a carriageway's flow; 4 "wrong-way" samples in Pietrzykowice were cars on ul. Podmiejska, a two-way road meeting the Wesoła carriageway.

## Numbers

Audit metric (`metrics.js`): NPC cars within 400 m, villagers within 150 m, point lights within 150 m. "Street" is 30 frames after a debug teleport (chunks still loading), "settled" is after 600 frames (`scenes-settled.json`), the fair comparison. "Before" is main before this package (no NPC traffic outside the core); after is the final code merged with main `1deaf63`. Draw calls are not compared: main's real relief, horizon and forest since the before shots raised them everywhere by about the same amount.

| Place | Cars before (settled) | Cars after, street / settled | Villagers before (settled) | Villagers after, street / settled |
|---|---|---|---|---|
| core Staszica | 9 | 8 / 9 | 34 | 39 / 39 |
| core Szkolna | 9 | 8 / 10 | 34 | 39 / 37 |
| core Beskidzka | 12 | 11 / 15 | 34 | 39 / 39 |
| Tresna Wodna | 0 | 5 / 7 | 13 | 26 / 22 |
| Oczków Cyprysowa | 0 | 11 / 9 | 31 | 21 / 39 |
| Zadziele | 0 | 6 / 3 | 9 | 4 / 7 |
| Żywiec Makowa | 0 | 9 / 10 | 34 | 36 / 39 |
| Żywiec Sienkiewicza | 0 | 8 / 15 | 34 | 39 / 39 |
| Żywiec south | 0 | 6 / 13 | 34 | 22 / 22 |
| Pietrzykowice Poselska | 0 | 9 / 10 | 33 | 27 / 39 |
| Szczytowa | 0 | 7 / 5 | 34 | 19 / 39 |
| Gałczyńskiego | 0 | 13 / 16 | 31 | 24 / 24 |
| Międzybrodzie, Bielska | 0 | 9 / 6 | 0 | 39 / 39 |
| Bielska west | 0 | 5 / 6 | 0 | 2 / 3 |
| Near the pass | 0 | 0 / 6 | 2 | 3 / 3 |

- 39 villagers is the desktop crowd cap for a full street (34 × 1.15); 22–24 is a thinner street (houses within 150 m), 3 at the pass is hikers.
- NPC traffic is not frozen, so the car counts move between runs by a few (the table is one run).
- Before, the settled crowd outside the core was already near the cap in daytime (the 50 % cut only slowed spawns); what was missing outside was traffic, the corridor, night life and places to gather.

Night (`scenes-night.json`, cars within 400 m / villagers / point lights within 150 m, before → after): core Beskidzka 11/5/4 → 3/6/12, Staszica 8/5/3 → 3/6/12, Żywiec Sienkiewicza 0/0/1 → 4/6/11, Tresna 0/0/1 → 3/4/11, Międzybrodzie 0/0/1 → 2/6/11.

Mobile tier (`scenes-mobile.json`, `--mobile`, 17:00): Żywiec 20 cars (the mobile pool), 18 villagers, 544 draw calls, drawn wheel gap max 0.044 m; Tresna in light rain 12 cars, 9 villagers, 503 calls, 0.012 m. `forcedAdmits` 0 in both.

Lake and sky (`scenes-lake.json`, `__vv.lakeLife()`): sailing at Oczków (2 boats), off Zadziele (1), Tresna (2), Jezioro Międzybrodzkie (1 + 1); swimming areas with buoys and pedalos at Zadziele and Oczków; hawks over the pass in `sky-pass-hawks` (before: over Zarzecze, 8 km away).

Soaks (`scripts/soak-scenes.json`, rush hour 17:00, 1200 frames, on foot): 0 car overlaps in all three (closest pair 3.8 m on ul. Sportowa in the core, 3.7 m in Żywiec, 3.8 m on Beskidzka), `forcedAdmits` 0, `frozen().drift` empty, no page errors. Zebras: the player standing on the Beskidzka zebra (`scenes-extra.json` → `after/zebra-yield.png`): the first car stopped at the stripes 7.3 m from the player, the one behind it queued; in the Beskidzka soak 3 cars gave way to villagers crossing. Walkers on kostka (samples of walkers on a street that stand on a pavement): Beskidzka 201 of 372, Żywiec 122 of 279, ul. Sportowa 7 of 279 (it has almost no kostka). On Beskidzka that is lower than at checkpoint 2 (498 of 660); the walkers use the side with a pavement, so what changed is how much of the street's edge the kerb-level pavements (main `302fa7e`) cover, not the walkers' rule. Not investigated further.

## Performance

Measured alone on the machine (Mac Studio, headless Chrome; `scripts/perf-run.sh` + `perf-parse.py`), before = main `1deaf63`, after = this branch merged with it. Mobile = `--mobile --cpu 4`. Frame times in this headless Chrome are bound by the GPU readback (p50 60–115 ms, nearly all hitches `gpu-or-idle`, the same on both), so JavaScript time per frame and draw calls are what compare.

| Run | Before | After |
|---|---|---|
| Desktop, core, 17:00, `render.jsMs` / draw calls (400 frames) | 8.5 ms / 854 | 7.6 ms / 870 (28 cars) |
| Desktop, Żywiec, 17:00 | 8.9 ms / 693 (0 cars) | 9.5 ms / 736 (27 cars) |
| Mobile, core | 8.4 ms / 418 | 8.5 ms / 400 (19 cars) |
| Mobile, Żywiec | 8.1 ms / 361 | 9.2 ms / 380 (20 cars) |
| Desktop drive, Żywiec + Przegibek: hitches, avg ms traffic / villagers | 0; 0.24 / 0.63 | 2; 0.28 / 0.33 |
| Mobile drive | 1; 0.12 / 0.46 | 2; 0.13 / 0.18 |
| Drive times desktop / mobile | Żywiec 123.2 / 128.1, Przegibek 402.6 / 401.6 | Żywiec 125.6 / 130.7, Przegibek 416.0 / 417.7 |
| Teleport sequence desktop: hitches, max frame | 8, 141.6 ms | 15, 152.3 ms |
| Teleport sequence mobile | 0, 144.9 ms | 10, 153.4 ms |

- The JS rise in Żywiec (~0.6–1 ms) is the 20–27 cars that were not there before; traffic itself costs 0.13–0.28 ms a frame on average, and the villagers got cheaper (the walk-net grid).
- The teleport hitch counts are not a regression in kind: a hitch is a frame over 1.8 × the recent median, and the baseline's median frame here was 115 ms (mobile), so almost nothing could count; the worst frame is about the same (145 vs 153 ms). The new ones are streaming (`tile-build`, `chunk-build`) and `gpu-or-idle` at the jumps.
- Przegibek takes ~14 s longer with this package's traffic on the corridor (the autopilot does not overtake); still gold.

## Odcinki with traffic

All eight runs driven in one sequence by the autopilot with traffic and villagers on (`drive-runs.js`, desktop, 13:00, merged with main `1deaf63`, medal times from main's `MEASURED` in `build-run-routes.mjs`, unchanged by this package):

- Żywiec (car, 130 / 151 / 186): 136.0 s silver, 0 unsticks.
- Przegibek (road bike, 422 / 490 / 603): 413.4 s gold, 0 unsticks.
- Masło (MTB, 119 / 138 / 169): 112.1 s gold.
- Pomost (foot, 130 / 150 / 185): 129.8 s gold (2 unsticks round villagers on the pier).
- Zapora (boat, 180 / 209 / 257): 171.5 s gold.
- Szus (MTB, 59 / 68 / 84): 55.3 s gold.
- Agrafki (MTB, 65 / 75 / 93): 64.8 s gold.
- Listonosz (MTB, 97 / 113 / 139): 91.4 s gold; it drives through on main's re-planned trail lines.

- **The Przegibek stop at 567 m** (seen once, on the checkpoint code before the real-relief merge) did not come back: two full sequences on the merged code finished Przegibek (408.3 and 413.4 s, 0 unsticks), and alone it finished every time. No cause was found in this package's code; the corridor was regraded by main's real relief since. To make such a stop diagnosable, `__vv.colliders()` now lists the guardrail segments too.
- **Start gates on a slope** are held by main's `__vv.brakeHold()` and the bikes' static brake hold (real relief, `BikePhysics`), not by anything in this package.
- **Żywiec is the run traffic can slow:** in the first full sequence (run while another capture shared the machine, 13 fps) the car spent ~40 s at 20–35 km/h behind an NPC hatchback on ul. Jana Pawła II and finished in 186 s; the autopilot follows the line and does not overtake, as a player would. Alone it drove 125.9 s gold, in the second sequence 136.0 s silver.

## Files

| Path | What |
|---|---|
| `scenes.json` → `before/*-street.png`, `after/*-street.png` (+ `.json`) | 15 places, day 14:00 (or as set), street view; the JSON holds the metric. |
| `scenes-settled.json` → `before/*-settled.json`, `after/*-settled.json` | Same places after 600 frames (JSON only). |
| `scenes-night.json` → `*-night.png` | Core Beskidzka and Staszica, Żywiec Sienkiewicza, Tresna, Międzybrodzie at night. |
| `scenes-lake.json` → `lake-*.png`, `sky-pass-hawks.png` | Oczków beach and sailing, Zadziele beach, Jezioro Międzybrodzkie, hawks over the pass. |
| `scenes-mobile.json` → `mobile-*.png` | Żywiec and Tresna on the mobile tier (`--mobile`). |
| `scenes-split.json` → `split-sienkiewicza-*.png` | The Sienkiewicza split at Rondo Jeziorskiego: aerial and street, with each carriageway's direction and the cars on it. |
| `scenes-extra.json` → `after/van-beside-road.png`, `after/zebra-yield.png` | A box van on Sienkiewicza from the verge, wheel gap in the JSON (the sunk-van report); the player on foot on the Beskidzka zebra with the first car stopped at the stripes. |
| `scripts/wheel-gap-sweep.js`, `scripts/soak-scenes.json`, `scripts/perf-run.sh`, `scripts/perf-parse.py` | The wheel-gap sweep, the soaks and the performance runs above. |
| `metrics.js` | The audit metric (the `eval` in `scenes.json`). |

Re-take: `node scripts/shot.mjs artifacts/life-map-wide/after/ --scenes artifacts/life-map-wide/<scenes>.json --state` (`--mobile` for `scenes-mobile.json`), then `pngquant --quality=70-90`. Images are compressed; settled shots keep only the JSON.

## Debug

`__vv.trafficStats()` (count, desired, ring, cars per km, by area, junction waits, `forcedAdmits`, `zebras {near, busy, yielding, yieldedTotal}`), `__vv.traffic()`, `__vv.villagers(x, z, r)`, `__vv.lakeLife()`, `state().traffic`, `state().villagers`.

## Pitfalls
- Hidden pooled cars do not update `root.position`: use `car.x/z` (`debugCars` does).
- An edge is live when its basin way's first raw segment is registered by a loaded chunk (`x1,z1,x2,z2` to 0.1 m). If chunk roads stop matching `basinRoadIndex.json`, there is no traffic outside the core: re-run `node scripts/build-road-index.mjs` after changing chunks.
- Basin roads carry no highway tag; class comes from raw width (`rankByRawWidth()`).
- Villagers fill slowly after a debug teleport (chunks load after it); a real map jump fills them behind the veil.
- Run perf alone: parallel `shot.mjs` runs skew the numbers.
