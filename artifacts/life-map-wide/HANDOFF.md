# WP-C "life map-wide": handoff

The branch is `worktree-agent-adf0859c445f15345`, based on main `0cb55bb`. It does not yet have WP-B `adfdf60` or WP-D `df65f23`. `npm run build` passes (tsc and vite).

Scratch files outside the repo (`/private/tmp/claude-501/s/357753845654/scratchpad/`, may be wiped):
- `perf/before/*.log`, `perf/after/*.log`: profile, drive and teleport logs;
- `perf/run.sh`, `perf/rest.sh`: the perf batch;
- `before-src/`: a `git archive main` copy used for the "before" perf runs.

## What changed

### `src/world/trafficNetwork.ts` (new)
One routing graph for the core, the basin and the corridor.
- **Sources:** `coreRoadNetwork()` plus `basinRoadNetwork()`, using the same smoothed centrelines the asphalt is drawn from.
- **Nodes:** vertices shared by two or more ways, and way ends.
- **Edges:** centreline pieces between nodes.
- **Stitching:** a core dead end within 8 m of a basin way (or the other way round) is joined to it. The edge is split if needed.
- **Roundabouts:** closed rings and pieces named `Rondo…` are one-way, counter-clockwise on the map.
- **Road class:** basin roads get it from their raw width (9.5 primary, 9 secondary, 8.5 tertiary, 6.5 unclassified, 6 residential, ≤5 service). Core roads get it from the highway tag.
- **Density** in cars per km at the rush hour, by class: `CLASS_DENSITY = [0.6, 2.1, 2.9, 6.1, 8, 10]`. It is scaled by how built-up the area is (metres of street within 300 m).
- **Live asphalt:** an edge is live when its basin way's first raw segment is registered in `getStreamedRoadSegments()`. `refreshLive()` re-reads this on every `getStreamedRoadsRevision()` change. Core edges are always live. **No `mapData.ts` change.**
- **Lanes:** `laneOf(edge, fwd)` gives the right-hand lane. It is offset from the centreline and trimmed at nodes: at a junction by the widest crossing half-width plus 1.6 m, at a plain bend by 3 m.
- Graph size: 1008 nodes, 1117 edges, 465 junctions.

### `src/world/TrafficSystem.ts` (rewritten)
- **Pool:** a fixed pool of cars built at load, hidden until used, so the prewarm compiles them. `FLEET` is 36 on desktop and 20 on mobile.
- **Ring:** cars live in a ring around the mover, at most 700 m. Every second `surveyRing()` adds up live road length times density times `HOURLY[hour]`. The ring then shrinks until it fits the fleet. So the mobile tier has a smaller ring but the same density near the player, and the same behaviour.
- **Spawning** happens only on live asphalt, at least 45 m from the mover, and never in view (beyond fog far + 25 or outside the camera frustum). The view check is lifted in two cases:
  - during a jump's veil (`ctx.masked`);
  - for 1.5 s after a cut, meaning the mover moved more than 250 m in one frame (debug `apply`, map jump arrival). All old cars are recycled at the cut.
- **Recycling** happens only out of view, for any of these:
  - beyond the ring + 80 m;
  - stuck at a path end (nothing loaded ahead);
  - still for more than 40 s;
  - surplus over the hour's count.
- **Paths:** each car has its own path. It is planned ahead about 70 m plus braking distance and trimmed behind. At each node the next edge is weighted:
  - straight ×2.6, right ×1.2, left ×1;
  - by `density^0.7`;
  - dead-end branches ×0.25;
  - U-turn only at a dead end or with nothing live ahead.
- **Junction curves** are cubic Béziers, and a speed limit from curvature and braking is set per path point.
- **Give way:** every junction pass (`JunctionPass`) has a stop line and an exit.
  - A car enters only when no admitted car inside has an incompatible movement.
  - Compatible movements: the same approach; opposite approaches going straight or turning right; two right turns.
  - A minor-road car (lower class than another arm) also waits for major-road cars within 30 m, and slows to about 15 km/h before pulling out.
  - After 14 s of waiting the car goes anyway (`forcedAdmits`). This has stayed at 0 so far.
