# AGENTS.md — Vice Village (Zarzecze)

Three.js + TypeScript driving/exploration game set in real-world **Zarzecze** along Jezioro Żywieckie.

## UI & Copy Rules
- **No administrative / explanatory geography labels**: never add `powiat`, `województwo`, `gmina`, or similar bureaucratic qualifiers to UI badges, titles, loading screens, HUD text, or in-game signs (e.g. town entry signs should simply read `ZARZECZE`, never `POWIAT ŻYWIECKI` or `WOJ. ŚLĄSKIE`). Keep labels clean, local, and authentic.
- **Desktop & Mobile Compatibility (Dedicated UX, Never Cloned)**: the game supports both desktop and mobile (portrait & landscape) — always account for both platforms whenever adding or changing any UI, HUD, map, control, or gameplay element, and verify both with `npm run shot` (desktop + `--mobile`). **Do not clone desktop UX features onto mobile (or vice versa)**: design dedicated UX tailored to each device's characteristics (e.g., thumb-zone ergonomics, touch gestures like double-tap instead of mouse `dblclick`, compact uncluttered HUD without desktop panels/minimap/rev-bar clutter on phones, scrollable pills so controls never collide on 390 px screens, and no `backdrop-filter` over live WebGL on WebKit).

## World Consistency (read before adding or changing any feature)

A feature request describes one situation ("smoke from the tyres when drifting"). The game runs it in every situation. Before writing code, work out where and when the new behaviour can trigger, and decide what should happen in each case **as it would in the real world**. Do not ship the requested case alone and leave the rest to whatever the code happens to do.

**1. Ask "would this happen in reality?" for every axis below.** If the answer differs from the requested case, handle it (different effect, weaker effect, or nothing).

| Axis | Cases to walk through | Source of truth |
|---|---|---|
| Surface | asphalt, kostka pavement / kerb, grass and fields, Halny pier, bridge deck, dam crest, shallow water (wading), deep water | `state.isOnRoad`, `getRaisedSurfaceLift()`, `isOnHalnyPier()`, `getBridgeDeckHeight()`, `isPointInLake()`, `state.inWater` |
| Who is moving | car, road bike, MTB, on foot (walk / run / wade / swim), boat | `activeVehicle` in `src/main.ts` |
| Vehicles nobody is in | the parked car, both bikes (racked or left on the stand), the drifting or moored boat | `parked` list passed to `traffic.update()`, `placeParkedBike()`, idle boat update |
| Other actors | NPC traffic, villagers on foot, lake life and moored boats, aircraft | `TrafficSystem`, `VillagerSystem` (`src/world/Villagers.ts`), `LakeLife`, `SkyTrafficSystem` |
| Motion state | standing still, reversing, low speed, top speed, sliding, airborne over a speed bump, entering / leaving a vehicle mid-effect | the mover's `CarState` |
| Conditions | day / night, rain, fog, wet grip | `isDark()`, `weather.rainIntensity`, `weather.fogDensity`, `weather.gripFactor` |
| Place | Zarzecze core, streamed outer basin, Przegibek corridor, below the dam (lower water level); same quality everywhere (rule 6) | `clampToPlayableArea()`, `isBelowDam()`, `getWaterFloorY()` |

