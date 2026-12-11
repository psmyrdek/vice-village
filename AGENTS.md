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

**6. The whole map gets the same quality, not just the Zarzecze core.** Every world enhancement or feature (roads and junctions, buildings, trees, ground, pavements, villagers, scenery, data from LiDAR or the orthophoto, and so on) ships for the full playable map in the same change: the core, the streamed outer basin (chunk files in `public/chunks/`, built by `WorldStreamer.ts`, which often have their own builder path), the Przegibek corridor and below the dam. A distant area must never feel like a lower-quality version of the game. Lower detail is allowed only by distance from the camera (LOD, streaming), never by region. Quality is not the same as quantity: how much of something there is should follow the real place (fewer villagers, cars or houses where fewer people live), but whatever is there looks and behaves as well as in the core. If the data or the time does not reach the whole map, say so in the report; do not quietly ship core-only. Before and after shots must include at least one place outside the core.

**7. Report what you decided.** When handing a feature back, list the cases from the table that behave differently from the requested one and what they do, and name any case deliberately left unhandled. A case nobody thought about is a bug the player finds later.

Worked examples of what this rule exists to prevent:
- *Tyre smoke when drifting* was first emitted on any surface, so sliding across a meadow produced rubber smoke. Correct: smoke on asphalt only, mud clods on grass, nothing in water.
- *Getting out of the car* left the parked car out of the traffic's world, so NPC cars drove through it. Correct: every vehicle the player is not in is passed to traffic as an obstacle and stays in the collider lists.
- *Kostka pavements* were added as raised meshes but the walker's height query did not know about them, so the player's feet sank into the pavers. Correct: the builder registers the raised strip (`registerRaisedStrip()`) and the movers read it (`getRaisedSurfaceLift()`: the walker, the bikes and the car all do, and car and bikes count the pavers as a hard surface).

## Commands
- `npm run dev` — start Vite dev server
- `npm run build` — typecheck (`tsc`) and build production bundle (`vite build`)

## Debugging & Screenshots (use this, do not write your own harness)

One system covers "put the game in a known state, look at it, read its state": the debug API `window.__vv` (`src/debug/DebugApi.ts`) and the capture script `scripts/shot.mjs` that drives it in headless Chrome. Do not write a new puppeteer script, add a `?something` debug parameter, or poke private game fields from the console. If a task needs something the API lacks, add it to `DebugApi.ts` (and `createDebugHost()` in `src/main.ts`) so the next agent has it too.

- **Capture**: `npm run shot -- <out.png> [scene] [capture options]`. It starts its own Vite server (no need for `npm run dev`), waits until the game is ready, applies the scene, waits for the world to finish streaming, saves the PNG (about 5 s for one shot, about 1 s for each further scene in a `--scenes` run) and prints the game state as JSON, page errors and a URL that reopens the same view in a browser. `npm run shot -- --help` lists everything.
  ```bash
  npm run shot -- artifacts/<task>/after-road.png --pos -418,700 --snap --time 15.3 --no-ui
  npm run shot -- artifacts/<task>/after-aerial.png --pos -418,700 --cam -300,78,900 --look -418,1,750 --no-ui
  npm run shot -- artifacts/<task>/after-portrait.png --mobile --vehicle mtb --weather storm --time 21
  npm run shot -- artifacts/<task>/ --scenes artifacts/<task>/scenes.json   # several shots, one page load
  npm run shot -- --state --vehicle boat --pos 900,200 --eval "!!__vv.scene.getObjectByName('football-pitch')"
  ```