- **Kept from the old system:** stopping for villagers, the parked car and bikes (passing round them), closed level-crossing gates; honking and flashing at the player; lamps and headlight pools at night; slower on wet roads (`ctx.grip`); body on `getRoadSurfaceHeight/Normal` (bridge decks, the dam crest, the corridor bed).
- **Cost savings:**
  - height and normal are computed only for drawn cars (x/z are always computed);
  - `getDynamicColliders()` returns only cars within 250 m of the mover.
- **Debug:** `debugCars()` now reports live x/z, and `debugStats()` was added.

### `src/world/Villagers.ts`
- **`CORE_HALF` removed.** The night ban outside the core, the 50% drop outside the core, and the corridor-only-hikers rule are gone.
- **Crowd size:** `desired = base × daylight × rain × clamp(houses within 150 m / 70, 0.08, 1.15)`. Houses are collider boxes that have `topY`.
- **Walker spawn odds:** `clamp(houses within 60 m / 6, 0.12, 1)`. Near the pass with fewer than 2 houses, hikers spawn instead (up to 3).
- **Night:** a villager is lit when within 26 m of a core lamp or a `LampSource` lamp. When no lamp source is registered, the fallback is "≥ 3 houses within 45 m" (a built-up street).
- **Pavement** is now data-driven: `isOnPavement()` beside each segment, so WP-A pavements are picked up automatically.
- **Place spots:** gathering spots come from `lifePlaces.ts`, refreshed every 2 s and cached by place id:
  - bus stop: sit on the seats, or stand 2;
  - church, shop, school, restaurant: a chat group on the street verge in front;
  - square (junction): a chat group on a corner, only where there are ≥ 4 houses within 50 m;
  - beach: 2 people standing and 3 strolling (`wander` with `world: true`);
  - pier: 2 anglers.
- **Jump veil:** the crowd fills while `u.masked` is set.
- **`isOnAnyRoad()`** now uses the walk-net grid instead of scanning every streamed segment. It was the top Villagers hotspot.

### `src/world/lifePlaces.ts` (new): the adapter for WP-A and WP-B
```ts
type LifePlaceKind = 'busStop'|'church'|'shop'|'school'|'restaurant'|'square'|'beach'|'pier';
interface LifePlace { id; kind; x; z; seats?: {x,z,y,heading}[]; waterX?; waterZ? }
interface LifePlaceSource { kinds: LifePlaceKind[]; placesNear(x, z, r, out: LifePlace[]): void }
interface LampSource { lampsNear(x, z, r, out: {x,z}[]): void }
registerPlaceSource(name, src); registerLampSource(name, src);
```
A registered source for a kind turns that kind's fallback off everywhere.

Fallback data:
- squares at main-road and four-way junctions (from the traffic graph);
- beaches at `lm-oczkow` and `lm-zadziele`;
- a square at `lm-tresna`.

What to plug in:
- **WP-B (landed, `getPoisNear(x, z, r, kinds?)` in `src/world/basinPois.ts`, 258 POIs):** add `registerPlaceSource('wp-b', { kinds: ['church','school','shop','restaurant','beach','pier'], placesNear: (x,z,r,out) => for p of getPoisNear(x,z,r) out.push(map kind: church→church, school→school, shop→shop, restaurant/cafe→restaurant, beach→beach, marina/pier→pier, bus→busStop) })`. Put it in `lifePlaces.ts`, or in `main.ts` wiring. Then **remove the beach fallback** (WP-B covers it).
  - Check WP-B's POI x/z. Is it a building centroid? Villagers place chat groups on the nearest street verge, so a centroid is fine.
  - If WP-B's `bus` POIs come without benches, map them to `busStop` until WP-A adds seats.
- **WP-A (in progress):** expected API:
  - `registerLampSource('wp-a', { lampsNear })`, with lamp positions on the ground, from the core and from loaded chunks;
  - bus stops as `LifePlace` `busStop` with `seats` (bench world positions, seat-top y, facing). Register them as a place source with `kinds: ['busStop']`.
  - The pooled lamp lights stay WP-A's job. The villagers only need the positions.