**2. Anything that exists in the world must exist for everyone.** A new solid object, a new mover, or a new state of an existing one has to be visible to every system that could meet it:
- Solid things go into the collider lists every mover uses (`world.getActiveColliders()`, `traffic.getDynamicColliders()`, the boat's circle obstacles), and NPC traffic must stop for or avoid them. A vehicle does not stop being solid when the player gets out of it.
- New ground (a raised strip, a deck, a ramp) must be reported through the shared height queries so cars, bikes, the walker and draped scenery all stand on it, not only the one that was being tested.
- New water or new shoreline must go through `isPointInLake()` / `getWaterFloorY()` so floating, wading, swimming and boat clamping agree.

**3. Effects need a cause that matches the material.** Tyre smoke needs rubber on a hard surface; on grass the tyres throw mud; in water they throw spray or nothing. Sound, particles, marks left on the ground, and HUD labels for the same event must all agree on which case it is. Gate every effect on the same condition, computed once.

**4. Every state you start, you must end.** For anything that switches on (an effect, a pose, a physics mode, a sound loop, a HUD hint), check that it stops correctly when the player changes vehicle, gets out mid-way, drives off the surface it needs, enters water, or the mode is reset (`reset()`, `setMode()`, `parkBikeAtSlot()`).

**5. Changing how a shared thing works changes it for all its users.** Before changing an input mapping, a height query, a collider, a bounds constant or a shared material, find every caller and confirm the change is right for each. Keys in particular are shared across all five movement modes and the help panel (`readInput()` in `src/main.ts`, `#help-grid` in `index.html`).

**6. There is no "core" and "outside" for quality: every place on the map is as realistic as it can be.** The Zarzecze core (`TERRAIN_SIZE`) is only where some source data happened to be denser at first. It is never a reason for a place to look or behave worse. Any code that decides what to build, how detailed it is, or which data it uses by testing whether a point lies inside the core bounds (rather than by distance from the camera) is a bug to remove. Bring the outer data up to the core's level instead. When a new place is added to the map, it ships with every system the core has (real terrain, roads with junctions and pavements, real buildings, trees and forest, ground cover, street furniture, villagers, traffic), all as realistic as the data allows.

**The whole map gets the same quality, not just the Zarzecze core.** Every world enhancement or feature (roads and junctions, buildings, trees, ground, pavements, villagers, scenery, data from LiDAR or the orthophoto, and so on) ships for the full playable map in the same change: the core, the streamed outer basin (chunk files in `public/chunks/`, built by `WorldStreamer.ts`, which often have their own builder path), the Przegibek corridor and below the dam. A distant area must never feel like a lower-quality version of the game. Lower detail is allowed only by distance from the camera (LOD, streaming), never by region. Quality is not the same as quantity: how much of something there is should follow the real place (fewer villagers, cars or houses where fewer people live), but whatever is there looks and behaves as well as in the core. If the data or the time does not reach the whole map, say so in the report; do not quietly ship core-only. Before and after shots must include at least one place outside the core.

**7. Report what you decided.** When handing a feature back, list the cases from the table that behave differently from the requested one and what they do, and name any case deliberately left unhandled. A case nobody thought about is a bug the player finds later.

Worked examples of what this rule exists to prevent:
- *Tyre smoke when drifting* was first emitted on any surface, so sliding across a meadow produced rubber smoke. Correct: smoke on asphalt only, mud clods on grass, nothing in water.
- *Getting out of the car* left the parked car out of the traffic's world, so NPC cars drove through it. Correct: every vehicle the player is not in is passed to traffic as an obstacle and stays in the collider lists.
- *Kostka pavements* were added as raised meshes but the walker's height query did not know about them, so the player's feet sank into the pavers. Correct: the builder registers the raised strip (`registerRaisedStrip()`) and the movers read it (`getRaisedSurfaceLift()`: the walker, the bikes and the car all do, and car and bikes count the pavers as a hard surface).

## Commands
- `npm run dev` — start Vite dev server
- `npm run build` — typecheck (`tsc`) and build production bundle (`vite build`)

## Debugging & Screenshots (use this, do not write your own harness)

One system covers "put the game in a known state, look at it, read its state": the debug API `window.__vv` (`src/debug/DebugApi.ts`, every method is documented there) and the capture script `scripts/shot.mjs` that drives it in headless Chrome. Do not write a new puppeteer script, add a `?something` debug parameter, or poke private game fields from the console. If a task needs something the API lacks, add it to `DebugApi.ts` (and `createDebugHost()` in `src/main.ts`) so the next agent has it too.

- **Capture**: `npm run shot -- <out.png> [scene] [capture options]`. It starts its own Vite server (no need for `npm run dev`), waits until the game is ready, applies the scene, waits for the world to finish streaming, saves the PNG and prints the game state as JSON, page errors and a URL that reopens the same view in a browser. `npm run shot -- --help` lists every option.
  ```bash
  npm run shot -- artifacts/<task>/after-road.png --pos -418,700 --snap --time 15.3 --no-ui
  npm run shot -- artifacts/<task>/after-aerial.png --pos -418,700 --cam -300,78,900 --look -418,1,750 --no-ui
  npm run shot -- artifacts/<task>/after-portrait.png --mobile --vehicle mtb --weather storm --time 21
  npm run shot -- artifacts/<task>/ --scenes artifacts/<task>/scenes.json   # several shots, one page load
  npm run shot -- --state --vehicle boat --pos 900,200 --eval "!!__vv.scene.getObjectByName('football-pitch')"
  ```
- **Scene fields** (CLI flags, `scenes.json` keys, URL parameters and `__vv.apply({...})` all take the same ones, listed by `--help`): `pos` (`x,z[,headingDeg]`, 0 = north / -Z, 90 = west), `snap`, `vehicle`, `time`, `weather`, `cam` + `look` + `fov`, `ui`, `overlay`, `intro`, `features`.
- **By hand**: the same scene as URL parameters on the dev server, e.g. `/?pos=455,300,90&vehicle=mtb&time=21&weather=storm`; **F3** toggles a read-out. In the console: `await __vv.apply({...})`, `__vv.state()`, `__vv.ground(x, z)`, `__vv.scene` / `__vv.camera` / `__vv.renderer` / `__vv.THREE`. A production build has `__vv` only with `?debug`.
- **Scripted play**: a `scenes.json` entry may carry `"eval": "<js>"`, and `--eval @file.js` reads a long script. `__vv.autopilot()` drives the active mover along a route with the real controls and physics; the checks (`colliders`, `treeCheck`, `villagers`, `nanCheck`, `roadCheck`, `roadSteps`, `map`, `mapJump`, ...) are documented in `DebugApi.ts`. Ready-made scripts: `artifacts/round-4/scripts/`.
- **Where each subsystem is explained** (the file header says how it works and holds its numbers; the `__vv` call reads it live):

  | Topic | Code | Debug |
  |---|---|---|
  | Performance | `src/quality.ts` (tiers: `mobile` for phones and tablets) | `--profile`, `--cpu`, `--uncapped`, `--wait`, `--mobile`, `--tier`, `--pixel-ratio auto`; `state().render`, `state().quality` |
  | Feature switches | `src/debug/features.ts` (`FEATURE_DEFS`), `src/debug/gameFeatures.ts` | `--features traffic=0,shadows=0`, `__vv.features()`, `state().features` |
  | Hitches | `src/debug/hitches.ts` | `__vv.hitches()`, `--hitches`, `.vv-debug/hitches/latest.json`; findings: `artifacts/feature-switches/README.md` |
  | Streaming | `src/world/StreamScheduler.ts` | `__vv.stream()`, `__vv.tileCost()` |
  | Jumps | `relocate()` in `src/main.ts` | `__vv.jump()`, `__vv.isJumping()`; `artifacts/phone-jumps/`, `artifacts/smart-streaming/` |
  | Texture and shader warm-up | `src/world/textureWarm.ts`, `prewarmLightShaderVariants()` in `src/main.ts` | hitch `texture` / `shader-compile` events |
  | Crashes | `src/crash/CrashDialog.ts` | `__vv.crash()`, `__vv.crash('graphics')` |
  | Scene-graph matrices | `src/world/sceneGraph.ts` | `__vv.frozen()` |

- **What must always hold**:
  - Feature switches are debug tools, never a quality tier. A new system with a real per-frame or draw cost gets a switch (`FEATURE_DEFS`, hooked in `bindGameFeatures()`).
  - Tiers change how much is drawn, never what exists or how it behaves: anything that affects game rules does not belong in a tier. A desktop GPU hides phone costs: compare triangles and draw calls.
  - New lazily built scenery is a StreamScheduler job (`scheduler.add({...})`), never a synchronous build on first sight. Anything that starts hidden (a LOD level, a culled object, streamed content) must be warm before play: its materials have hidden stand-ins so `prewarmLightShaderVariants()` compiles them, its textures go up in its job (`warmTextures(group)` / `warmTexture(tex)`). Otherwise the first time it is drawn is a frozen frame on a phone.
  - Static scenery is frozen with `freezeStatic()`; anything new that moves inside the world group goes on its `moving` list. `__vv.frozen().drift` must be empty.
  - `__vv.nanCheck()` must return `{ pixels: 0, badNormals: 0 }`: one NaN pixel is enough for the bloom to smear a black block over the screen (`artifacts/dam-black-rect/`).
  - No tree may float: `__vv.treeCheck(0, 0, 1700)` (`artifacts/tree-crowns/`).
  - An error outside the frame loop is logged and the game carries on: do not wrap game code in `try/catch` to hide it. After changing the frame loop or the renderer, check the crash dialog with `__vv.crash()`.
- **Rules for captures**: the world streams around the mover, not the camera, so set `pos` near what a fixed `cam` looks at. Pin `time` and `weather` in every comparison shot, and take before and after with the same scene, `--viewport` and `--dpr` (keep them in a `scenes.json` next to the images). Take the "before" shots first, at the start of the task before changing any code, with the `scenes.json` you will reuse for "after"; or take them at any time from the deployed game with `--live` (GitHub Pages, built from `main`). No second checkout or git juggling either way. NPC traffic and aircraft are not frozen, so they differ between runs. Use `state()` and `--eval` for assertions (`--state` writes them next to the PNG) instead of judging by eye alone, and treat anything listed under "problem(s) reported by the page" as a finding.

## Pull Requests
- **Attach screenshots to every PR that has them**: if the task produced screenshots along the way (headless-Chrome or live captures verifying a visual change, before/after, layout or artifact checks), attach them to the PR when opening it — embed them in the description or add a comment; `gh pr create` / `gh pr comment` upload local image paths referenced in the markdown body. Commit verification captures to `artifacts/<task>/` (like `artifacts/mobile-ux/`) with a short README naming each file, and take before/after with identical framing (same viewport, DPR, game state) so they compare directly. A PR with no screenshots for the task needs none.

## LiDAR & orthophoto bake (buildings, trees, ground)
- `node scripts/fetch-lidar.mjs [--basin]` downloads GUGiK open data per 500 m PL-1992 (EPSG:2180) tile into `data-raw/lidar/` (gitignored): NMT and NMPT at 1 m (WCS, slow: ~30 s per tile, runs 4 at a time, skips tiles on disk) and the ORTO orthophoto at 0.5 m (WMS). Endpoints and axis orders are in `scripts/lidar-common.mjs`.
- `node scripts/bake-lidar.mjs` writes: `l: [eaveH, roofH, form, ridgeAxis, roofRGB]` on each footprint in `osmZarzecze.json` and `public/chunks/c_*.json` (form 0 flat / 1 gable / 2 hip; missing where LiDAR does not confirm the outline, which keeps the procedural fallback in `BuildingBuilder.ts`), `zarzeczeTrees.json` (`[x, z, conifer, height, crownRadius]`, crowns ≥ 5 m thinned so overlapping crowns keep the tallest), and `zarzecze-landcover.png` / `zarzecze-tint.png` over the core. Re-run it after `fetch-osm.mjs` or `fetch-basin-osm.mjs`, which rewrite the footprints without `l`.
- Footprints also carry what they are (`bt` building type, `lv` levels, `use` amenity / `shop:*`, `n` name, from `fetch-basin-osm.mjs`, which also tags the core's): `BuildingBuilder.ts` classifies them with the LiDAR heights into house, blok, public building, hall, retail, garage or church (`ArchetypeFacades.ts`), at their real size. Named places and village boundaries are in `lakeBasinMeta.json` (`pois`, `localities`): `getPoisNear()` in `basinPois.ts`.
- Footprint frame: local x runs along `(cos rot, sin rot)` in (x, z) for both extracts, which three's `rotation.y` reaches with `-rot` (`rotSign: -1`); the minimap and the vegetation masks draw them the same way.
- `node scripts/bake-basin-trees.mjs` runs the same crown finder on every basin tile on disk (villages, gardens, hedgerows and riverbanks of the basin and the corridor) and writes `public/forest/basin-trees.bin` (measured crowns plus a 50 m coverage bitmap per 800 m tile, read by `ForestStreamer.ts`) and `data-raw/relief/canopy_*.json` (canopy share per 12.5 m cell, folded into the land cover map by `bake-relief.mjs`: run it first).
- Elevation everywhere is the GUGiK NMT (see "Real relief, horizon and forest"): the core is 5 m cell means of the 1 m tiles (`public/terrain/coreNmt.json`, `node scripts/bake-core-nmt.mjs`, after `fetch-lidar.mjs`), so the pitch, the pier, the wał, the marina and the bridges stand on the real ground and derive their own heights from it (the pitch pad from the ground at its centre, the wał crest from the highest ground across its line, bridge decks from their ends).

## Odcinki routes
- The timed segments (`RUNS` in `src/world/Runs.ts`) run on fixed routes in `src/world/runRoutes.json`, written by `node scripts/build-run-routes.mjs` from the road data, the Przegibek route, the pier and the lake. Re-run it after changing roads, the shoreline or the pier: a route whose polyline changes gets a new revision, and saved best times for that segment only are dropped. Medal times come from autopilot drives recorded in `MEASURED` in that script; drive a changed route again (`artifacts/round-4/scripts/drive-runs.js`) and update its entry.

## Coordinate System
- Origin `(0, 0)` is fixed at `lat: 49.719238, lon: 19.175363` (stored in `src/world/osmZarzecze.json` → `origin`). **Never change the origin** when expanding the map, or hand-placed landmarks/piers/assets will shift.
- `+X` = east (toward Jezioro Żywieckie), `+Z` = south (toward Żywiec / Pietrzykowice), `+Y` = metres above lake water level (341.3 m ASL in the GUGiK NMT, EVRF2007; every lattice is stored relative to it).
- Playable area = the basin rectangle (`WORLD_BOUNDS`): `X: [-1250, 4750]`, `Z: [-3550, 3150]` (full Jezioro Żywieckie basin: Zarzecze, Tresna & Zapora w Tresnej, Oczków, Zadziele, Żywiec, Pietrzykowice) **plus the Przegibek corridor**: `CORRIDOR_HALF_WIDTH` (150 m) either side of the road from Zapora w Tresnej (`x ≈ 2468, z ≈ -2984`) up to Przełęcz Przegibek (`x ≈ -3288, z ≈ -8215`, ~663 m ASL ≈ +322 m). Clamp every mover with `clampToPlayableArea()` from `mapData.ts`, never with `WORLD_BOUNDS` alone.
- `Y` is not clamped at 0: below Zapora w Tresnej (`isBelowDam()`, north of `damLineZ(x)`) the Soła valley lies lower than Jezioro Żywieckie, and Jezioro Międzybrodzkie has its own water level `LOWER_LAKE_LEVEL` (≈ -21.8 m, measured on the NMT). Use `getWaterFloorY(x, z, depth)` for "float at the water surface" logic and `isPointInLake()` for "in water" (it covers both lakes).
- High-detail Zarzecze core (`TERRAIN_SIZE`): `2400 × 2400` m (`[-1200, 1200]`), `TERRAIN_SEGMENTS: 480` (**5 m cell size**), with chunked streaming (`CHUNK_SIZE = 800 m`) across the wider lake basin.

## Chunked Streaming, Lake Basin & Rivers Architecture
- **`src/world/WorldStreamer.ts`**: divides the basin into `800 m × 800 m` tiles whose terrain detail falls with distance from the mover (levels in the file). Outer-basin roads, lakeside buildings and bridges are lazy-loaded from `public/chunks/c_{cx}_{cz}.json` and disposed when the player moves away. Every build is a sliced StreamScheduler job (see Debugging).
- **`src/world/roadNetwork.ts`**: one asphalt builder for the core (`RoadBuilder.ts`) and every streamed chunk. The streamed roads are laid out once as a single network (`basinRoadNetwork()`, from `basinRoadIndex.json`, so junctions between ways stored in different chunks exist). Junction polygons are registered with `registerJunctionArea()`; `isOnJunctionArea()` (movers' on-road tests, villagers, trees) and `clearanceAt()` (sign posts) read them. Re-run `node scripts/build-road-index.mjs` after changing chunk roads.
- **`src/world/StreetFurniture.ts`**: kerbs and kostka pavements, street lamps, crossings, bus stops, town signs, speed bumps, delineators and guardrails, one rule set for the core (`ZarzeczeWorld.buildStreetFurniture()`) and every chunk (`WorldStreamer.buildChunkScene`). Heights and levels follow a Polish street (file header). Data: `node scripts/fetch-basin-furniture.mjs` writes `src/world/streetPlan.json`, `src/world/coreFurniture.json` and `public/chunks/f_{cx}_{cz}.json`; re-run it after `fetch-osm.mjs` / `fetch-basin-osm.mjs` (road shapes are its keys; the Overpass answer is cached in `data-raw/furniture/`, `--refresh` fetches again). Whatever a build registers (raised strips per owner with `registerRaisedStrip(..., owner)` / `unregisterRaisedStrips()`, pole and shelter colliders, guardrails in `BRIDGE_BARRIERS`, crossings in `PEDESTRIAN_CROSSINGS`, speed bumps, lamp spots) goes live with its chunk and is released with it. `isOnPavement()` is the hard-surface test; other systems read `getLampSpotsNear()`, `getLampSpots()` and `getBusStops()`. `node scripts/road-check.mjs` checks kerbs and pavements over the whole map.
- **`src/world/RiverAndBridgeBuilder.ts`**: the rivers (carved into the terrain via `riverCarveDepth()` in `mapData.ts`), road and railway bridges (drivable deck via `getBridgeDeckHeight()`) and the body of Zapora w Tresnej.
- **Ground**: `src/world/elevation.ts` blends the core's 5 m NMT (`public/terrain/coreNmt.json`) into the 25 m relief lattice (`public/terrain/reliefElevation.json`, `scripts/bake-relief.mjs`) and puts the dam's 5 m grid (`tresnaNmt.ts`) on top. Named places and village boundaries: `src/world/lakeBasinMeta.json` (`scripts/fetch-basin-osm.mjs`).

## Przegibek Corridor (Zapora w Tresnej → Przełęcz Przegibek)
- The real OSM route from the dam crest north along the Soła and Jezioro Międzybrodzkie, then up the hairpins to the pass. It ends at the pass; the descent to Bielsko-Biała is not built. Outside the basin rectangle only this road, the villages' side streets near it and the buildings next to either are streamed (limits in `scripts/fetch-basin-osm.mjs`, step 6b).
- **Pipeline** (run in this order): `node scripts/fetch-basin-osm.mjs` (writes `lakeBasinMeta.json → przegibek { route, summit, lowerLakePolygon }`, the Soła below the dam and the corridor chunks), then `node scripts/bake-relief.mjs` (rewrites `src/world/przegibekElevation.json`, the route's height profile indexed by arc length along `przegibek.route`: re-run it whenever the route changes). `fetch-basin-elevation.mjs` is superseded and refuses to run without `--legacy`.
- **Road bed** (`src/world/przegibekCorridor.ts`): `computeTerrainHeight()` grades the terrain around the route to the profile; the profile gets its final constraints at load (`initRoadBedProfile`). Draped roads, cars, trees and houses all follow it automatically.
- **Zapora w Tresnej**: `src/world/tresnaNmt.ts` is the 5 m NMT around the dam (`public/terrain/tresnaDamNmt.json`, `node scripts/bake-tresna-dam.mjs`); it already holds the real cuttings and banks, so the road beds there only level the carriageway (`damNmtWeight()`, `spillwayOpenWeight()`). `src/world/tresnaDam.ts` is the dam's shape for everyone: the upstream face, the dry crest for `isPointInLake()`, the chute, the guard rails in `BRIDGE_BARRIERS`, and `isOnDamStructure()` (no trees, no villagers on the faces or in the chute).
- **Water**: the Jezioro Żywieckie plane in `buildLakeAndMarina()` is trimmed at the dam (`damLineZ`); `PrzegibekScenery.ts` adds Jezioro Międzybrodzkie's water surface and the summit turnaround.
- Streamed terrain tiles cover `TERRAIN_TILE_BOUNDS`, so the mountains around the corridor exist; content chunks exist only where there is data.

## Real relief, horizon and forest
- **Pipeline**: `node scripts/fetch-relief.mjs` (into `data-raw/relief/`, gitignored; slow, skips what is on disk), then `node scripts/bake-basin-trees.mjs`, then `node scripts/bake-relief.mjs`. Then drive the changed Odcinki again (Odcinki routes).
- **Ground data at boot** (`src/world/terrainData.ts`): the relief lattice, the core and dam 5 m grids and the core's LiDAR crowns live in `public/terrain/`, not in the JS bundle, and are awaited at the module's top level, so every height query is synchronous from the first line. Node scripts that bundle `mapData.ts` import `scripts/terrain-data-node.mjs` first. Anything not needed for the first frame is fetched lazily by its own module; never import a large JSON into the bundle.
- **`reliefElevation.json`** (format: `src/world/reliefLattice.ts`) covers `TERRAIN_TILE_BOUNDS` plus a margin (`R` in `bake-relief.mjs`; change both together).
- **Fog** (`src/world/heightFog.ts`, installed before the first shader compiles) replaces three's fog chunks. Every material with `fog: true` gets it; nothing needs a new uniform.
- **Horizon** (`src/world/DistantRelief.ts`, feature switch `skyline`): the real relief beyond the far plane, drawn first, after which the depth buffer is cleared. Nothing else may use a renderOrder below −25 for opaque objects.
- **Land cover** (`public/textures/basin-landcover.png`, `src/world/basinLandcover.ts`): R field, G woodland, B built-up over the relief lattice, from OpenStreetMap and LiDAR canopy. The terrain shader reads it everywhere and the core's finer LiDAR map on top (same channels, no other core / outside difference). `sampleBasinLandcover()` is the CPU copy.
- **Trees outside the core** (`src/world/ForestStreamer.ts`): a sliced job per 800 m tile around the mover, measured LiDAR crowns where the tiles exist, otherwise woods from the land cover; the core's species, geometry and material (`TreeBuilder.ts`) and colliders like the core's. `__vv.stream().forest` reports them.
- **Road beds** (`src/world/roadGrading.ts`): every road on the map lies on a graded longitudinal profile, as real roads are built, not on the raw ground; `computeTerrainHeight()` applies it after the Przegibek bed, and buildings keep their own ground (`setRoadGradingKeepOut`). The result is baked: `node scripts/bake-road-grading.mjs` writes `public/terrain/roadGrading.json` (without it, or when it was baked for other roads, the game computes it at boot and warns). Re-run it after changing roads, ground data, bridges, level crossings or the Przegibek bed.
- **Checks**: `__vv.roadSteps()` (`src/world/roadSteps.ts`; in node `artifacts/real-relief/scripts/road-steps.mjs`) measures height steps and kinks of every road; the road surface validator (`src/world/roadCheck.ts`, `__vv.roadCheck()`, `node scripts/road-check.mjs [--json out.json] [--no-grading]`) lists its counters in the file, and `badNormals` must be 0; `__vv.roadTileCheck()` raycasts drawn roads against drawn high terrain tiles; `artifacts/real-relief/scripts/sections.js` samples cross-sections for the RMS check against the NMT.

## Expanding the Map in Any Direction

Follow these steps in order whenever you extend the map further north (`-Z`), south (`+Z`), west (`-X`), or east (`+X`):

### 1. Choose New Bounds & Terrain Size
- Pick the new playable `CLIP` rectangle (`minX`, `maxX`, `minZ`, `maxZ`) in metres from the origin.
- Pick a new square `TERRAIN_SIZE` centered on `(0, 0)` so `±TERRAIN_SIZE / 2` comfortably encloses `CLIP` (with ≥ 100 m margin).
- Set `TERRAIN_SEGMENTS = TERRAIN_SIZE / 5` so the terrain lattice keeps its **5 m vertex spacing** (required so the 10 cm road lift in `RoadBuilder.ts` never clips into terrain facets).

### 2. Fetch Expanded OSM Data (`src/world/osmZarzecze.json`)
- Update `CLIP` and `SHORE_Z` (plus the Overpass `BBOX` margins) in `scripts/fetch-osm.mjs`.
- Run:
  ```bash
  node scripts/fetch-osm.mjs
  ```
- **Shoreline gotcha**: `osmZarzecze.json` → `shoreline` is a continuous polyline of the western Jezioro Żywieckie shore ordered south-to-north (decreasing `Z`), used by `buildShoreTable()` in `src/world/mapData.ts`. After fetching, verify there are no big jumps in `Z` and no stray inland ponds/rivers mixed into `shoreline` (which would distort `getShoreXAtZ(z)`).

### 3. Rebake the Core's Ground (`public/terrain/coreNmt.json`)
- Set `HALF` in `scripts/bake-core-nmt.mjs` to `TERRAIN_SIZE / 2`, fetch the 1 m tiles (`node scripts/fetch-lidar.mjs`), then run `node scripts/bake-core-nmt.mjs`. It reports the core lake level (≈ 341.3 m ASL, the relief lattice's reference) and the RMS against the 25 m relief lattice (≈ 0.7 m); cells without a tile are filled from the relief lattice.

### 4. Rebake Landcover, Tint Textures & Tree Positions
- `public/textures/zarzecze-landcover.png` (`1024×1024`, R = field, G = woodland, B = built-up), `public/textures/zarzecze-tint.png` (`256×256`) and `public/terrain/zarzeczeTrees.json` cover `[-TERRAIN_SIZE/2, +TERRAIN_SIZE/2]` and come from GUGiK LiDAR + orthophoto (see "LiDAR & orthophoto bake" above).
- Update `TERRAIN_HALF` in `scripts/bake-lidar.mjs` and `CORE_RECT` in `scripts/fetch-lidar.mjs`, then run `node scripts/fetch-lidar.mjs --basin && node scripts/bake-lidar.mjs`. (`scripts/expand-terrain-assets.py` is the old orthophoto-only expansion and would overwrite the baked maps with stretched, partly synthetic ones: do not run it.)

### 5. Update Runtime Bounds & World Meshes
Update these constants to match the new bounds and `TERRAIN_SIZE`:
1. **`src/world/mapData.ts`**
   - `WORLD_BOUNDS` (`minX`, `maxX`, `minZ`, `maxZ`) — the basin rectangle used by `clampToPlayableArea()` (car, bikes, walker), boat clamping and tree collider filtering; also `BASIN_BOUNDS` in `scripts/fetch-basin-osm.mjs`.
   - `TERRAIN_TILE_BOUNDS` — the rectangle `WorldStreamer.ts` builds terrain tiles in (keep it ≥ ~1.2 km beyond anything drivable, and inside the relief lattice: `FINE_RECT` in `fetch-relief.mjs` and `R` in `bake-relief.mjs`, then re-run the relief pipeline).
   - `coreLakeGrid` / `basinLakeGrid` (the bounds passed to `buildPolygonDistanceGrid()`): make them cover the whole new terrain, so the shoreline signed distance exists everywhere.
   - `TERRAIN_SIZE` and `TERRAIN_SEGMENTS` (`TERRAIN_SIZE / 5`).
2. **`src/world/ZarzeczeWorld.ts`**
   - `buildLakeAndMarina()` — ensure `waterW`, `waterD`, and `waterMesh.position.x` cover the full eastern and north/south span of the terrain (`z` at least `±(TERRAIN_SIZE / 2 + 100)`).
3. **`src/hud/HudManager.ts`**
   - `drawRadar()` — update `firstZ`, `lastZ` and the eastern fill x (`1400`) of the Jezioro Żywieckie polygon so the lake never clips on the minimap.
4. **Auto-adapting modules (no manual changes usually needed)**
   - `src/world/TerrainMaterial.ts` and `src/world/Vegetation.ts` read `TERRAIN_SIZE` and `TERRAIN_SEGMENTS` dynamically.
   - `src/world/RoadBuilder.ts`, `src/world/RailroadBuilder.ts`, and `src/world/BuildingBuilder.ts` build directly from `osmZarzecze.json`.

### 6. Verify
- Run `npm run build` (`tsc && vite build`) and confirm zero errors.
- Spot-check new streets, railways, level crossings, shoreline bounds, and elevation values in `osmZarzecze.json` and `public/terrain/coreNmt.json`.
