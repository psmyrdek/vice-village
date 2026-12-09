# CLAUDE.md — Vice Village (Zarzecze)

Three.js + TypeScript driving/exploration game set in real-world **Zarzecze** along Jezioro Żywieckie.

## UI & Copy Rules
- **Gameplay UI must not narrate implemented features**: do not add extra labels, badges, banners, captions, or toasts just to describe the feature being implemented or repeat what the world or controls already show. A working crossing does not need "Przejazd zamknięty" / "Droga wolna" notices; mobile controls do not need explanatory captions underneath. Add gameplay UI only when explicitly requested or when it conveys information the player cannot otherwise perceive. Keep necessary action names and accessible labels; optional instructions belong in help, not persistent gameplay overlays.
- **No administrative / explanatory geography labels**: never add `powiat`, `województwo`, `gmina`, or similar bureaucratic qualifiers to UI badges, titles, loading screens, HUD text, or in-game signs (e.g. town entry signs should simply read `ZARZECZE`, never `POWIAT ŻYWIECKI` or `WOJ. ŚLĄSKIE`). Keep labels clean, local, and authentic.

## World Consistency (read before adding or changing any feature)

A feature request describes one situation ("smoke from the tyres when drifting"). The game runs it in every situation. Before writing code, work out where and when the new behaviour can trigger, and decide what should happen in each case **as it would in the real world**. Do not ship the requested case alone and leave the rest to whatever the code happens to do.

**1. Ask "would this happen in reality?" for every axis below.** If the answer differs from the requested case, handle it (different effect, weaker effect, or nothing).

| Axis | Cases to walk through | Source of truth |
|---|---|---|
| Surface | asphalt, kostka pavement / kerb, grass and fields, Halny pier, bridge deck, dam crest, shallow water (wading), deep water | `state.isOnRoad`, `getRaisedSurfaceLift()`, `isOnHalnyPier()`, `getBridgeDeckHeight()`, `isPointInLake()`, `state.inWater` |
| Who is moving | car, road bike, MTB, on foot (walk / run / wade / swim), boat | `activeVehicle` in `src/main.ts` |
| Vehicles nobody is in | the parked car, both bikes (racked or left on the stand), the drifting or moored boat | `parked` list passed to `traffic.update()`, `placeParkedBike()`, idle boat update |
| Other actors | NPC traffic, lake life and moored boats, aircraft | `TrafficSystem`, `LakeLife`, `SkyTrafficSystem` |
| Motion state | standing still, reversing, low speed, top speed, sliding, airborne over a speed bump, entering / leaving a vehicle mid-effect | the mover's `CarState` |
| Conditions | day / night, rain, fog, wet grip | `isDark()`, `weather.rainIntensity`, `weather.fogDensity`, `weather.gripFactor` |
| Place | Zarzecze core, streamed outer basin, Przegibek corridor, below the dam (lower water level) | `clampToPlayableArea()`, `isBelowDam()`, `getWaterFloorY()` |

