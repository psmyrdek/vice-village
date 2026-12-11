# Vice Village: work in progress and handoff

Last updated: 2026-12-11. `main` is pushed and live (GitHub Pages) at `fd2e7bf` plus this handoff commit.

How the work runs: each feature is built by an agent in its own git worktree (`.claude/worktrees/agent-*`, gitignored). When it reports, its work is checked (`npm run build`, `npm run shot`, `node scripts/road-check.mjs`, `__vv.treeCheck()`, before/after captures in `artifacts/<task>/`), squash-merged into `main`, and the worktree and branch are removed. Long agents are rotated: WIP commit plus `artifacts/<task>/HANDOFF.md`, then a fresh agent continues. Binding rules: `AGENTS.md` (World Consistency rules 1–7, especially **rule 6: no quality difference between the Zarzecze core and the rest of the map**).

## Machine handoff (2026-12-11): MacBook → Mac Studio

Work moved to the Mac Studio (`ssh 100.82.247.31`), fresh clone at `~/dev/vice-village-studio`. The older clone at `~/dev/vice-village` there (branch `perf/scene-graph-matrices`, 42 uncommitted changes incl. traffic `.glb` models) was left untouched.

To resume on any machine:
1. `git clone https://github.com/psmyrdek/vice-village && cd vice-village && npm install`
2. `data-raw/` (377 MB, gitignored: LiDAR tiles, relief, furniture and Overpass caches) is needed only to re-run the bake / fetch scripts; the game and `npm run shot` work without it. Copy it with `rsync -a <old-machine>:~/dev/vice-village/data-raw/ data-raw/`.
3. Two unfinished packages are on pushed WIP branches. Continue each in its own worktree: `git worktree add ../vv-life wip/life-map-wide`, `git worktree add ../vv-mtb wip/mtb-downhill`, `npm install` in each, then start an agent with the HANDOFF named below. Squash-merge into `main` only after review.

### Open packages

- [ ] **WP-C Life map-wide**: branch `wip/life-map-wide` (`d801423`), main merged up to `fd2e7bf`. Next steps with exact commands: `artifacts/life-map-wide/HANDOFF.md` (Checkpoint 3).
  - Done: map-wide traffic (`trafficNetwork.ts`, rewritten `TrafficSystem.ts`), villagers without core limits, lake and sky life at the real places, `lifePlaces.ts` wired to WP-B POIs and WP-A lamps / bus stops / pavements, cars yield at zebras, honour rail gates, drive one-way carriageways in their flow, roundabouts counter-clockwise, Zadziele beach fixed, sunk-van fix (`getWheelSurfaceY()`: every car on its four tyre contacts, `wheelGap` in `__vv.traffic()`).
  - To do: full Odcinki drive with traffic on against main's new medal times; the Przegibek stop at 567 m near (-2305,-8544) is not reproduced alone, only in the full eight-run sequence (suspects: something left by earlier runs, a guardrail in `BRIDGE_BARRIERS` that `__vv.colliders` doesn't list); wheel-gap sweep on the graded ground (target < 5 cm); soak; split-carriageway check; perf vs a main baseline; after captures; README; one squashed `feat(life): …` commit.
- [ ] **MTB trails downhill** (user request: the four trails traverse instead of descending; build new shapes with more real downhill): branch `wip/mtb-downhill` (`ba575be`). Next steps: `artifacts/mtb-downhill/HANDOFF.md`.
  - Done: before metrics (`stats-before.json`: 66–78 % of length descends > 6 %, 16–28 % near-flat, drop 174–193 m over 1.3–1.8 km), before captures, `src/world/trailStats.ts` + `scripts/trail-report.mjs`, `build-mtb-trails.mjs` rewritten around a downhill-only cost.
  - Finding: the pass is a saddle; the reachable drop without climbing is ~150–190 m, so the fix is shorter, steeper lines with road ends nearer the pass. Designs: szus DH straight down the fall line (~25 %), agrafki technical switchbacks down the 40 % face, listonosz all-mountain via the road crossing at s 10060, maslo flow with berms (~11 %).
  - To do: the planner fails on listonosz's second leg (houses block the slope; end it at road s 9760–9800 or drop the crossing); tune until all four pass the no-climb / ≤ 60 m flat checks; wire `__vv.trailStats()`; rebuild routes, drive all four, update `MEASURED`; after captures, mobile hitch run, road-check, README with rule-7 cases.

## Done (merged into main)

