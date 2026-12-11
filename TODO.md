# Vice Village: open work

Last updated: 2026-12-11, checked against `main` at `384c978`.

How the work runs: each feature is built by an agent in its own git worktree (under `~/worktrees`). When it reports, its work is checked (`npm run build`, `npm run shot`, `node scripts/road-check.mjs`, `__vv.treeCheck()`, before/after captures in `artifacts/<task>/`), squash-merged into `main`, and the worktree and branch are removed. Long agents are rotated: WIP commit plus `artifacts/<task>/HANDOFF.md`, then a fresh agent continues. Binding rules: `AGENTS.md` (World Consistency rules 1–7, especially **rule 6: no quality difference between the Zarzecze core and the rest of the map**).

Setup on a new machine: `git clone https://github.com/psmyrdek/vice-village && cd vice-village && npm install`. `data-raw/` (377 MB, gitignored: LiDAR tiles, relief, furniture and Overpass caches) is needed only to re-run the bake / fetch scripts; copy it with `rsync -a <machine>:~/dev/vice-village/data-raw/ data-raw/`. The Mac Studio (`ssh 100.82.247.31`) has the clone at `~/dev/vice-village`.

## Open, sorted by impact

### 1. Bugs a player meets in normal play

- [ ] **Villagers**:
  - changing the time on the spot keeps the day crowd (15 at night against 6 wanted, still 14 after 600 frames): surplus villagers only leave when far away or behind the camera (`Villagers.ts` ~927–934);
  - they can clip through fences when leaving a spot (`leaveSpot()` sideways path is never tested against colliders; `avoid()` only looks ahead);
  - chatting groups of one (Żywiec Sienkiewicza: 3 of 3 groups; Pietrzykowice 3 of 7): `trySpawnAtSpot` stops at the crowd target or skips blocked members.
- [ ] **NPC cars float over twisted road beds** at junction mouths: Tresna ul. Żywiecka 0.35 m at (2708,-2610), ul. Nad Jeziorem 0.125 m at (2195,-2292); also ul. Piękna 0.135 m at (-2174,-8360) and ul. Plażowa 0.155 m at (2241,-2132); core stays at 0.03–0.04 m. The player's car stands on the same ground. Same root as the road-bed items in 2 (`roadGrading.ts`). Sweep: `artifacts/life-map-wide/scripts/wheel-gap-sweep.js`.
- [ ] **Thin green lines across the asphalt** at core ul. Plażowa (450,35), the ul. Beskidzka junction (0,30) and ul. Bielska (1235,-7561). (The Tresna stripe is gone.)
- [ ] **MTB szus at night in a storm** got stuck twice about 4 m before the finish (774 of 778 m, ~10 s, 2 autopilot unsticks); 73 s against 55.4 s in the clear. agrafki in the same conditions and szus on the road bike finish cleanly.

### 2. Visible quality and polish