### `src/world/LakeLife.ts`
- **New places:** `SAILING` anchors are Zatoka w Oczkowie (2 boats), off Zadziele (1), Tresna / the north basin (2), and Jezioro Międzybrodzkie (2 × 1, at `LOWER_LAKE_LEVEL`).
- **Loop fitting:** each loop (ellipse, 4 orientations, 3 scales) is fitted at load to open water using `isPointInLake()`, which covers both lakes.
- **`BEACHES`:** Zadziele and Oczków each get a buoyed swimming area (instanced buoys and a rope) and pedalos. The shore is searched with `isPointInLake`, and the whole buoy rectangle must be in water.
- **Distance culling:** a place more than 2200 m (Manhattan) from the camera is hidden, and only its boats' angles advance.
- `debugAnchors()` was added.
- Results: anchors found at (3323,-682), (2000,650), (2573,-2173), (1950,-6900) on the lower lake, (1500,-8400) on the lower lake. Swim areas were 20 and 31 buoys, before I tightened the inlet check; see unverified below.

### `src/world/SkyTrafficSystem.ts`
- `update(dt, elapsed, isNight, focusX, focusZ)`.
- **Flights** are centred on the mover when they start. Their height is relative to the highest ground under them (5 samples).
- **The glider** soars off Góra Żar (2614,-7097) when the mover is within 3.5 km. Otherwise it comes in from Żar's side.
- **Airliners** are offset by the flight centre and kept ≥ 220 m above ground.
- **Gulls** fly over the nearest open water (up to 1.6 km away) each cycle, or not at all.
- **Hawks** re-centre within 140–360 m of the mover when more than 900 m away, at ground + base height.

### Wiring and debug (shared files)
- **`main.ts`:**
  - passes `ctx {hour, masked, camera, grip}` to `traffic.update`;
  - passes `masked` to the villagers;
  - passes the mover to `skyTraffic.update`;
  - adds the debug host methods.
- **`DebugApi.ts`:**
  - `__vv.trafficStats()` and `__vv.lakeLife()`;
  - `state().traffic {count, desired, ringRadius, perKm, byArea}`;
  - `getTraffic` type now has `road` and `waiting`.

## Verified (numbers)

The audit metric (`metrics.js`): cars within 400 m and villagers within 150 m, 30 frames after the scene. Before → after (after = `scratchpad/t2`, rerun into `artifacts/life-map-wide/after/` still to do):

| Place | Cars | Villagers (30 fr) | Villagers settled (600 fr) |
|---|---|---|---|
| Core Beskidzka | 11 → 9 | 34 → 22 | 28 |
| Core Staszica | 8 → 7 | 34 → 39 | |
| Core Szkolna | 8 → 7 | 34 → 28 | |
| Tresna Wodna | 0 → 7 | 3 → 4 | |
| Oczków Cyprysowa | 0 → 13 | 6 → 5 | 39 |
| Zadziele | 0 → 6 | 1 → 2 | |
| Żywiec Makowa | 0 → 7 | 4 → 4 | |
| Żywiec Sienkiewicza | 0 → 11 | 25 → 23 | 23 |
| Żywiec south | 0 → 8 | 16 → 23 | |
| Pietrzykowice Poselska | 0 → 11 | 3 → 1 | 39 |
| Szczytowa | 0 → 8 | 6 → 4 | |
| Gałczyńskiego | 0 → 13 | 3 → 3 | 30 |
| Międzybrodzie Bielska | 0 → 5 | 0 → 3 | 24 |
| Bielska west | 0 → 4 | 0 → 1 | |
| Near the pass | 0 → 2 | 2 → 1 | |

- **Why villagers at 30 frames are low outside the core:** chunks were not loaded yet at the debug teleport. The settled column is the fair one. A real map jump now fills the crowd behind the veil. Before-settled JSONs are in `before/*-settled.json`; compare them with an after-settled run.
- These cars counts were measured before density was lowered by about 10% (`[0.7,2.3,3.2,6.8,9,11]` → current). Expect slightly fewer.
- **Soak (1500 frames, rush hour), core and Żywiec:** 0 car overlaps (minimum pair distance 3.7 m), `forcedAdmits` 0, 25 and 20 distinct roads used.
- `__vv.frozen().drift` is empty. There were no page errors in any run.

Performance (after was measured with density 0.9× the table run):
- **Desktop, profile at 17:00, `render.jsMs`:** core 4.0 → 3.2 ms; Żywiec 2.9 → 2.6 ms (0 → about 20 cars).
- **Draw calls:** core 879 → 881; Żywiec 333 → 372. In the day scenes, about +30 to +60 calls outside the core, which are the cars.
- **Mobile (`--mobile --cpu 4`):** core jsMs 13.0 → 11.8; Żywiec 10.1 → 9.2. Calls: core 416 → 412; Żywiec 205 → 213.
- **Desktop Żywiec drive (hitches):** traffic section 0.12 → 0.08 ms avg; villagers 0.46 → 0.11 ms avg (the `isOnAnyRoad` fix). Hitches 4 → 1 (the 1 is the autopilot setup).
- **Desktop teleport sequence:** 0 → 0 hitches, p99 17.6 → 17.6; traffic 0.09 ms avg.
- **Odcinki, Żywiec run with traffic:** finished, 127.1 s, silver (123.7 before). The Przegibek run "did not start" both before and after: a script or run-start issue, not this change.