- **Scene fields** (CLI flags, `scenes.json` keys, URL parameters and `__vv.apply({...})` all take the same ones): `pos` (`x,z[,headingDeg]`, 0 = north / -Z, 90 = west), `snap` (to the nearest road), `vehicle` (`car | roadbike | mtb | foot | boat`, switched through the same code as the F key), `time` (hour, pinned), `weather` (`clear | cloudy | overcast | lightRain | storm | fog`, held), `cam` + `look` + `fov` (fixed camera in world metres; without `cam` the game camera is used), `ui` (`--no-ui` hides every DOM layer), `overlay`, `intro` (a scene skips the opening unless this is set), `features` (see below).
- **Performance**: `--profile <ms>` prints where the frame's JavaScript time goes (top functions by self time), `--cpu <n>` slows the CPU n times, `--uncapped` removes vsync so `state().render.fps` shows the real frame cost on this machine, `--wait <ms>` re-reads the state after the scene has run steadily. `state().render` has `calls`, `triangles`, `jsMs`; `state().quality` has the tier and the canvas pixel ratio. A desktop GPU hides phone costs: compare triangles and draw calls, and to make the GPU the limit render many more pixels (`--viewport 3840x2160 --dpr 1.5 --uncapped`).
- **Feature switches** (`src/debug/features.ts`, wired in `src/debug/gameFeatures.ts`): 26 named parts of the game that can be turned off and on again while it runs, to bisect a cost or a pixel: `traffic skyTraffic lakeLife villagers train grass trees buildings chunks farTerrain skyline shadows shadowNear shadowFar lampLights ibl mood mirrors rain clouds tyreSmoke mud waterFx speedLines hud audio`. Off means not run and not drawn (no CPU, no GPU); on resumes it. Scene field `features`: `--features traffic=0,shadows=0`, `"features": "all=0,traffic=1"` in `scenes.json`, `?features=-grass,-trees`, `__vv.apply({ features: ... })`; live: `__vv.features()` lists them, `__vv.features('mood=0')` switches; `state().features` is the spec of what is off. All on by default, players never touch them: a switch is a debug tool, never a quality tier. A new system with a real per-frame or draw cost gets a switch: add it to `FEATURE_DEFS` and hook it in `bindGameFeatures()` (or read `FEATURES.x` in the code that owns it). Shadow and light switches compile new shader variants the first time (a hitch you caused, not the game).
- **Hitches** (`src/debug/hitches.ts`): every frame longer than 50 ms and 1.8x the recent median is recorded with its JavaScript time, per-system section times (`traffic`, `render`, `streaming`, `physics:car`...), what the world built since the frame before (`tile`/`chunk` with their own ms), shader programs / textures that reached the GPU, long tasks, and the context (mover, position, speed, tier, pixel ratio, switched-off features, the scene being applied: `phase: 'apply'`). Each gets a `cause` (`debug-tool` (the debug API's own work, e.g. an autopilot sampling its route), `chunk-build`, `tile-build`, `scenery-build`, `shader-compile`, `texture-upload`, `js:<section>`, `long-task`, `gpu-or-idle`). `__vv.hitches({ reset, threshold, phase: 'play', all })` returns the summary (also average and worst time per section over all frames); the dev server saves the records to `.vv-debug/hitches/<session>.json` and `latest.json` (gitignored) every 10 s and on `await __vv.saveHitches(label)`. `npm run shot -- … --hitches` counts from the settled scene to the capture (through `--eval` drives) and prints the summary. Example, a timed run on a phone CPU: `node scripts/shot.mjs out/ --scenes artifacts/feature-switches/drive-scenes.json --mobile --cpu 4 --hitches --eval @artifacts/round-4/scripts/drive-runs.js`; bisect by adding `--features …`. `__vv.tileCost(cx, cz, lod, n)` times building one streamed terrain tile (cx = floor(x / 800)). Findings so far: `artifacts/feature-switches/README.md`.
- **Quality tiers** (`src/quality.ts`): phones and tablets get the `mobile` tier (lower pixel ratio moved by a frame-rate governor, 2× MSAA, shadow maps with a 4-tap filter (near cascade 2048 px like desktop, far cascade 1024 px), far shadow cascade redrawn every 4th frame, 4 pooled street-lamp lights, lighter grass centred ahead of the camera, traffic shadows dropped closer in). `--mobile` renders it; `--tier mobile|desktop` forces one at any viewport. A scene holds the pixel ratio at the tier's maximum so captures compare; `--pixel-ratio auto` lets the governor run. Tiers change how much is drawn, never what exists or how it behaves: anything that affects game rules does not belong in a tier. Anything that starts out hidden (a LOD level, a culled object) must be warm before play: its shaders are covered by `prewarmLightShaderVariants()` in `src/main.ts` (compiled against the composer's target, for the day and the night light setup), its textures need `renderer.initTexture()` at load. Otherwise the first time it is drawn is a frozen frame on a phone.
- **Crashes** (`src/crash/CrashDialog.ts`): three frames in a row that throw, a boot that throws, or a lost WebGL context open the crash dialog (save a picture of the last frame with the error on it, restart). `__vv.crash()` forces the first, `__vv.crash('graphics')` the last, to check the dialog after changing the frame loop or the renderer. An error anywhere else is logged and the game carries on: do not wrap game code in `try/catch` to hide it.
- **Scene-graph matrices** (`src/world/sceneGraph.ts`): three.js recomputes the matrices of every object every frame, hidden or not. Scenery that never moves is frozen with `freezeStatic()` (the world group in `ZarzeczeWorld.freezeStaticScenery()`, each streamed tile and chunk, the body parts of traffic cars), and subtrees toggled with `visible` skip the work while hidden (`skipMatricesWhileHidden()`). Writing to `position` / `rotation` / `scale` of a frozen object does nothing: anything new that moves inside the world group goes on the `moving` list there. `__vv.frozen()` returns the frozen count and `drift`, the frozen objects something still tries to move; it must be empty.
- **Scripted play**: a `scenes.json` entry may carry `"eval": "<js>"` (run after that scene, awaited), and `--eval @file.js` reads a long script (no time limit). `__vv.autopilot({ run: id })` drives the active mover along an Odcinek's route (or any `points` polyline) with the real controls and physics; `__vv.runRoute(id)` samples a route with its surface, checkpoints and turns; `__vv.colliders(x, z, r)` lists solid boxes; `__vv.villagers(x, z, r)` lists villagers near a point (mode, spot, umbrella, pavement / water flags), `__vv.villagers('clear')` respawns them, `state().villagers` has `{count, desired}`; `__vv.map(true, zoom, x, z)` opens the full map; `__vv.mapJump(x, z)` is the map's jump. Ready-made scripts for the runs are in `artifacts/round-4/scripts/`.
- **By hand**: the same scene as URL parameters on the dev server, e.g. `/?pos=455,300,90&vehicle=mtb&time=21&weather=storm`; **F3** toggles a read-out (position, surface flags, weather, camera, fps, draw calls, hitch count, switched-off features). In the console: `await __vv.apply({...})`, `__vv.state()`, `__vv.ground(x, z)`, `await __vv.frames(n)`, and `__vv.scene` / `__vv.camera` / `__vv.renderer` / `__vv.THREE` for scene-graph checks. A production build has `__vv` only with `?debug`.
- **Rules for captures**: the world streams around the mover, not the camera, so set `pos` near what a fixed `cam` looks at. Pin `time` and `weather` in every comparison shot, and take before and after with the same scene, `--viewport` and `--dpr` (keep them in a `scenes.json` next to the images). Take the "before" shots first, at the start of the task before changing any code, with the `scenes.json` you will reuse for "after"; or take them at any time from the deployed game with `--live` (GitHub Pages, built from `main`). No second checkout or git juggling either way. NPC traffic and aircraft are not frozen, so they differ between runs. Use `state()` and `--eval` for assertions (`--state` writes them next to the PNG) instead of judging by eye alone, and treat anything listed under "problem(s) reported by the page" as a finding.

## Pull Requests
- **Attach screenshots to every PR that has them**: if the task produced screenshots along the way (headless-Chrome or live captures verifying a visual change, before/after, layout or artifact checks), attach them to the PR when opening it — embed them in the description or add a comment; `gh pr create` / `gh pr comment` upload local image paths referenced in the markdown body. Commit verification captures to `artifacts/<task>/` (like `artifacts/mobile-ux/`) with a short README naming each file, and take before/after with identical framing (same viewport, DPR, game state) so they compare directly. A PR with no screenshots for the task needs none.

## LiDAR & orthophoto bake (buildings, trees, ground)
- `node scripts/fetch-lidar.mjs [--basin]` downloads GUGiK open data per 500 m PL-1992 (EPSG:2180) tile into `data-raw/lidar/` (gitignored): NMT and NMPT at 1 m (WCS, slow: ~30 s per tile, runs 4 at a time, skips tiles on disk) and the ORTO orthophoto at 0.5 m (WMS). Endpoints and axis orders are in `scripts/lidar-common.mjs`.
- `node scripts/bake-lidar.mjs` writes: `l: [eaveH, roofH, form, ridgeAxis, roofRGB]` on each footprint in `osmZarzecze.json` and `public/chunks/c_*.json` (form 0 flat / 1 gable / 2 hip; missing where LiDAR does not confirm the outline, which keeps the procedural fallback in `BuildingBuilder.ts`), `zarzeczeTrees.json` (`[x, z, conifer, height, crownRadius]`, crowns ≥ 5 m thinned so overlapping crowns keep the tallest), and `zarzecze-landcover.png` / `zarzecze-tint.png` over the core. Re-run it after `fetch-osm.mjs` or `fetch-basin-osm.mjs`, which rewrite the footprints without `l`.
- Footprint frame: local x runs along `(cos rot, sin rot)` in (x, z) for both extracts, which three's `rotation.y` reaches with `-rot` (`rotSign: -1`); the minimap and the vegetation masks draw them the same way.
- Elevation is not taken from the NMT: the bake only prints NMT minus the shipped EU-DEM lattice (median |Δ| ≈ 2 m, max ≈ 20 m in gullies). Swapping the DEM would move roads, the shoreline, bridges and the Odcinki medal times, so it is a separate task.

## Odcinki routes
- The five timed segments (`src/world/Runs.ts`) run on fixed routes in `src/world/runRoutes.json`, written by `node scripts/build-run-routes.mjs` from the road data, the Przegibek route, the pier and the lake. Re-run it after changing roads, the shoreline or the pier: a route whose polyline changes gets a new revision, and saved best times for that segment only are dropped. Medal times come from autopilot drives recorded in `MEASURED` in that script; drive a changed route again (`artifacts/round-4/scripts/drive-runs.js`) and update its entry.

## Coordinate System
- Origin `(0, 0)` is fixed at `lat: 49.719238, lon: 19.175363` (stored in `src/world/osmZarzecze.json` → `origin`). **Never change the origin** when expanding the map, or hand-placed landmarks/piers/assets will shift.
- `+X` = east (toward Jezioro Żywieckie), `+Z` = south (toward Żywiec / Pietrzykowice), `+Y` = metres above lake water level (`lakeElevM ≈ 336.63 m` ASL).
- Playable area = the basin rectangle (`WORLD_BOUNDS`): `X: [-1250, 4750]`, `Z: [-3550, 3150]` (full Jezioro Żywieckie basin: Zarzecze, Tresna & Zapora w Tresnej, Oczków, Zadziele, Żywiec, Pietrzykowice) **plus the Przegibek corridor**: `CORRIDOR_HALF_WIDTH` (150 m) either side of the road from Zapora w Tresnej (`x ≈ 2468, z ≈ -2984`) up to Przełęcz Przegibek (`x ≈ -3288, z ≈ -8215`, ~663 m ASL ≈ +327 m). Clamp every mover with `clampToPlayableArea()` from `mapData.ts`, never with `WORLD_BOUNDS` alone.
- `Y` is not clamped at 0: below Zapora w Tresnej (`isBelowDam()`, north of `damLineZ(x)`) the Soła valley lies lower than Jezioro Żywieckie, and Jezioro Międzybrodzkie has its own water level `LOWER_LAKE_LEVEL` (≈ -32 m). Use `getWaterFloorY(x, z, depth)` for "float at the water surface" logic and `isPointInLake()` for "in water" (it covers both lakes).
- High-detail Zarzecze core (`TERRAIN_SIZE`): `2400 × 2400` m (`[-1200, 1200]`), `TERRAIN_SEGMENTS: 480` (**5 m cell size**), with chunked streaming (`CHUNK_SIZE = 800 m`) across the wider lake basin.

## Chunked Streaming, Lake Basin & Rivers Architecture
- **`src/world/WorldStreamer.ts`**: divides the basin into `800 m × 800 m` tiles. Near tiles (`dist ≤ 1`) build 5 m high-LOD terrain (`160×160`); mid (`dist = 2`) use `32×32`; far (`dist = 3..5`) use `16×16`. Outer-basin roads, lakeside buildings, bridges, and procedural trees are lazy-loaded on demand from `public/chunks/c_{cx}_{cz}.json` and disposed when the player moves > 2 chunks away.
- **`src/world/roadNetwork.ts`**: one asphalt builder for the core (`RoadBuilder.ts`) and every streamed chunk. Junctions are single polygons with kerb fillets, ribbons are trimmed to them, and one shader reads the `roadMark` vertex attribute (markings, wear, give-way lines). The streamed roads are laid out once as a single network (`basinRoadNetwork()`, from `basinRoadIndex.json`, so junctions between ways stored in different chunks exist), and each chunk draws its own ribbons plus every junction they meet. Junction polygons are registered with `registerJunctionArea()`. `isOnJunctionArea()` (movers' on-road tests, villagers, trees) and `clearanceAt()` (sign posts) read them. Re-run `node scripts/build-road-index.mjs` after changing chunk roads.
- **`src/world/RiverAndBridgeBuilder.ts`**: renders the **Żylica**, **Kalonka**, and **Soła** rivers (carved into terrain via `riverCarveDepth()` in `mapData.ts`), road & railroad bridges (with drivable deck elevation via `getBridgeDeckHeight()`), and **Zapora w Tresnej**.
- **`src/world/lakeBasinMeta.json` & `src/world/basinElevation.json`**: generated by `scripts/fetch-basin-osm.mjs` and `scripts/fetch-basin-elevation.mjs`. `elevation.ts` blends high-res `zarzeczeElevation.json` (`[-1200, 1200]`) seamlessly into `basinElevation.json` (`[-5000, 5200] × [-10514, 3600]`, ~155 m cells, the original basin lattice extended north and west), which the 25 m Przegibek corridor DEM refines along the route.

## Przegibek Corridor (Zapora w Tresnej → Przełęcz Przegibek)
- Real OSM route (shortest path over secondary/tertiary ways, ~12.2 km): DW 948 / ul. Żywiecka over the dam crest and north along the Soła and Jezioro Międzybrodzkie, then ul. Bielska west and up the hairpins to the pass. It ends at the pass; the descent to Bielsko-Biała is not built. Outside the basin rectangle only this road and buildings within 85 m of it are streamed (chunk files as usual, road pieces ≤ ~320 m split on straights).
- **Pipeline** (run in this order): `node scripts/fetch-basin-osm.mjs` (step 6b writes `lakeBasinMeta.json → przegibek { route, summit, lowerLakePolygon }`, the Soła below the dam and the corridor chunks), then `node scripts/fetch-basin-elevation.mjs` (writes `basinElevation.json` and `src/world/przegibekElevation.json`: 25 m corridor DEM within 360 m of the route, the smoothed route height profile every 10 m, and the Jezioro Międzybrodzkie level). If the route changes, re-run the elevation script: the profile is indexed by arc length along `przegibek.route`.
- **Road bed** (`src/world/przegibekCorridor.ts`): `computeTerrainHeight()` grades the terrain around the route — exactly the profile height within 8 m of the centreline (level across the carriageway), easing back to the natural ground over 30 m; hairpin legs that come close ramp from one leg's height to the other's. The profile gets its final constraints at load (`initRoadBedProfile`): level dam crest (≥ 6 m), ≥ 3.5 m above Jezioro Międzybrodzkie, grade ≤ 11 %. Draped roads, cars, trees and houses all follow it automatically.
- **Water**: the Jezioro Żywieckie plane in `buildLakeAndMarina()` is trimmed at the dam's downstream face (`damLineZ`); `PrzegibekScenery.ts` adds Jezioro Międzybrodzkie's own water surface and the summit turnaround (pass sign, trail signpost, benches, timber barrier). `RiverAndBridgeBuilder.buildTresnaDam()` builds the dam body under the crest road.
- Streamed terrain tiles cover `TERRAIN_TILE_BOUNDS` (`X: [-5000, 5150]`, `Z: [-10400, 3550]`), so the mountains around the corridor exist; content chunks still exist only where there is data.

---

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

### 3. Regenerate Real DEM Elevation (`src/world/zarzeczeElevation.json`)
- In `scripts/fetch-elevation.mjs`, set `MIN = -TERRAIN_SIZE / 2`, `MAX = TERRAIN_SIZE / 2`, and `SIZE` so cell spacing stays around ~40 m (e.g., `Math.round(TERRAIN_SIZE / 42) + 1`).
- Run:
  ```bash
  node scripts/fetch-elevation.mjs
  ```
- Verify `lakeElevM` stays ~`336.6 m` and there are no `NaN` values in `heights`.

### 4. Rebake Landcover, Tint Textures & Tree Positions
- `public/textures/zarzecze-landcover.png` (`1024×1024`, R = field, G = woodland, B = built-up), `public/textures/zarzecze-tint.png` (`256×256`) and `src/world/zarzeczeTrees.json` cover `[-TERRAIN_SIZE/2, +TERRAIN_SIZE/2]` and come from GUGiK LiDAR + orthophoto (see "LiDAR & orthophoto bake" above).
- Update `TERRAIN_HALF` in `scripts/bake-lidar.mjs` and `CORE_RECT` in `scripts/fetch-lidar.mjs`, then run `node scripts/fetch-lidar.mjs --basin && node scripts/bake-lidar.mjs`. (`scripts/expand-terrain-assets.py` is the old orthophoto-only expansion and would overwrite the baked maps with stretched, partly synthetic ones: do not run it.)

### 5. Update Runtime Bounds & World Meshes
Update these constants to match the new bounds and `TERRAIN_SIZE`:
1. **`src/world/mapData.ts`**
   - `WORLD_BOUNDS` (`minX`, `maxX`, `minZ`, `maxZ`) — the basin rectangle used by `clampToPlayableArea()` (car, bikes, walker), boat clamping and tree collider filtering; also `BASIN_BOUNDS` in `scripts/fetch-basin-osm.mjs`.
   - `TERRAIN_TILE_BOUNDS` — the rectangle `WorldStreamer.ts` builds terrain tiles in (keep it ≥ ~1.2 km beyond anything drivable, and inside the `basinElevation.json` extent).
   - `SD_MIN_Z` / `SD_MAX_Z` — set to at least `±(TERRAIN_SIZE / 2 + 80)` so the shoreline signed-distance grid covers the entire terrain.
   - `TERRAIN_SIZE` and `TERRAIN_SEGMENTS` (`TERRAIN_SIZE / 5`).
2. **`src/world/ZarzeczeWorld.ts`**
   - `buildLakeAndMarina()` — ensure `waterW`, `waterD`, and `waterMesh.position.x` cover the full eastern and north/south span of the terrain (`z` at least `±(TERRAIN_SIZE / 2 + 100)`).
3. **`src/hud/HudManager.ts`**
   - `drawRadar()` — update `firstZ`, `lastZ`, and the eastern fill coordinate (`1400 * scale`) of the Jezioro Żywieckie polygon so the lake never clips on the minimap.
4. **Auto-adapting modules (no manual changes usually needed)**
   - `src/world/TerrainMaterial.ts` and `src/world/Vegetation.ts` read `TERRAIN_SIZE` and `TERRAIN_SEGMENTS` dynamically.
   - `src/world/RoadBuilder.ts`, `src/world/RailroadBuilder.ts`, and `src/world/BuildingBuilder.ts` build directly from `osmZarzecze.json`.

### 6. Verify
- Run `npm run build` (`tsc && vite build`) and confirm zero errors.
- Spot-check new streets, railways, level crossings, shoreline bounds, and elevation values in `osmZarzecze.json` and `zarzeczeElevation.json`.