- [x] `19294c0` Villagers on foot: procedural, instanced, react to vehicles. Night, rain and mobile versions. `artifacts/village-life/`
- [x] `8fc2eaf` 26 debug feature switches, stutter (hitch) telemetry, 2× faster river carving. `artifacts/feature-switches/`
- [x] `4577168` Villagers documented in AGENTS.md, plus a `villagers` feature switch
- [x] `8a51acf` Real buildings (height, roof form, roof colour), core trees and core ground maps from GUGiK LiDAR and orthophoto. Raw data in `data-raw/lidar/` (328 MB, gitignored). `artifacts/lidar-world/`
- [x] `6944d59` Seamless road junctions: one asphalt surface, kerb fillets, trimmed markings, kostka kerb returns, for core and streamed roads. `artifacts/road-junctions/`
- [x] `a887eb9` One sliced streaming scheduler and masked teleports (frost, then hold, then reveal). The 1 s MTB freeze is gone. `artifacts/smart-streaming/`
- [x] `b18d655` Zapora w Tresnej rebuilt on real LiDAR ground (5 m NMT grid around the dam): the real 6.7 m crest, a dam body with paved and rip-rap faces and a spillway chute, flush roads and bridges, crest and chute railings. `artifacts/fix-tresna-dam/`. The stopped session's uncommitted dam edits were saved in the scratchpad (`tresna-wip/`) and removed from the checkout; this commit replaces them.
- [x] `d4fe009`, `3fafedf`, `b7f983d` AGENTS.md rule 6: same quality across the whole map, density follows the real place, no core/outside split in code
- [x] **Audit of core vs outside quality gaps**: done. Full report at scratchpad `audit/AUDIT.md`.
  - Buildings are not the gap: LiDAR measured 96% of chunk footprints, and houses per km of road are about the same (49 core, 45 outside).
  - What's missing is everything around them. Outside the core there are 0 NPC cars, 0 lamps, 0 km of pavement, no crossings, bus stops, town signs or rail, and villagers are thinned and gone at night.
- [x] **WP-A Streets and roadside furniture**, merged as `b956363`: 7.0 km of pavement in the core and 58.0 km outside, 407 + 2,524 lamps, 134 crossings, 85 bus stops, 95 town signs, 870 delineators, 4.7 km of guardrail, 3 speed bumps. Data in `streetPlan.json`, `coreFurniture.json` and `public/chunks/f_*.json`. Output and README: `artifacts/streets-furniture/`.
  - About +10% draw calls in towns. No new hitches during play. Upfront JS gzip 990 → 1,018 KB.
  - Open: the level-crossing road panel isn't widened for the pavement; 238 OSM crossings sit on streets the game doesn't have; Międzybrodzie Kobiernickie has no town sign (no locality in the data); rain and fog not checked visually.
- [x] **Real relief, forest and graded roads**, merged as `cae9c61`: GUGiK NMT everywhere (5 m core, 25 m map-wide; RMS 5–18 m → 0.1–0.8 m), height fog, real-relief horizon, map-wide land cover, `ForestStreamer` (LiDAR crowns, species, colliders), grass/bushes/reeds map-wide, lower lake -21.8 m, every road on a graded profile (`roadGrading.ts`, baked `roadGrading.json`), level across the carriageway (crossfall >4 %: 2519 → 30 places), bike brake hold on slopes, trails re-planned, all 8 Odcinki re-driven. Terrain data lazy/preloaded (JS gzip total 1,043 → 909 KB; 382 KB ground data before first frame). Output: `artifacts/real-relief/`.
  - Open: a thin green line across asphalt at core ul. Plażowa (450,35) and ul. Bielska (1235,-7561); 30 crossfall places the 5 m cells can't draw; 191 houses with >1 m ground spread near carriageways; houses on the Przegibek bed's cut/fill (e.g. -2310,-8625); Krakowska bridge deck widened for its bend.
- [x] **Tree crowns**, merged as `08dec58`: trunks reach ≥ 40 % into every crown (oak, lime, poplar, willow, apple, pine, spruce, chunk cones, trail spruces and beeches), crowns follow leaning trunks, garden trees over 9 m are limes or birches instead of apples, `__vv.treeCheck()`. Core: floating crowns 2432 → 0. Output: `artifacts/tree-crowns/`.
  - For the relief merge: `ForestStreamer` must pass `height` to `pickTreeSpecies` and size far crowns with `treeScale()` (README).
- [x] **Kerb levels**, merged as `302fa7e`: kerbs stand on the drawn asphalt edge, pavements 12 cm above the road as drawn, raised strips carry absolute tops, `isOnPavement()` is the hard-surface test. Validator: kerbGap 40→0, pavementBelowRoad 1476→1, kerbBuried 202→0, terrainAbovePavement 43→0. Output: `artifacts/kerb-levels/`.
  - Open: pavements climb with the ground where it rises steeply beside them (no retaining edge); ramped ends still show 10–15 cm against grass; 18 mover mismatches where two pavements overlap; a green stripe across the asphalt near Tresna (2632, -2630); movers read core lift +0.10 while chunk asphalt is +0.14.
