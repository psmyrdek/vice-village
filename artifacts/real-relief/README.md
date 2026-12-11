# Real relief, horizon, forest and graded roads

The whole map stands on the GUGiK NMT (5 m cell means in the Zarzecze core and at Zapora w Tresnej, a 25 m lattice everywhere else), the horizon is the real relief, every tile outside the core has forest from LiDAR crowns and the land cover, and every road lies on a graded longitudinal profile. This file names the captures and the numbers, then keeps the design notes and pitfalls from the work.

## Captures

All captures pin time and weather (`scenes*.json` next to them). Before frames of the relief come from the deployed game (`--live`, main without this package); before frames of the road grading come from the branch just before it (`49948b0`), in a throwaway worktree.

| File | What |
|---|---|
| `before/*.png`, `after/*.png` | `scenes.json` (desktop): ul. Bielska street view (cloudy, clear, fog), the user's ul. Bielska viewpoint (1265, -7561), Międzybrodzie, the Przegibek climb, the pass, Zarzecze, Żywiec, Tresna, the dam crest and an aerial of it, aerials of the corridor and the basin |
| `before/mobile-*.png`, `after/mobile-*.png` | `scenes-mobile.json` (`--mobile`): Bielska, the user's viewpoint, the climb, Zarzecze, the dam crest |
| `before/core-*.png`, `after/core-*.png` | `scenes-core.json`: the wał, the pitch and the pier from the air (the core on the 5 m NMT) |
| `grading/before-*.png`, `grading/after-*.png` | `scenes-grading.json`: the bumpiest roads before grading, seen along the road at eye height: ul. Piastowska and ul. Zdrojowa (core), ul. Krucza (Tresna), ul. Barabaszów (Oczków), ul. Zawiszy Czarnego (Żywiec), ul. Jędrusi (Międzybrodzie, corridor) |
| `grading/*-sportowa-green-bands.png` | the green bands across ul. Sportowa (terrain through the asphalt at the steps of the ungraded road) and the same view graded |
| `before/crossfall-*.png`, `after/crossfall-*.png`, `*/tresna-green-stripe.png` | `scenes-crossfall.json` (before from `--live`): the lakeside streets by the beaches, ul. Plażowa in the Zarzecze core (along it and across it at eye height), ul. Plażowa in Tresna, ul. Wakacyjna in Zadziele; the green stripes across DW 948 in Tresna (gone) |
| `after/house-slope-*.png` | `scenes-houses.json`: the houses whose ground the road beds changed most (before the keep-out; see "Houses") |
| `crossfall/lakeside-*.txt` | every lakeside road sample (within 40 m of the water) over 4 % crossfall, ungraded and graded |
| `vegetation/` | grass, bushes and reeds across the whole map (the helper's own README) |
| `checkpoint/` | the second agent's checks (street furniture at Bielska and in Żywiec) |

## Numbers

**Relief** (RMS of `ground()` against the GUGiK NMT along five cross-sections, `sections-*.json`): Międzybrodzie 12.9 → 0.3 m, Przegibek 15.0 → 0.8 m, Soła valley 18.2 → 0.5 m, Żywiec 6.1 → 0.1 m, core 5.1 → 0.5 m (5 m NMT).

**Road surface** (`node artifacts/real-relief/scripts/road-steps.mjs`, every road, 176 km, every 5 m; kink = second difference per 5 m):

| | ungraded | graded |
|---|---|---|
| kinks > 0.1 / 0.2 / 0.4 m | 3764 / 1223 / 273 | 940 / 219 / 33 |
| kink p99 | 0.365 m | 0.165 m |
| worst kink | 2.47 m | 0.70 m |
| worst 5 m step | 3.10 m | 1.22 m |

**Road validator** (`node scripts/road-check.mjs [--no-grading]`, `road-check-before/after.txt`, after main's kerb levels):

| class | ungraded | graded |
|---|---|---|
| ribbonOverlap / markingsCrossing / terrainAboveAsphalt | 0 / 0 / 0 | 0 / 0 / 0 |
| heightSteps (> 15 %/m) | 505 | 326 |
| crossfall > 4 % (places / samples of 26 831) | 2519 / 13 284 (49.5 %) | 30 / 53 (0.2 %) |
| crossfall > 7 % (places) | 1717 | 14 |
| samples < 2 % / 2–4 / 4–7 / 7–10 / > 10 % | 9208 / 4339 / 4274 / 2546 / 6464 | 26 665 / 113 / 33 / 14 / 6 |
| worst crossfall | 63 % | 17.5 % |
| pavement strip (0.3–2.3 m past the edge) > 4 %, samples of 53 662 | 29 591 | 1 704 |
| kerbGap / kerbBuried / terrainAbovePavement | 0 / 0 / 1 | 0 / 0 / 0 |
| pavementBelowRoad | 2 | 1 (2445, -3047, the dam's bridge end, as on main) |
| pavementCrossSlope (places / samples) | 194 / 1506 | 20 / 92 |

Lakeside streets (within 40 m of the water): 279 of 479 samples over 4 % ungraded (ul. Plażowa in the core up to 38 %, ul. Plażowa in Tresna 35 %, ul. Nad Jeziorem 29 %, ul. Wakacyjna in Zadziele 15 %), none graded. The 53 graded samples left over 4 % are where the 5 m terrain cells cannot draw the ground: ways meeting at a junction mouth at different heights just outside the junction polygon, right-angle bends on 16–22 % streets (ul. Kołodzieja), two ways side by side at diverging grades (ul. Spacerowa / Widokowa, Międzybrodzie).

**Houses**: 7338 footprints; the beds move the ground under 2529 of them by more than 0.3 m, so those keep their own ground beyond the verge (5 m past the carriageway edge, `setRoadGradingKeepOut`, baked). Footprints whose ground spread grew by more than 1 m: 253 → 191 (the rest stand within 8 m of the carriageway, where the verge is level). Buildings never float or sink: they stand at their highest corner on a plinth down to the lowest (BuildingBuilder).

**Odcinki** (autopilot, desktop; medals gold / silver / bronze):

| run | driven | medals | before this round |
|---|---|---|---|
| zywiec | 123.7 s | 130 / 151 / 186 | 123.5 s |
| przegibek | 401.4 s | 422 / 490 / 603 | 401.5 s |
| pomost | 122.9 s | 130 / 150 / 185 | 122.9 s |
| zapora | 171.3 s | 180 / 209 / 257 | 171.3 s |
| listonosz | 160.0 s | 168 / 196 / 240 | could not finish (stuck at the first crossing) |
| szus | 117.5 s | 124 / 144 / 177 | 87.5 s (old line, ended at 9500) |
| agrafki | 177.1 s | 186 / 217 / 266 | 159.6 s |
| maslo | 185.3 s | 195 / 227 / 278 | 134.9 s |

**Bundle and data before the first frame** (gzip -9): index JS 720 KB (684 KB at 49948b0, before main's road surface, kerb levels and tree crowns); ground data 382 KB, in parallel with the JS (relief 159, core 105, dam 25, core trees 43, road grading with the building keep-out 50). Lazy: horizon 65 KB, land cover, forest, chunks.

**Hitches** (`hitches/`, mobile tier, 4× CPU): teleport sequence 0 hitches (frame p99 21 ms); Przegibek run 403.6 s, 3 hitches (2 at the scene apply, 1 chunk build 107 ms in play), frame p99 23 ms.

**Trees** (`__vv.treeCheck`, after main's tree crowns): floating 0 at the pass (15 386 trees), Międzybrodzie (5 790), Oczków (8 168) and the core (6 298).

Raw data:

- `road-steps-before.json`, `road-steps-after.json`: `node artifacts/real-relief/scripts/road-steps.mjs` (every road of the map, 176 km, sampled every 5 m).
- `sections-before.json`, `sections-after.json`, `sections-core-nmt.json`: `ground()` against the NMT along five cross-sections (`node artifacts/real-relief/scripts/rms.mjs a.json b.json`).

## Scripts

- `scripts/road-steps.mjs`: the road smoothness report in node (`__vv.roadSteps()` in the game).
- `scripts/probe.mjs "<js>"`: evaluates an expression against the game's `mapData.ts`, `roadGrading.ts` and `roadSteps.ts` in node, with the road bed computed afresh (`M.roadGradingNodes(x, z, r)`, `M.naturalTerrainHeight(x, z)`, ...); `along.js`, `curv-exact.js` and `kink-where.js` are the probes used to find the kinks (drawn against exact ground, by distance from a junction).
- `scripts/sections.js`, `scripts/rms.mjs`: the RMS check against the NMT.
- `scripts/roadcheck-scenes.json`: `__vv.roadTileCheck()` at 49 places.

## Root causes (evidence)

1. **Coarse basin DEM.** `basinElevation.json` was EU-DEM sampled at about 155 m, plus a 3×3 Gaussian. The 25 m EU-DEM corridor patch only reached 360 m from the road. RMS of `ground()` against the GUGiK NMT along five cross-sections, before:

   | Section | RMS before | Max before |
   |---|---|---|
   | Międzybrodzie N–S | 12.9 m | 32.7 m |
   | Przegibek E–W | 15.0 m | 43.5 m |
   | Soła valley E–W | 18.2 m | 50.6 m |
   | Żywiec E–W | 6.1 m | 15.7 m |

   The data is in `sections-before.json`, and `scripts/rms.mjs` computes the table.
2. **Fog wall.** The clear-day fog is linear 150 → 620 m, fully opaque at 620 m, and the camera far plane is 1100 m. Nothing real beyond about 600 m was ever visible. `before/aerial-*.png` at 600–700 m height are pure fog.
3. **Fixed horizon.** The old `BeskidySkyline` rings were one panorama computed from the Zarzecze origin (`beskidySkyline.json`). They were translated with the player and drawn with `depthTest: false`. So from Międzybrodzie the Zarzecze view showed, with Skrzyczne (az 250° from Zarzecze) straight down ul. Bielska. Real near ridges beyond 620 m were fog-coloured, and beyond 1100 m clipped.
4. **No forest outside the core.** The terrain shader used noise plus a height rule outside the core (`outerField` / `outerWood`). Chunk trees were at most 140 random cones per chunk, not solid.
5. **Jezioro Międzybrodzkie level.** It was -31.9 m (EU-DEM). The NMT gives -21.8 m (≈ 319.5 m ASL with the reservoir at 341.31 m), which matches the reservoir's normal level of about 320 m.

## Design

- **Relief lattice.** `src/world/reliefElevation.json` is GUGiK NMT, resampled to 25 m by the WCS, over `TERRAIN_TILE_BOUNDS` plus 100 m (415×567). It is quantised to 0.2 m and packed as planar-predicted varints in base64 (307 KB).
  - `elevation.ts` samples it with a Catmull-Rom bicubic (`sampleReliefHeight`). The core EU-DEM blends in over 180 m.
  - `blendCorridorDem` (corridor patch now empty) and `blendDamNmt` (dam grid) still sit on top, as the coordinator asked.
  - `basinElevation.json`, `BeskidySkyline.ts` and `beskidySkyline.json` are deleted.
- **Fog.** `src/world/heightFog.ts` replaces three's fog chunks.
  - The haze thins with height above or below the eye (H = 18 m on a clear day), so ground at eye level fogs as before and ridges show.
  - An aerial term reaches 63 % at 30 × fog.far.
  - In rain or fog (fog.far ≤ 200 m) the haze is uniform again.
  - It is installed in `main.ts` before the first compile.
- **Distant relief.** `src/world/DistantRelief.ts` replaces the rings, behind the same `skyline` feature switch and the same interface in `ZarzeczeWorld`.
  - It is real terrain beyond the far plane: a 100 m mesh of the relief lattice (150 m on mobile) and a 250 m mesh of `horizonRelief.json` (EU-DEM over 50×56 km, 500 m on mobile).
  - Each vertex is pushed along its view ray onto a shell inside the far plane, with a log depth of its true distance.
  - It is drawn at renderOrder -30, then a marker at -25 clears depth, then the scene. The sun disc moved to -40 so ridges hide it.
  - The Skrzyczne mast and the Żar lights stand on their real summits, found as the DEM maximum near them.
- **Land cover.** `public/textures/basin-landcover.png` (12.5 m, R field, G wood, B built) comes from OSM.
  - Where 1 m LiDAR exists, OSM woodland is replaced by the LiDAR canopy share (`canopy_*.json`).
  - `basinLandcover.ts` provides both the texture and a CPU sampler.
  - `TERRAIN_BODY` uses it everywhere, with the core's finer LiDAR map on top (`coreDetail`). There is no noise fallback any more.
  - Forest floor turns into a canopy of crowns beyond `CANOPY_NEAR` (700 m, 500 m on mobile).
- **Trees.** `src/world/ForestStreamer.ts` builds 400 m units in the 3×3 terrain tiles around the mover, as sliced scheduler jobs (`forest:<ux>_<uz>`, solid where they touch the playable area).
  - Placement: measured LiDAR crowns (`public/forest/basin-trees.bin`, 77.5k trees in 95 tiles, 534 KB, from `scripts/bake-basin-trees.mjs`) where the tiles exist. Elsewhere, woods from the land cover every 7.5 m on a global jittered lattice.
  - Clearance raster (2 m) keeps them off: roads, the corridor, rivers, trails, junctions, lakes and the dam.
  - Rendering: species models from `TreeBuilder` (new exports `treeVariantGeometry`, `writeTreeInstance`, `treeMaterial`).
  - LOD is decided per instance in the vertex shader: full models within 260 m (170 m mobile); a cheap crown to 950 m (680 m mobile), thinned by half past 460 m (320 m mobile).
  - Colliders follow a 10 m playable raster, and `getActiveColliders` includes them.
  - `WorldStreamer` chunk step 4 no longer builds trees.
- **Przegibek profile.** `bake-relief.mjs` rewrites `przegibekElevation.json`: the profile is now sampled on the NMT, giving RMS 6.0 m and max -26.7 m against the old profile. `lowerLakeLevel` is -21.8 m. `fetch-basin-elevation.mjs` refuses to run without `--legacy`.
- **Debug.**
  - `__vv.roadCheck(x?, z?, r?, step?)` raycasts road surfaces against terrain tiles.
  - `__vv.stream().forest` reports tiles, trees and meshes.
  - `artifacts/real-relief/scripts/sections.js` and `rms.mjs` run the RMS check.

## Commands

```bash
node scripts/fetch-relief.mjs [fine] [horizon] [landcover]   # data-raw/relief/, resumable
node scripts/bake-basin-trees.mjs                            # public/forest/basin-trees.bin + data-raw/relief/canopy_*.json
node scripts/bake-relief.mjs                                 # reliefElevation, horizonRelief, basin-landcover.png, przegibekElevation
node scripts/shot.mjs x.png --pos 1100,-7556 --eval @artifacts/real-relief/scripts/sections.js --state   # then:
node artifacts/real-relief/scripts/rms.mjs artifacts/real-relief/sections-before.json artifacts/real-relief/sections-after.json
node scripts/shot.mjs --state --pos -1700,-7860 --snap --eval "__vv.roadCheck()"
node scripts/shot.mjs x.png --pos -2420,-8419 --snap --vehicle roadbike --mobile --cpu 4 --eval "__vv.stream()" --state  # forest slice costs
```

## Data (gitignored)

- `data-raw/relief/nmt25_<E>_<N>.json`: 185 of 192 1 km PL-1992 blocks at 25 m, from `https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMT/GRID1/WCS/DigitalTerrainModel` with `SCALEFACTOR=0.04`. Each block takes 1–4 min; 8 run in parallel.
- `data-raw/relief/horizon-eudem-250.json`: OpenTopoData `eudem25m`, 45k points (about 450 calls; the public limit is 1000 calls a day).
- `data-raw/relief/osm-landcover.json`: Overpass, 47 MB. Fall back to mirrors if `overpass-api.de` is busy.
- `data-raw/relief/canopy_*.json`: from `bake-basin-trees.mjs`.
- `data-raw/lidar/`: the existing 1 m tiles (core and basin around buildings), read by `bake-basin-trees.mjs`.

## Pitfalls

- **Exact projection.** An affine game → PL-1992 fit over the whole 10×14 km is about 7 m off. `bake-relief.mjs` uses `gameToPL` per point; `bake-basin-trees.mjs` fits one affine per 800 m tile.
- **Datum.** The NMT reservoir is at 341.31 m (`tresnaDamNmt.json` `waterM`). That is the game's Y = 0 for the relief; the core EU-DEM uses 336.63. Each lattice is relative to its own lake.
- **Render order.** Nothing opaque may use renderOrder < -25 except the far layer and the sun disc. The depth-clear marker relies on it.
- **Mirror camera.** The far layer reads `camera.far` per draw (`onBeforeRender`), so it also works for the mirror camera (far 900).
- **Forest jobs.** Forest jobs are solid near the playable area, so the scheduler may force one. Keep every slice small: the clearance and playable rasters are generators; instance writes yield every 200/400.
- **Global fog.** The fog chunk replacement is global. A custom shader that writes `vFogDepth` itself, without `fog_vertex`, would get an uninitialised `vFogRise`. None exists today.
- **Unused imports.** `WorldStreamer.ts` still imports what old step 4 used. They were left in to keep merges small with the other packages' step edits.