**2. Anything that exists in the world must exist for everyone.** A new solid object, a new mover, or a new state of an existing one has to be visible to every system that could meet it:
- Solid things go into the collider lists every mover uses (`world.getActiveColliders()`, `traffic.getDynamicColliders()`, the boat's circle obstacles), and NPC traffic must stop for or avoid them. A vehicle does not stop being solid when the player gets out of it.
- New ground (a raised strip, a deck, a ramp) must be reported through the shared height queries so cars, bikes, the walker and draped scenery all stand on it, not only the one that was being tested.
- New water or new shoreline must go through `isPointInLake()` / `getWaterFloorY()` so floating, wading, swimming and boat clamping agree.

**3. Effects need a cause that matches the material.** Tyre smoke needs rubber on a hard surface; on grass the tyres throw mud; in water they throw spray or nothing. Sound, particles, marks left on the ground, and HUD labels for the same event must all agree on which case it is. Gate every effect on the same condition, computed once.

**4. Every state you start, you must end.** For anything that switches on (an effect, a pose, a physics mode, a sound loop, a HUD hint), check that it stops correctly when the player changes vehicle, gets out mid-way, drives off the surface it needs, enters water, or the mode is reset (`reset()`, `setMode()`, `parkBikeAtSlot()`).

**5. Changing how a shared thing works changes it for all its users.** Before changing an input mapping, a height query, a collider, a bounds constant or a shared material, find every caller and confirm the change is right for each. Keys in particular are shared across all five movement modes and the help panel (`readInput()` in `src/main.ts`, `#help-grid` in `index.html`).

**6. Report what you decided.** When handing a feature back, list the cases from the table that behave differently from the requested one and what they do, and name any case deliberately left unhandled. A case nobody thought about is a bug the player finds later.

Worked examples of what this rule exists to prevent:
- *Tyre smoke when drifting* was first emitted on any surface, so sliding across a meadow produced rubber smoke. Correct: smoke on asphalt only, mud clods on grass, nothing in water.
- *Getting out of the car* left the parked car out of the traffic's world, so NPC cars drove through it. Correct: every vehicle the player is not in is passed to traffic as an obstacle and stays in the collider lists.
- *Kostka pavements* were added as raised meshes but the walker's height query did not know about them, so the player's feet sank into the pavers. Correct: the builder registers the raised strip (`registerRaisedStrip()`) and the movers read it (`getRaisedSurfaceLift()`: the walker, the bikes and the car all do, and car and bikes count the pavers as a hard surface).

## Performance Guardrails
- **Budget every extra camera and light.** A mirror/reflection is another scene render even at low resolution. Share captures, reuse the main pass's transforms and shadow maps, and restore temporary renderer/visibility state in `finally`. Keep mirrors fluid; reduce resolution or decorative detail before skipping frames. Bound real lights and shadow casters; use batched light pools for distant street lamps. Give mobile DPR, multisampling, bloom and vegetation explicit budgets; avoid multiplying physical-pixel sizes by DPR twice.
- **Inspect imported models before multiplying them.** Count scene nodes, draw calls, triangles and unique buffer bytes before cloning a GLB across traffic. Compact rigid compatible parts once per template; preserve paint isolation, transparent sorting, reflected winding, quantized attributes and animated/skinned parts. Fewer meshes can still mean more geometry memory: measure both.
- **Keep static and moving subtrees separate.** `StaticSceneryGroup` requires immutable descendant transforms/membership after attachment. Keep actors, bobbing boats, camera-following scenery and repositioned lights outside it. Initialize late streamed chunks correctly and dispose only resources the unloaded chunk owns; shared materials/geometries must survive.
- **Keep the animation loop quiet.** Reuse scratch objects, buffers, canvases and textures. Replace DOM text or upload a canvas texture only when its displayed value changes. Bound caches, pools and listeners; end effects and release owned resources when their mode/chunk ends.
- **Optimize rendering without changing the physical world.** Visual LOD/culling must preserve shared collisions, heights, water, parked vehicles and NPC awareness. Fit building colliders to actual solid footprints: a rotated building's broad AABB must not turn its empty corners into invisible walls on a drivable plaza.
- **Verify the layer you changed.** Run the build and relevant regression commands below. Compare runtime traces/visuals in the same scene, camera and conditions before claiming an FPS gain or a leak fix. A build or simulated renderer check does not establish browser performance or visual correctness. Mount essential models before optional cosmetic setup so a failed mirror/effect cannot hide the vehicle.

## Commands
- `npm run dev` — start Vite dev server
- `npm run build` — typecheck (`tsc`) and build production bundle (`vite build`)
- `npm run test:perf` — batching, transforms, mirrors/model loading, render resolution and mobile vegetation budgets
- `npm run test:radio` — cockpit tuner synchronization and radio/light overlay behavior
- `npm run test:sky` — aircraft scheduling and lifecycle regressions
- `npm run test:plaza` — T-REX/OSP forecourt clearance and solid building footprints
- `npm run test:lights` — bounded street lights, ground pools and day/night transitions

## Pull Requests
- **Use the simplest sufficient visual evidence.** Prefer a few comparable screenshots when they clearly show the change. Do not build a video rendering engine, recording pipeline, replay system or gameplay capture tool just to document a PR. Record video only when explicitly requested or when temporal behaviour cannot be demonstrated adequately with screenshots and focused runtime checks; reuse existing capture tools in that case. Screenshot evidence is sufficient for static appearance and layout, but does not establish FPS, timing or collision behaviour.
- **Allow small developer shortcuts for reproducible captures.** You may add an opt-in, dev-only query parameter to spawn directly at the location and state needed for verification (position, heading, movement mode, camera, time or weather). Prefer this over driving through the map or building capture infrastructure. Validate and bound its values, use existing reset/placement/state APIs so physics and parked vehicles remain consistent, keep normal startup unchanged, and document the exact URL/state in `artifacts/<task>/README.md`. Do not add persistent gameplay instructions for the shortcut.
- **Attach screenshots to every PR that has them**: if the task produced screenshots along the way (headless-Chrome or live captures verifying a visual change, before/after, layout or artifact checks), attach them to the PR when opening it — embed them in the description or add a comment; `gh pr create` / `gh pr comment` upload local image paths referenced in the markdown body. Commit verification captures to `artifacts/<task>/` (like `artifacts/mobile-ux/`) with a short README naming each file, and take before/after with identical framing (same viewport, DPR, game state) so they compare directly. A PR with no screenshots for the task needs none.

## Coordinate System
- Origin `(0, 0)` is fixed at `lat: 49.719238, lon: 19.175363` (stored in `src/world/osmZarzecze.json` → `origin`). **Never change the origin** when expanding the map, or hand-placed landmarks/piers/assets will shift.
- `+X` = east (toward Jezioro Żywieckie), `+Z` = south (toward Żywiec / Pietrzykowice), `+Y` = metres above lake water level (`lakeElevM ≈ 336.63 m` ASL).
- Playable area = the basin rectangle (`WORLD_BOUNDS`): `X: [-1250, 4750]`, `Z: [-3550, 3150]` (full Jezioro Żywieckie basin: Zarzecze, Tresna & Zapora w Tresnej, Oczków, Zadziele, Żywiec, Pietrzykowice) **plus the Przegibek corridor**: `CORRIDOR_HALF_WIDTH` (150 m) either side of the road from Zapora w Tresnej (`x ≈ 2468, z ≈ -2984`) up to Przełęcz Przegibek (`x ≈ -3288, z ≈ -8215`, ~663 m ASL ≈ +327 m). Clamp every mover with `clampToPlayableArea()` from `mapData.ts`, never with `WORLD_BOUNDS` alone.
- `Y` is not clamped at 0: below Zapora w Tresnej (`isBelowDam()`, north of `damLineZ(x)`) the Soła valley lies lower than Jezioro Żywieckie, and Jezioro Międzybrodzkie has its own water level `LOWER_LAKE_LEVEL` (≈ -32 m). Use `getWaterFloorY(x, z, depth)` for "float at the water surface" logic and `isPointInLake()` for "in water" (it covers both lakes).
- High-detail Zarzecze core (`TERRAIN_SIZE`): `2400 × 2400` m (`[-1200, 1200]`), `TERRAIN_SEGMENTS: 480` (**5 m cell size**), with chunked streaming (`CHUNK_SIZE = 800 m`) across the wider lake basin.

## Chunked Streaming, Lake Basin & Rivers Architecture
- **`src/world/WorldStreamer.ts`**: divides the basin into `800 m × 800 m` tiles. Near tiles (`dist ≤ 1`) build 5 m high-LOD terrain (`160×160`); mid (`dist = 2`) use `32×32`; far (`dist = 3..5`) use `16×16`. Outer-basin roads, lakeside buildings, bridges, and procedural trees are lazy-loaded on demand from `public/chunks/c_{cx}_{cz}.json` and disposed when the player moves > 2 chunks away.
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

### 4. Expand Landcover, Tint Textures & Tree Positions
- `public/textures/zarzecze-landcover.png` (`1024×1024`, R = field, G = woodland) and `public/textures/zarzecze-tint.png` (`256×256`) map `0..1` across `[-TERRAIN_SIZE/2, +TERRAIN_SIZE/2]`.
- Update `OLD_SIZE` and `NEW_SIZE` in `scripts/expand-terrain-assets.py` (and the outer bounds in `expand_trees()`), then run:
  ```bash
  python3 scripts/expand-terrain-assets.py
  ```
- **Important**: Only run `expand-terrain-assets.py` once per `OLD_SIZE → NEW_SIZE` expansion (running it twice would shrink the inner orthophoto-derived area again).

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