- [x] **Road surface engine**, merged as `5c32a43`: one non-overlapping area surface per chunk (polygon-clipping, +8 KB gzip), one-way carriageway pairs found by geometry (34 carriageways, 12 pairs, 10 tapered splits), kerbed splitter islands (12) with P-21 hatching, kerb fillets, softer repair patches, and the validator `node scripts/road-check.mjs` / `__vv.roadCheck()`. Map-wide: overlap 22→0, crossing markings 9→0, terrain through asphalt 67→0, junctions without fillet 79→56, kerb kinks 33. Output: `artifacts/split-carriageways/`.
  - Open: 56 capped junctions and 33 kinks on short arms / tight OSM bends; a pavement offset near (1900, 2166); island noses pointed, no bollards or C-9 signs; the HUD says "kostka" on grass islands; NPC traffic must use `oneway`/`flow` (README has the wiring) when it goes map-wide; 348 height steps are for the road-grading work.
- [x] **WP-B Settlements and buildings**, merged as `adfdf60`:
  - real building sizes and 7 archetypes (house, blok, public, hall, retail, garage, church), classified from OSM tags and LiDAR;
  - 97 side streets in the Przegibek corridor (13.8 km);
  - 258 POIs via `getPoisNear()` in `basinPois.ts`;
  - localities from OSM village boundaries.
  - Medal routes unchanged. `basinRoadIndex.json` was regenerated at merge to keep the junction fix's main-road and bridge flags.
  - Open: Żywiec centre (the cathedral and the castle) lies south of the playable area. Międzybrodzie Kobiernickie isn't reached. Some deep, tall untagged buildings may come out as halls.
- [x] **WP-D Railway line 139**, merged as `df65f23`:
  - 4.76 km of track and overhead line across the map, the Pietrzykowice halt, and an OSM-accurate core crossing (half barriers) plus a field crossing with signs only;
  - a full-line train with a timetable and night lights;
  - `getLevelCrossings()` / `isCrossingClosed()` for traffic.
  - Open: movers ride through the ballast 16–30 cm low. Rail bridges can't be walked on. The line doesn't reach the dam or the corridor (that's the real geography).

## Known follow-ups (not started)

- [ ] Roads: about 150 basin junctions and 5 core junctions are too tight for a fillet and keep sharp corners. Where core roads meet streamed chunk roads, the two datasets share no junction. Streamed roads sit 4 cm higher than core roads (0.14 m vs 0.10 m).
- [ ] Roads: building a chunk's road surface costs 10–25 % more than before (a few ms).
- [ ] Streaming:
  - The phone's night-storm frost frame is almost black.
  - On phones, the touchdown ring shows as a band during the reveal.
  - The "Exit" button stays visible but does nothing during the frost.
  - Desktop jumps sometimes have one-off texture or shader first-draw stutters.
- [ ] LiDAR:
  - Roof colours come out purplish where real roofs are dark red (orthophoto colour cast).
  - Large halls are clamped to footprints of at most 22 × 18 m.
  - Wall tint isn't derived from data.
- [ ] Villagers:
  - Pinning the time without a jump keeps the old crowd until it walks off.
  - Villagers can clip through fences when leaving a spot.
  - Chatting groups sometimes spawn as one person.
  - Villagers make no sounds.
  - Check the villagers seen walking on grass slopes outside villages, in a user screenshot near the Przegibek side.
- [ ] Tresna: the stilling basin below the dam should be water at -21.5 m (it is a dry valley today; it needs a second water level in `isPointInLake` / `getWaterFloorY`). The Żywiec loop roads have small smoothing kinks, left alone to keep the `zywiec` medal. The tower on the upstream face uses the generic house style.
- [ ] Hitch telemetry found that a chunk's content mount was one big frame (10–92 ms). The streaming scheduler now slices it, but re-check `--hitches` after the relief merge.

## Useful pointers

- Debug and screenshots: `npm run shot -- --help`, `__vv.state()`, `__vv.features()`, `__vv.hitches()`, `__vv.stream()`, `__vv.jump()`, `__vv.villagers()`, `__vv.chunkCost()`, `__vv.tileCost()`.
- Hitch records: `.vv-debug/hitches/` (gitignored).
- Research notes on "Sete Colinas" (the GTA-style Lisbon game this round was inspired by): <https://gtalisbon.vercel.app>, and the open-source VILA <https://github.com/DiogoSalvador09/vilagta>.
