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
| `src/main.ts`, `src/debug/DebugApi.ts` | Wiring; `__vv.trafficStats()` (with `zebras`), `__vv.lakeLife()`, `state().traffic`; `__vv.autopilot({ hold: true })` (stand still on a slope, see Odcinki). |
| `artifacts/round-4/scripts/drive-runs.js` | Holds the mover in the start gate (see Odcinki). |

### Cases decided (AGENTS.md rule 7)
- **Place:** same rules in the core, the basin, the corridor and below the dam; how many cars and people follows road class, houses and the hour, not the region. The only place-specific spots left are built scenes (the Halny pier anglers, the football pitch, the Dino forecourt, the Centrum shelter bench).
- **Night:** fewer cars by the hourly curve (core 8–11 → 1–5 at night), villagers only near street lamps; without a lamp source the fallback is a built-up street.
- **Rain / wet grip:** cars slower, crowds smaller, bus-stop and sheltered spots stay.
- **Rail:** cars stop at every closed crossing (gates from `getTrafficGates()`, one generic check), none spawns between barriers, villagers wait at the barriers and are never put down on the track.
- **Zebras:** drivers yield to villagers waiting at or crossing a zebra and to the player on foot once on the stripes (nobody can tell a player at the kerb means to cross). A car already at the line drives through.
- **Player in a vehicle:** villagers cross only with a gap in traffic and the player's vehicle; the parked car and bikes stay obstacles to traffic.
- **Left unhandled:** NPC cars are not obstacles for the boat (they never reach water). Plac Świętego Ambrożego (a closed 84 m loop round the church) is treated as one-way like a roundabout. Rondo Caputy is cut at the map's southern edge, so cars reaching its end are recycled out of view.

## Numbers

Audit metric (`metrics.js`): NPC cars within 400 m, villagers within 150 m. "30 fr" is 30 frames after a debug teleport (chunks still loading), "settled" is after 600 frames (`scenes-settled.json`), the fair comparison. Before = main before this package; after = the final code (merged with WP-A, WP-B, WP-D).

| Place | Cars 30 fr before | after | Cars settled before | after | Villagers 30 fr before | after | Villagers settled before | after | Draw calls settled before | after |
|---|---|---|---|---|---|---|---|---|---|---|
| core Staszica | 8 | 9 | 9 | 8 | 34 | 39 | 34 | 39 | 858 | 906 |
| core Szkolna | 8 | 10 | 9 | 9 | 34 | 39 | 34 | 39 | 829 | 879 |
| core Beskidzka | 11 | 14 | 12 | 11 | 34 | 39 | 34 | 39 | 1039 | 1040 |
| Tresna Wodna | 0 | 7 | 0 | 6 | 3 | 5 | 13 | 24 | 497 | 572 |
| Oczków Cyprysowa | 0 | 11 | 0 | 9 | 6 | 4 | 31 | 39 | 514 | 612 |
| Zadziele | 0 | 5 | 0 | 4 | 1 | 3 | 9 | 7 | 539 | 632 |
| Żywiec Makowa | 0 | 8 | 0 | 6 | 4 | 7 | 34 | 39 | 543 | 657 |
| Żywiec Sienkiewicza | 0 | 11 | 0 | 8 | 25 | 39 | 34 | 39 | 508 | 633 |
| Żywiec south | 0 | 9 | 0 | 9 | 16 | 22 | 34 | 22 | 504 | 665 |
| Pietrzykowice Poselska | 0 | 8 | 0 | 10 | 3 | 4 | 33 | 39 | 537 | 618 |
| Szczytowa | 0 | 6 | 0 | 5 | 6 | 6 | 34 | 39 | 526 | 572 |
| Gałczyńskiego | 0 | 17 | 0 | 13 | 3 | 6 | 31 | 24 | 537 | 630 |
| Międzybrodzie, Bielska | 0 | 7 | 0 | 5 | 0 | 8 | 0 | 39 | 390 | 508 |
| Bielska west | 0 | 7 | 0 | 6 | 0 | 1 | 0 | 3 | 398 | 490 |
| Near the pass | 0 | 5 | 0 | 5 | 2 | 0 | 2 | 3 | 426 | 444 |

- 39 villagers is the desktop crowd cap for a full street (34 × 1.15); 22–24 is a thinner street (houses within 150 m), 3 at the pass is hikers.
- Before, the settled crowd outside the core was already near the cap in daytime (the 50 % cut only slowed spawns); what was missing outside was traffic, the corridor, night life and places to gather. The draw-call rise outside the core (+60 to +160) is the cars plus WP-A's furniture.