## Done but unverified
- The roundabout one-way logic for named ring pieces. Rondo Caputy is cut at the data edge, so cars on it reach a one-way dead end and are recycled out of view.
- The tighter beach search (the rectangle must be in water) and the pedalos at 13 m out. Zadziele had found a narrow inlet before.
- Night captures after the change (`scenes-night.json`).
- Mobile captures (`scenes-mobile.json`).
- The lake and sky captures (`scenes-lake.json`) after the change. Before shots exist.
- Mobile drive and mobile teleport after numbers. The batch was stopped: `perf/after/drive-mob.log` is partial, and `tp-mob` was not run.

## Left (checklist)
- [ ] Merge main (WP-B `adfdf60`, WP-D `df65f23`). Then:
  - [ ] plug `getPoisNear` into `lifePlaces.ts` and drop the fallback beaches;
  - [ ] confirm the traffic gates for all crossings work. Nothing in traffic is crossing-specific; it uses `gates` positions.
- [ ] Rerun the after captures into `artifacts/life-map-wide/after/` (`scenes.json`, `scenes-night.json`, `scenes-settled.json` (JSON only), `scenes-lake.json`, `scenes-mobile.json` with `--mobile`), then `pngquant --quality=70-90`. Before shots are already compressed.
- [ ] Mobile perf after: `perf/run.sh` with M=mob (drive with `--cpu 4 --hitches`, teleport sequence).
- [ ] Drive all Odcinki with traffic (`drive-runs.js` without `RUN_IDS`) and confirm no route is blocked.
- [ ] README.md in `artifacts/life-map-wide/` naming the files and holding the final tables.
- [ ] Squash into one conventional commit (`feat(life): …`) with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push.
- [ ] Optional: a `traffic` area density by real place beyond class plus built-up (for example a DW 948 boost); NPC cars as obstacles for the boat (not relevant on water).

## Commands
- **Metrics (before/after method from the audit):** `node scripts/shot.mjs artifacts/life-map-wide/after/ --scenes artifacts/life-map-wide/scenes.json --state`. Then read `eval.trafficWithin400` and `eval.villagers` from each JSON.
- **Settled:** `--scenes artifacts/life-map-wide/scenes-settled.json` (same metric after 600 frames).
- **Soak script:** see `scratchpad/t1/soak.js`. It samples `__vv.traffic()` every 10 frames, 150 times, and counts car pairs under 2.5 m.
- **Perf:** `scratchpad/perf/run.sh <root> <label>` runs static, profile, drive and teleport on desktop and `--mobile --cpu 4`.
- **Debug:** `__vv.trafficStats()`, `__vv.traffic()`, `__vv.lakeLife()`, `__vv.villagers()`, `state().traffic`.

## Pitfalls
- **Hidden cars:** `root.position` is not updated for hidden cars. Use `car.x/z`; `debugCars` does.
- **Shot ports:** `shot.mjs` picks a free port, but runs in parallel skew perf numbers. Run perf alone.
- **Villagers after a debug teleport** fill slowly, because chunks load after the jump. Use settled numbers or a real map jump (masked).
- **The basin index has no highway tags:** class comes from raw width. If WP-B changes widths or the index (`build-road-index.mjs`), check `rankByRawWidth()`.
- **Live check:** it keys on a basin way's first raw segment (`x1,z1,x2,z2` to 0.1 m). If chunk roads stop matching `basinRoadIndex.json`, edges never go live and there is no traffic outside the core. Rerun `build-road-index.mjs` after changing chunks.
- **`trafficGraph()`** is built at `TrafficSystem` construction (about 1008 nodes; cost not measured separately, the load did not visibly change).
- **The lower lake water Y** in LakeLife is `LOWER_LAKE_LEVEL - 0.35` plus a small wave. It matches the `PrzegibekScenery` mesh.
