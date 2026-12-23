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

## Debugging & Screenshots (use this, do not write your own harness)

`window.__vv` (`src/debug/DebugApi.ts`) puts the game in a known state and reads it back; `npm run shot` (`scripts/shot.mjs`, `--help` lists every option) drives it in headless Chrome and prints the state, page errors and a URL that reopens the view. Do not write a new puppeteer script, add a `?something` debug parameter, or poke private game fields from the console: if the API lacks something, add it to `DebugApi.ts` (and `createDebugHost()` in `src/main.ts`) so the next agent has it too.

```bash
npm run shot -- artifacts/<task>/after-road.png --pos -418,700 --snap --time 15.3 --weather clear --no-ui
npm run shot -- artifacts/<task>/ --scenes artifacts/<task>/scenes.json --mobile
```

- **What must always hold**:
  - Feature switches (`src/debug/features.ts`) are debug tools, never a quality tier. A new system with a real per-frame or draw cost gets one.
  - Quality tiers (`src/quality.ts`) change how much is drawn, never what exists or how it behaves. A desktop GPU hides phone costs: compare triangles and draw calls, not fps.
  - New lazily built scenery is a StreamScheduler job, never a synchronous build on first sight. Anything that starts hidden must be warm before play (shaders through `prewarmLightShaderVariants()` and the stand-ins of `src/world/shaderWarm.ts`, textures through `src/world/textureWarm.ts`), or its first draw is a frozen frame. Look for such freezes with `npm run shot -- --cold-shaders`: on a second run the shader caches hide them.
  - The number of lights in the scene never changes in play: switch a light by intensity, never by `visible` or by adding it (`src/world/idleLights.ts`), or every lit shader is rebuilt.
  - The sun's two shadow maps are blended into one shadow in `src/world/shadowCascades.ts`.
  - Static scenery is frozen (`src/world/sceneGraph.ts`): `__vv.frozen().drift` must be empty.
  - `__vv.nanCheck()` must return `{ pixels: 0, badNormals: 0 }`; one NaN pixel lets the bloom smear a black block over the screen.
  - No tree may float: `__vv.treeCheck(0, 0, 1700)`.
  - Do not wrap game code in `try/catch` to hide errors; after changing the frame loop or the renderer, check the crash dialog with `__vv.crash()`.
- **Rules for captures**: the world streams around the mover, not the camera, so set `pos` near what a fixed `cam` looks at. Pin `time` and `weather` in every comparison shot, and take before and after with the same scene, `--viewport` and `--dpr` (keep them in a `scenes.json` next to the images). Take the "before" shots first, at the start of the task before changing any code, with the `scenes.json` you will reuse for "after"; or take them at any time from the deployed game with `--live` (GitHub Pages, built from `main`). No second checkout or git juggling either way. NPC traffic and aircraft are not frozen, so they differ between runs. Use `state()` and `--eval` for assertions (`--state` writes them next to the PNG) instead of judging by eye alone, and treat anything listed under "problem(s) reported by the page" as a finding.

## Pull Requests & Changelog
- **Attach screenshots to every PR that has them**: if the task produced screenshots along the way (headless-Chrome or live captures verifying a visual change, before/after, layout or artifact checks), attach them to the PR when opening it — embed them in the description or add a comment; `gh pr create` / `gh pr comment` upload local image paths referenced in the markdown body. Commit verification captures to `artifacts/<task>/` (like `artifacts/mobile-ux/`) with a short README naming each file, and take before/after with identical framing (same viewport, DPR, game state) so they compare directly. A PR with no screenshots for the task needs none.
- **Versioned changelog (`public/changelog.json`)**: shown on desktop under the `Trening` button (`src/hud/ChangelogHud.ts`, lazy-loaded via `fetch(assetUrl('changelog.json'))` on first open — never imported into the bundle, hidden on `.touch-ui`).
  - **No dates** — group strictly **per version** (`[{ "version": "v119", "items": ["..."] }]`, newest first), written in concise, player-facing Polish.
  - **Manual updates only (no automation)**: add or update entries in `public/changelog.json` manually when committing notable user-facing changes or opening a PR; do not add git hooks, CI scripts, or auto-generators for it.