- [ ] **Road surface** (road-check on 3d4d466): 30 crossfall places over 4 % (14 over 7 %, worst 17.5 %, e.g. ul. Spacerowa 2809,-4587); 326 height steps (was 348); 56 junctions without a kerb fillet and 33 kerb kinks; core roads and streamed roads are two networks (`coreRoadNetwork()` / `basinRoadNetwork()`) and share no junction where they meet.
- [ ] **Pavements**: 23 places where two overlapping pavements disagree with the movers (`pavementMoverMismatch`, was 18); `pavementCrossfall` 747, `pavementCrossSlope` 20 (worst 64 % at 2704,-2600); pavements climb with steep ground beside them (no retaining edge); ramped ends show 10–15 cm against grass; streamed roads sit 4 cm higher than core roads (`STREAMED_ROAD_LIFT`, `WorldStreamer.ts:107`).
- [ ] **Walkers beside the pavement**: ~5 % of walkers are within 4 m of kostka but off it (median 1.8 m): the walking line `halfW+1.3` and a whole-segment "paved" flag don't follow the kerb-level pavements. (The low Beskidzka share, 201 of 359, is mostly side streets without kostka.)
- [ ] **Rail**: movers ride through the ballast 16–30 cm low (only the train reads `getRailBedHeight()`); the level-crossing panel isn't widened for the pavement (`railLine.ts:234`); rail bridges can't be walked on (`getBridgeDeckHeight()` returns null for them).
- [ ] **Houses on uneven ground**: 191 houses with > 1 m ground spread near carriageways; houses on the Przegibek bed's cut / fill (e.g. -2310,-8625). Not re-measured; nothing that builds them changed since `cae9c61`.
- [ ] **LiDAR building looks**: roofs come out purplish where real roofs are dark red (`roofTintFor`, orthophoto colour cast); wall tint comes from an archetype palette, not from data.
- [ ] **Splitter islands**: noses are pointed, no bollards or C-9 signs; the HUD probably says "kostka" on grass islands (their raised strips aren't marked soft, `roadIslands.ts` ~313).
- [ ] **Krakowska bridge deck** is widened by twice its bend and runs straight instead of following it (`bridgeBend()` in `mapData.ts`).
- [ ] **Tresna**: the stilling basin below the dam should be water at -21.5 m (dry today; needs a second water level in `isPointInLake` / `getWaterFloorY`); the tower on the upstream face uses the generic house style; the Żywiec loop roads have small smoothing kinks (left alone to keep the `zywiec` medal).
- [ ] **Under the Pietrzykowice viaduct** (ul. Łączki, 641,3096): the viaduct's piers aren't solid, and lamps and posts are skipped for the 12 m under the deck (furniture still treats the deck's outline as deck); `Runs.ts` and the route surface label do too (no route passes under one). A debug placement or jump there heading along the viaduct lands on the deck.
- [ ] **Bloom has no NaN guard**: one NaN pixel from any shader blacks out the screen (`__vv.nanCheck()` and road-check `badNormals` catch the known cause; a guard costs a full-screen pass). `nanCheck` hasn't been swept over the whole map.
- [ ] **Late texture uploads after a jump**: content streamed after the reveal (a chunk beyond the hold's 900 m, a grass window rebuilt ~2 s after arrival) uploads in drawn frames inside its job; GPU cost not measured. The 100 ms frame at (1644,-1624) did not reproduce as a texture problem.
- [ ] **Phone jumps, unverified**: the 0.25 s fade-back of the touch controls on a real device / WebKit; the frost at dusk in rain.
- [ ] **Villagers make no sounds** (`src/audio/` has only AudioManager and CarAudio).

### 3. Data, design and tooling notes

- [ ] Chunk builds: in play they are sliced (no frame with > 19 ms of chunk JS while driving), but one 53 ms chunk slice was logged during a debug teleport; whole-chunk cost (`__vv.chunkCost`) Żywiec 38–65 ms, others 7–26 ms. Re-check with a `--hitches` drive on an idle machine.
- [ ] The timed-runs autopilot never overtakes (`pilotInput` in `DebugApi.ts`), so a slow NPC car can cost a car run tens of seconds when measuring medals.
- [ ] szus and agrafki average 18.6 / 18.3 %, just over the 10–18 % band (design choice: downhill and technical lines); agrafki has one hairpin plus S-bends (the face is ~50 m high).
- [ ] 238 OSM crossings sit on streets the game doesn't have.
- [ ] Międzybrodzie Kobiernickie isn't in the data (no locality, no town sign, not reached).
- [ ] Żywiec centre (cathedral, castle) lies about 3.4 km south, outside the playable area (`WORLD_BOUNDS.maxZ` 3150).
- [ ] Big untagged buildings (≥ 420 m², deep or low) are classified as halls (`classifyBuilding`).

## Done (merged into main)

- `384c978` **Movers under a viaduct** stand on the ground (the 6.8 m NPC car at ul. Łączki): height queries take the mover's level, bridge rails pass movers beneath. `artifacts/npc-car-floating/`
- `2944165` **Jump texture warm-up**: no texture uploaded by a draw in a visible frame over nine jumps (desktop 38 → 0, mobile 29 → 0), `warmScene()`, named uploads in hitch records. `artifacts/jump-texture-warm/`
- `62f9277` **Phone map jumps**: pale frost at night, ring only on the desktop flight, no dead touch controls during a jump. `artifacts/phone-jumps/`
- `97e032a` **Black block below the dam**: zero normals on asphalt (NaN through bloom), `__vv.nanCheck()`, road-check `badNormals` 585 → 0. `artifacts/dam-black-rect/`
- `4a0c43e` **Life map-wide**: map-wide traffic (`trafficNetwork.ts`, one-way flow, zebras, rail gates, four-wheel pose), villagers without core limits, lake and sky life at the real places. `artifacts/life-map-wide/`
- `1deaf63` **MTB trails downhill**: four new fall-line trails, new medals, `__vv.trailStats()`, no trees left on roads and trails at forest-unit edges. `artifacts/mtb-downhill/`
- `21a7bb6` **Lighter grass**: grass triangles in a meadow desktop 1.64 → 0.93 M, mobile 0.42 → 0.21 M. `artifacts/lighter-grass/`
- `08dec58` **Tree crowns**: no floating crowns (core 2432 → 0), `__vv.treeCheck()`. `artifacts/tree-crowns/`
- `cae9c61` **Real relief, forest and graded roads**: GUGiK NMT everywhere, height fog, real-relief horizon, `ForestStreamer`, graded road beds. `artifacts/real-relief/`
- `302fa7e` **Kerb levels**: kerbs on the drawn asphalt edge, pavements 12 cm above the road. `artifacts/kerb-levels/`
- `5c32a43` **Road surface engine**: one non-overlapping surface per chunk, one-way carriageway pairs, splitter islands, `road-check.mjs`. `artifacts/split-carriageways/`
- `b956363` **Streets and roadside furniture**: pavements, lamps, crossings, bus stops, town signs, delineators, guardrails map-wide. `artifacts/streets-furniture/`
- `adfdf60` **Settlements and buildings**: real sizes, 7 archetypes, corridor side streets, POIs, localities.
- `df65f23` **Railway line 139**: track, overhead line, Pietrzykowice halt, crossings, timetabled train.
- `b18d655` **Zapora w Tresnej** on real LiDAR ground. `artifacts/fix-tresna-dam/`
- `a887eb9` **Streaming scheduler and masked teleports**. `artifacts/smart-streaming/`
- `6944d59` **Seamless road junctions**. `artifacts/road-junctions/`
- `8a51acf` **LiDAR buildings, core trees and ground maps**. `artifacts/lidar-world/`
- `8fc2eaf` **Feature switches and hitch telemetry**. `artifacts/feature-switches/`
- `19294c0`, `4577168` **Villagers on foot**. `artifacts/village-life/`
- `d4fe009`, `3fafedf`, `b7f983d` AGENTS.md rule 6: same quality across the whole map.

## Useful pointers

- Parallel agents share one git stash across worktrees: tell them not to use `git stash` (two swapped their changes that way on 2026-12-11).
- Debug and screenshots: `npm run shot -- --help`, `__vv.nanCheck()`, `__vv.state()`, `__vv.features()`, `__vv.hitches()`, `__vv.stream()`, `__vv.jump()`, `__vv.villagers()`, `__vv.traffic()`, `__vv.colliders()`, `__vv.chunkCost()`, `__vv.tileCost()`, `__vv.trailStats()`.
- Hitch records: `.vv-debug/hitches/` (gitignored).
- Research notes on "Sete Colinas" (the GTA-style Lisbon game this round was inspired by): <https://gtalisbon.vercel.app>, and the open-source VILA <https://github.com/DiogoSalvador09/vilagta>.