Night (`scenes-night.json`, cars / villagers / point lights within 150 m, before → after): core Beskidzka 11/5/4 → 5/6/12, Staszica 8/5/3 → 1/6/12, Żywiec Sienkiewicza 0/0/1 → 3/3/11, Tresna 0/0/1 → 1/2/11, Międzybrodzie 0/0/1 → 2/4/11.

Lake and sky (`scenes-lake.json`, `__vv.lakeLife()`): sailing at Oczków (2 boats), off Zadziele (1), Tresna (2), Jezioro Międzybrodzkie (1 + 1); swimming areas at Zadziele (31 buoys, 2 pedalos) and Oczków (30 buoys, 1 pedalo); hawks over the pass in `sky-pass-hawks` (before: over Zarzecze, 8 km away).

Soaks (rush hour, 1200 frames, core and Żywiec): 0 car overlaps (closest pair 3.7 m), `forcedAdmits` 0, `frozen().drift` empty, no page errors in any run. Player standing on the Beskidzka zebra: 2 cars gave way, the nearest stopped 4.2 m from the crossing's centre. Walkers on kostka where a street has it: 498 of 660 samples on Beskidzka, 116 of 302 in Żywiec (where some streets have it on one side only).

## Performance

PERF_PLACEHOLDER

## Odcinki with traffic

All eight runs driven by the autopilot with traffic and villagers on (`drive-runs.js`, desktop, 13:00):

| Run | Mover | Medals (g/s/b) | Time | Note |
|---|---|---|---|---|
| Żywiec | car | 123 / 142 / 175 | 127.5 s silver | 131.3 / 127.5 in two runs |
| Przegibek | road bike | 395 / 458 / 563 | 450.9 s silver | 420.7 in the run before the WP-A merge; 5 autopilot unsticks |
| Masło | MTB | 203 / 236 / 290 | 177.5 s gold | |
| Pomost | foot | 131 / 153 / 187 | 125.9 s gold | |
| Zapora | boat | 171 / 198 / 244 | 171.4 s silver | |
| Szus | MTB | 108 / 125 / 154 | 87.0 s gold | |
| Agrafki | MTB | 187 / 217 / 267 | 164.5 s gold | |
| Listonosz | MTB | 133 / 154 / 189 | not finished | stuck on the trail; pre-existing, see below |

Nothing in traffic blocks a route: every run on a road finished.

- **"Przegibek did not start"** was not traffic: its start gate is on a slope, and a bike has no static brake hold (`BikePhysics.ts`: left alone it rolls downhill under `9.81 × grade`; holding the brake below 0.45 m/s turns into reverse at up to ~8 km/h). The bike never stays under `STOP_KMH` (2) for `START_HOLD_S` (5 s) inside the 6 m ring. `drive-runs.js` now holds the mover with `__vv.autopilot({ hold: true })` (brake while rolling forward, pedal while rolling back, as a rider does). **This is a player-facing bug too:** a player on a bike cannot stand still in a gate on a slope (Przegibek, and the MTB gates on the trails) without feathering both keys. Not fixed here (it changes bike physics for every case, rule 5); the fix is a static hold in `BikePhysics` when braking at standstill on the ground.
- **Listonosz** stops at the trail's edge colliders (`mtb-trail-listonosz`) at 198 m or 584 m, with traffic and villagers switched off as well, and in the same way on a clean checkout of main (`7a8f0a0`, traffic off): an autopilot / trail problem that predates this package.

## Files

| Path | What |
|---|---|
| `scenes.json` → `before/*-street.png`, `after/*-street.png` (+ `.json`) | 15 places, day 14:00 (or as set), street view; the JSON holds the metric. |
| `scenes-settled.json` → `before/*-settled.json`, `after/*-settled.json` | Same places after 600 frames (JSON only). |
| `scenes-night.json` → `*-night.png` | Core Beskidzka and Staszica, Żywiec Sienkiewicza, Tresna, Międzybrodzie at night. |
| `scenes-lake.json` → `lake-*.png`, `sky-pass-hawks.png` | Oczków beach and sailing, Zadziele beach, Jezioro Międzybrodzkie, hawks over the pass. |
| `scenes-mobile.json` → `mobile-*.png` | Żywiec and Tresna on the mobile tier (`--mobile`). |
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