## Coordinate System
- Origin `(0, 0)`: `origin` in `src/world/osmZarzecze.json`. **Never change it**, or every hand-placed landmark shifts. `+X` east, `+Z` south, `+Y` metres above the Jezioro Żywieckie water level.
- Bounds and sizes: `WORLD_BOUNDS` and `TERRAIN_TILE_BOUNDS` live in `src/world/worldBounds.json` (single source of truth read by `src/world/mapData.ts`, `scripts/fetch-relief.mjs`, `scripts/bake-relief.mjs` and `scripts/bake-basin-trees.mjs`); `TERRAIN_SIZE`, `TERRAIN_SEGMENTS`, `CHUNK_SIZE` are in `src/world/mapData.ts`; road corridors in `src/world/corridors.ts` and `src/world/przegibekCorridor.ts`.
- Clamp movers with `clampToPlayableArea()` (never `WORLD_BOUNDS` alone: it leaves out the road corridors).
- `Y` can be below 0 (the valley below the dam, `isBelowDam()`): use `getWaterFloorY()` to float and `isPointInLake()` for "in water"; both cover both lakes.

## World architecture (entry points)
Each file's header explains how it works and holds its numbers.
- Streaming: `src/world/WorldStreamer.ts` (800 m terrain tiles and outer-basin chunks from `public/chunks/`), `src/world/StreamScheduler.ts` (every lazy build is a sliced job), `src/world/ForestStreamer.ts` (trees outside the core).
- Ground: `src/world/terrainData.ts` (ground data from `public/terrain/`), `src/world/elevation.ts` (how the 5 m and 25 m NMT grids blend), `src/world/roadGrading.ts` (road beds), `src/world/basinLandcover.ts` (field / woodland / built-up map).
- Roads and streets: `src/world/roadNetwork.ts` (one asphalt builder for the core and every chunk), `src/world/StreetFurniture.ts` (kerbs, pavements, lamps, crossings, stops, signs), `src/world/RiverAndBridgeBuilder.ts` (rivers, bridges, the dam body), `src/world/trafficNetwork.ts` (drivable NPC graph; reads explicit OSM `rank`, `oneway` and `expressway` flags from `basinRoadIndex.json`, written by `scripts/build-road-index.mjs`).
- Loading screen: `#loading-screen` in `index.html` and `style.css`, fed by `boot()` in `src/main.ts`. The world build blocks the main thread, so whatever moves there is a CSS animation of `transform` or `opacity` only. The views are game captures in `public/loading/` (wide, and `-tall` for phones held upright), taken with `artifacts/loading-rings/scenes-*.json`.
- Full map & relocations: `src/hud/FullMapModal.ts` (full-size interactive map modal, pan/zoom/pinch, quick-location pills and teleport confirmation, delegated from `src/hud/HudManager.ts`); `src/Relocator.ts` (cover frost, desktop flight, world-streaming hold, GPU scene warm, reveal descent and touchdown ring, delegated from `src/main.ts`).
- MTB parks & trails: `scripts/build-mtb-trails.mjs` is the single source of truth for parks (`Gibki Park`, `Elektropark`) and trails; it writes `parks` and `trails` into `src/world/mtbTrails.json`, read by `src/world/mtbTrails.ts`, `src/world/MtbTrailsBuilder.ts` and `src/world/Runs.ts` (which auto-generates a timed run for every trail).
- Shore of Zarzecze: the wał (`zarzeczeEmbankment.ts`, drawn by `EmbankmentBuilder.ts`) replaces the LiDAR ground's own smeared copy of it (`embankmentGround()`); run `npm run test:shore` after changing the core's ground, the wał or roads by the lake. The Tawerna's terrace is `tavernTerrace.ts`, the match on its screen `matchScreen.ts` (`__vv.matchGoal()` scores); sitting down to watch it is the `watch` interaction in `src/main.ts`.
- Arcade match (F on foot at the football pitch): `src/match/MatchSim.ts` (rules and AI, fixed 60 Hz step from a seed, no three.js), `teams.ts` (the opponents and their source), `kits.ts`, `MatchView.ts` (drawing), `ArcadeMatch.ts` (camera, stepping), `src/hud/MatchHud.ts` (board, touch controls). `beginMatch()` / `endMatch()` in `src/main.ts` change and restore everything else (mover, parked vehicles, villagers, floodlights); every way out of a match goes through `endMatch()`. `npm run test:match` plays whole matches in node: run it after changing anything in `src/match/`. `__vv.match({ opponent, seed, half, clock, score })` starts one, `__vv.match()` reads it, feature switch `match`. Keyboard: left hand WASD + Shift, right hand J pass / tackle, K shot, L change of man (E, Space, Q do the same); the keys stay on screen through the match (`.mh-keys`), touch screens have buttons.
- Wheels and feet on the ground: `src/vehicle/groundHold.ts` (`holdAboveGround()` is the last step of every land vehicle's height and tilt; each wheel asks for its own surface). Easing and springs may lift or lower the body, never put a tyre in the ground: `npm run test:physics` fails if one is. A bike's frame is set on its wheels by `standOnWheels()` in `Bicycle.ts`.
- How the car and the bikes handle: `src/vehicle/carTyres.ts` is the Skyline on two axles (slip angles, load shift, friction circle, 4WD, ABS, stability control, the drift assist), fed by `CarPhysics.ts`; a bike turns only by the lean that balances the bend, up to `cornerGrip` (`BikePhysics.ts`). The car has three ways of driving (`CAR_FEELS`): `?drive=1` arcade (also without the parameter), `2` in between, `3` simulator; `DRIVE=3 npm run test:physics` checks one. Grip goes through one number per vehicle (surface × weather), so braking and cornering agree. `npm run test:handling` after changing either (`-- --print` for the figures only), then `test:physics` and `test:trainer`; what it does to the medals: drive the Odcinki again.
- Sound of the player's car: `src/audio/rb26/EngineSim.ts` computes the RB26 sample by sample (cylinders, manifolds, turbos, pipe; no recordings, no Web Audio), `engineWorklet.ts` runs it on the audio thread, `src/audio/CarAudio.ts` feeds it the car's state and mixes it for the seat and the outside. `npm run test:engine` after changing it (`-- out.wav` writes a test drive to listen to); `__vv.listen(4)` records what the running game plays.
- Camera: `updateCamera()` in `src/main.ts` places it, `src/camera/CameraLook.ts` adds the player's own turn (right mouse button, a finger on the view), `src/camera/CameraCollision.ts` keeps it out of walls.
- What F does on foot (getting in, the bench, the match, the hoops): one entry each in `footActions` (`src/main.ts`, rules in `src/FootActions.ts`). Whatever moves the player ends a running one through `footActions.endAll()`.
- Cyclists in the traffic: cars with a `rider` in `src/world/TrafficSystem.ts` (same lanes, junctions, zebras and colliders, their own pool; how many and where: `ridersWanted()`), drawn by `CyclistModel.ts`, which bakes the player's own road bike and rider (`bakeSource()`): a change to either shows on both. Switch: `cyclists`. `artifacts/cyclists/scripts/watch.mjs` after changing how cars pass.
- Vehicles nobody is in: they stay where they were left, also after a reload (`SavedSession.parked`, `parkedPoses()` and `restoreSavedSession()` in `src/main.ts`). `state().vehicles` says where each one is and how far from there its model is drawn (`off`). `npm run test:return` reloads the game in every mover and goes back to the car.
- Vehicles on the maps: every vehicle the player can get into is one entry in `drivables` (`src/main.ts`).
- Buildings and trees: `src/world/BuildingBuilder.ts` (footprints with LiDAR heights, archetypes), `src/world/TreeBuilder.ts`.
- Sky and distance: `src/world/heightFog.ts`, `src/world/DistantRelief.ts` (the real horizon).

## Rules for world code
- The core and the streamed chunks share one builder per kind of thing (roads, street furniture, buildings, trees). Change the shared builder, never a core-only or chunk-only path.
- Whatever a chunk's build registers (raised strips, colliders, guardrails, crossings, lamp spots) is registered under its owner and released when the chunk goes.
- Heights come from the real ground (GUGiK NMT): hand-placed structures (the pitch, the pier, the wał, the marina, bridges) derive their height from the ground under them, never from a hard-coded number.
- Never import a large JSON into the bundle: ground data lives in `public/terrain/` and is loaded by `terrainData.ts`; anything not needed for the first frame is fetched lazily by its own module. Node scripts that bundle `mapData.ts` import `scripts/terrain-data-node.mjs` first.
- Materials get the height fog through `fog: true`; nothing needs a new uniform.
- renderOrder below −25 is reserved for the horizon: no other opaque object may use it.
- After changing roads, run `node scripts/road-check.mjs`; `badNormals` must be 0.

## Baked data: what to re-run
Downloads land in `data-raw/` (gitignored) and skip what is already on disk.

| After changing | Re-run, in this order |
|---|---|
| OSM roads or buildings (`fetch-osm.mjs`, `fetch-basin-osm.mjs`) | `bake-lidar.mjs` (the fetch drops the LiDAR heights from footprints), `fetch-basin-furniture.mjs`, `build-road-index.mjs`, `bake-road-grading.mjs`, `build-run-routes.mjs` |
| The Przegibek route | `bake-relief.mjs` |
| A corridor added or changed (`scripts/corridors-osm.mjs`) | `npm run bake:corridors` (`scripts/bake-corridors.mjs`, pass `--local` to skip network fetches) — runs `fetch-basin-osm.mjs --corridors`, `fetch-relief.mjs sheets landcover`, `fetch-lidar.mjs --corridors --sheets`, `bake-lidar.mjs`, `bake-basin-trees.mjs`, `bake-relief.mjs`, `bake-expressway-nmt.mjs`, `fetch-basin-furniture.mjs --corridors`, `build-road-index.mjs`, `bake-road-grading.mjs`, `build-run-routes.mjs` in order; Overpass/furniture caches auto-invalidate when corridor bboxes change |
| LiDAR tiles (`fetch-lidar.mjs [--basin]`) | `bake-core-nmt.mjs`, `bake-lidar.mjs`, `bake-basin-trees.mjs` |
| Relief data (`fetch-relief.mjs`) | `bake-basin-trees.mjs`, then `bake-relief.mjs` |
| Ground data, bridges, level crossings or the Przegibek bed | `bake-road-grading.mjs` |
| Anything a timed run's route crosses | drive the changed Odcinki again (Odcinki (timed runs)) |

## Odcinki (timed runs)
- The timed runs (`RUNS` in `src/world/Runs.ts`, the Odcinki tab under Zawody) run on fixed routes in `src/world/runRoutes.json`, written by `node scripts/build-run-routes.mjs` from the road data, the Przegibek route, the pier and the lake. Re-run it after changing roads, the shoreline or the pier: a route whose polyline changes gets a new revision, and saved best times for that run only are dropped. Medal times come from autopilot drives recorded in `MEASURED` in that script; drive a changed route again (`artifacts/round-4/scripts/drive-runs.js`) and update its entry.

## Turbo trainer (desktop only)
- `src/trainer/protocol.ts` is the Bluetooth messages as bytes (FTMS, Cycling Power, Wahoo's own control), `BluetoothTrainer.ts` the link: pairing on a click, live watts and cadence, the slope sent back, a dropped link restored. `HeartRateMonitor.ts` is a strap, watch or band on the standard Heart Rate profile (0x180D), paired on its own in the same panel and recorded with the ride. `src/hud/TrainerHud.ts` is the button, the panel, the bike computer's watts and the exit buttons; hidden and off under `.touch-ui`.
- While a trainer is paired and the player is on a bike (`onTrainer` in `main.ts`), `readTrainerInput()` replaces the keyboard: the rider's watts go into `BikeInput.power` (W/kg, in place of the game's own) and `RideGuide` (`src/vehicle/RideGuide.ts`) steers and brakes. The bike stays on `BikePhysics`. Off every path the rider steers with A / D.
- `src/world/rideNetwork.ts` is what the guide follows: the traffic graph's roads cut to the playable area, plus the MTB trails (MTB only, downhill), joined to the roads. A rondo counts as one junction. A new kind of rideable path goes in there.
- `src/trainer/RideRecorder.ts` records every ride (a sample a second on its own timer, written to IndexedDB `vv.rides` every 5 s), `src/trainer/fit.ts` writes it as a FIT activity for Strava. `sub_sport` must stay virtual_activity: the rides follow real roads and must not land on their leaderboards. Strava still matches them to its separate virtual segments ("Segment wyścigu wirtualnego"), ranked among virtual rides only: that is not a bug. Distance is what was ridden (`roll()`), never the gap between positions: jumps are not riding. `__vv.trainer().rides` lists them.
- `npm run test:trainer` after changing any of these, roads or trails. In the browser `__vv.trainer({ watts: 220, cadence: 90 })` pedals without a trainer, `__vv.trainer({ choose: 0 })` picks an exit, `__vv.trainer(null)` ends it. `artifacts/bluetooth-trainer/scripts/` has a fake KICKR behind `navigator.bluetooth` for the real pairing path.

## Head unit on the bars
- `src/vehicle/BikeComputer.ts` draws the screen on both bikes (view from the saddle only, 15 times a second; asleep otherwise), `rideProfile.ts` the road's profile behind and ahead. Ahead follows the trainer's `RideGuide`, else a second one that only tracks the path (`track()`). `roadCockpit.ts` is the road bike's bar, hoods and levers, and the gloves.

## School ground & Rzuty do kosza
- `src/world/schoolGround.ts` is the shape of the school's courts, track, sprint straight and playground in Zarzecze (measured on the orthophoto) and the planes `computeTerrainHeight()` levels under them; `SchoolGroundBuilder.ts` draws it. Every mover stands on it through `schoolSurfaceLift()` in `pavementLift()`.
- `src/world/hoopShot.ts` is the round's rules and the ball's flight (no three.js), `HoopGame.ts` shows a round, `src/hud/HoopHud.ts` its bars. `npm run test:hoops` after changing spots, sweep speed, spreads or the flight. `main.ts` calls `hoops.abort()` wherever the player is taken elsewhere (`setMode`, `relocate`, the debug teleport): anything new that moves the walker must too. `__vv.hoops({ start: 0, shoot: [0, 0] })` plays by values; switch: `hoops`; `artifacts/school-court/scripts/play.js` plays with real keys and taps.

## Road corridors: Przegibek, Góra Żar, Przełęcz Kocierska, ul. Żywiecka / S1
- Outside the basin rectangle the playable area is `CORRIDOR_HALF_WIDTH` either side of every route in `src/world/corridors.ts` (Przegibek, plus `corridors` in `lakeBasinMeta.json`). Code that means "any mountain road" or "any corridor" asks that module; `PRZEGIBEK_ROUTE` is for that one road only. Per-corridor overrides (`roadName`, `summitDetail`, `closedToCarsFrom`, arterial `trafficBoost`) live in `CORRIDOR_RULES` in `src/world/corridors.ts`. A corridor with `through` in `corridors-osm.mjs` (ul. Turystyczna / Widokowa, ul. Żywiecka, ul. Górska, Droga ekspresowa S1) meets other roads at both ends and has no `summit`. Only Przegibek has a bed of its own; the others are ordinary chunk roads graded by `roadGrading.ts`, level at the summit (`summitPad()`).
- `src/world/upperReservoir.ts` is the upper reservoir on Żar, a third water body with its own level. `isBelowDam()` is true for everything north of the dam, so it does not say which water a point is in.
- Summit scenery: `ZarScenery.ts`, `KocierzScenery.ts`, shared kit in `summitParts.ts`. Outlines go in `summitFootprints.ts`, which also clears trees and replaces the houses drawn from OSM. Switch: `summits`.
- The road from Zapora w Tresnej up to Przełęcz Przegibek is part of the playable map (`src/world/przegibekCorridor.ts`), held to the same quality as everywhere else (World Consistency, rule 6).
- S1 viaducts & flyovers: `public/terrain/expresswayNmt.json` (`scripts/bake-expressway-nmt.mjs`) holds 5 m NMT residuals along the S1 and measured NMPT deck heights for `FLYOVER_DECKS` (`src/world/mapData.ts`, swept by `buildFlyover()` in `RiverAndBridgeBuilder.ts`). Run `npm run test:flyovers` after changing S1 ways, bridges or road grading. Motorway / `motorway_link` segments carry `noWalk: true` so villagers never spawn or walk on S1. Where a deck really runs on past the end OSM gives it, `DECK_STRETCHES` in `scripts/corridors-osm.mjs` cuts the way there (compare NMPT with NMT along it). A flyover's piers and abutments are solid only for who is under the deck (`topY` on `BRIDGE_BARRIERS`). `artifacts/s1-viaducts/scripts/` drives the car over and under the crossings and samples NPC cars and villagers there (`make-drives.mjs`, then `analyze.mjs`).
- `src/world/tresnaDam.ts` is the dam's shape for every system (water, colliders, trees, villagers, road beds): query it, never model the dam a second time.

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
- `public/textures/zarzecze-landcover.png` (`1024×1024`, R = field, G = woodland, B = built-up), `public/textures/zarzecze-tint.png` (`256×256`) and `public/terrain/zarzeczeTrees.json` cover `[-TERRAIN_SIZE/2, +TERRAIN_SIZE/2]` and come from GUGiK LiDAR + orthophoto (written by `scripts/bake-lidar.mjs`).
- Update `TERRAIN_HALF` in `scripts/bake-lidar.mjs` and `CORE_RECT` in `scripts/fetch-lidar.mjs`, then run `node scripts/fetch-lidar.mjs --basin && node scripts/bake-lidar.mjs`. (`scripts/expand-terrain-assets.py` is the old orthophoto-only expansion and would overwrite the baked maps with stretched, partly synthetic ones: do not run it.)

### 5. Update Runtime Bounds & World Meshes
Update these constants to match the new bounds and `TERRAIN_SIZE`:
1. **`src/world/worldBounds.json` & `src/world/mapData.ts`**
   - Update `world` (`WORLD_BOUNDS`) and `terrainTile` (`TERRAIN_TILE_BOUNDS`, kept ≥ ~1.2 km beyond anything drivable) in `src/world/worldBounds.json` — `mapData.ts`, `fetch-relief.mjs`, `bake-relief.mjs`, and `bake-basin-trees.mjs` all derive their rectangles from it automatically; also update `BASIN_BOUNDS` in `scripts/fetch-basin-osm.mjs` if the basin rectangle itself grew.
   - `coreLakeGrid` / `basinLakeGrid` in `src/world/mapData.ts` (the bounds passed to `buildPolygonDistanceGrid()`): make them cover the whole new terrain, so the shoreline signed distance exists everywhere.
   - `TERRAIN_SIZE` and `TERRAIN_SEGMENTS` (`TERRAIN_SIZE / 5`) in `src/world/mapData.ts`.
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
