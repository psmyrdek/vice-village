# Road surface engine: split carriageways, tapers, splitter islands

Bug: at Rondo M. N. Jeziorskiego in Żywiec (and every place where a road splits into two one-way
carriageways round a splitter island) the carriageway ribbons lay over each other, markings
crossed and the terrain showed through. Review of checkpoint 1: width changes ended in a
rectangular notch, the pavement jogged, the islands were plain grass holes, dark rectangles lay
on the asphalt and a surface build slice cost ~12 ms.

## What the engine does (map-wide: the core, every streamed chunk, the Przegibek corridor)

- **Area surface** (`src/world/roadSurface.ts`): one 2D area per network carved into disjoint
  owner regions with polygon-clipping (junction polygons first, then painted / wider ways, then
  fillet patches), triangulated with Earcut and cut along the terrain's 5 m cells. Overlap is
  impossible by construction. Long pieces are cut into owners of at most 30 m / 14 sections, and
  the triangulation yields every 220 triangles, so every slice fits the streaming budget.
- **Lane model** (`roadNetwork.ts`): pairs of one-way carriageways found geometrically (no oneway
  tags in the data): they leave one node at a narrow angle, run side by side and end on the same
  structure (one node, a way both meet, or ways one hop apart such as ring segments; a fork whose
  branches go to different places is not a pair). One lane each, edge lines only, direction of
  travel in `NetworkRoad.flow`, `LaneInfo` (partner, outer side, tapers) in `NetworkRoad.lane`.
- **Tapers** (`laneSection()`): where a two-way road parts into a pair (a `split` node, no
  junction polygon) each carriageway starts on the two-way road's end section and, over
  L = min(32 m, 0.4 × chain length): the outer edge leaves the two-way edge tangentially
  (Hermite) and eases to the carriageway's width; the inner lane line leaves the centre line
  (smoothstep); the asphalt runs to the middle between the pair until the island nose at 0.45 L,
  from where the island widens from a point to its kerb line. Pavements, kerbs and the movers'
  raised strips follow the same profile (`roadEdgeOffset()`, `PavementOptions.edge`).
- **P-21 hatching** (`ROAD_MARK_HATCH`): before the nose the ground between the two inner lane
  lines is hatched with diagonal bars that meet as chevrons (painted roads).
- **Splitter islands** (`src/world/roadIslands.ts`): the ground between a pair minus all asphalt
  near it; a concrete kerb all round, the top 15 cm above the asphalt (kostka under 2.4 m wide or
  30 m², grass otherwise), raised strips along its spine (`registerRaisedStrip()`), kept clear of
  trees and posts (`registerJunctionLayout()`). Built in the chunk that draws the square its
  centre lies in, a slice per island; strips go live and are dropped with the chunk's roads.
- **Kerb fillets everywhere** (`addCornerFillets()`): corners the junction polygon could not
  round (capped nodes, no room before the tangent points) get a fillet patch outside the polygon;
  the pavements turn them on kerb returns and the movers count the patch as asphalt.
- **Kerb-line fixes**: ribbon cross-sections an edge would run back through are dropped; a
  near-straight junction side between arms of different width tapers over ≥ 5 m per metre
  across (as far as the arm allows); a junction outline that crosses itself is drawn as the union
  of its fan.
- **Repair patches** (asphalt shader): 1.2–2.6 m by 2–6 m, edges wandering with noise, a shade
  darker and smoother, inside one lane (they were sharp rectangles at 62 % brightness).

## Validator

`node scripts/road-check.mjs [--legacy | --checkpoint1] [--json out] [--fail]`, `__vv.roadCheck()`.
New classes: `kerbKinks` (a ribbon edge bending > 15° more than its centreline, a carriageway
leaving a split at > 12° to the two-way edge, an unrounded near-straight junction side whose
chord turns > 20°, a junction outline crossing itself), `splits`, `islands`,
`islandsWithoutStrips`.

| class (whole map: core + every chunk) | before (`--legacy`) | checkpoint 1 (`--checkpoint1`) | after |
|---|---|---|---|
| ribbonOverlap (places / m²) | 22 / 606 | 0 / 0 | 0 / 0 |
| markingsCrossing | 9 | 0 | 0 |
| terrainAboveAsphalt (places) | 67 | 0 | 0 |
| junctionsWithoutFillet | 79 | 77 | 56 |
| kerbKinks | – | 46 | 33 |
| heightSteps (another branch's domain) | 344 | 348 | 348 |
| one-way carriageways / pairs / splits | 0 | 34 / 12 / 0 | 34 / 12 / 10 |
| islands (with strips) | 0 | 0 | 12 (12) |
| regionFailures | 0 | 0 | 0 |

Reports with positions: `road-check-before.json`, `road-check-checkpoint1.json`,
`road-check-after.json`. Left: 27 kink chords and 56 corners without fillet are capped junctions
whose arms are too short for a fillet or a taper (ways splitting a few metres from the node); 6
smaller edge bends (15–34°) are ribbons on very tight OSM bends.

Pairs checked against the GUGiK orthophoto (`data-raw/lidar/orto_*`), all 12 real: four
roundabout approaches at Rondo Jänicha (the 380/381 + 365/366 pair is its north arm: a triangular
island with a zebra just before the ring), the Sienkiewicza and Krakowska dual carriageways at
Rondo Jeziorskiego, ul. Wesoła and DW 945/946 approaches, and two T-junction triangle islands
(ul. Nad Jeziorem and ul. Spacerowa at Żywiecka). No pair was excluded.

## Cost

- Surface build, node, all 71 chunks: worst slice 12.7 → 2.9 ms, slices over 2 ms 74 → 2, total
  894 → 556 ms (smaller owners make each vertex's lane lookup cheap). Islands ~1.4 ms each.
- Mobile tier, `--cpu 4 --hitches`, autopilot through the Żywiec run (123.5 s, silver): 0
  chunk-build hitches in play, frame p50 17.9 / p99 28 ms; the only hitches were the autopilot's
  own setup and one shader compile during the scene apply. Forced whole-chunk builds during a debug
  jump (behind the veil) cost 103–207 ms on that CPU, as before.
- Bundle: 2,758.44 → 2,777.98 kB (gzip 848.49 → 856.37 kB).
- Odcinki: `node scripts/build-run-routes.mjs` leaves `runRoutes.json` unchanged.
- `__vv.frozen().drift` empty; no page problems in any capture.

## Captures

Same scenes before and after (1440x810 desktop, `--mobile` 390x844; time and weather pinned):
`scenes.json`, `scenes-close.json`, `scenes-mobile.json`, `scenes-islands.json`. `before/` is the
game before checkpoint 1 (`island-*` from `--live`), `after/` this package.
- `rondo-street`, `rondo-aerial`, `rondo-west-aerial`: Rondo Jeziorskiego, Żywiec (the report)
- `split-close`, `split-close-night`: the Sienkiewicza split (taper, no notch, pavement smooth)
- `island-sienkiewicza`, `island-krakowska`, `island-janicha-north`: islands from above
- `wesola-aerial`: ul. Wesoła pair; `janicha-aerial`: Rondo Jänicha (four split arms)
- `core-aerial`: Zarzecze core (no pairs there); `przegibek-aerial`: the corridor
- `mobile-*`: the same on the mobile tier

## Rule 7: cases that behave differently

- Movers: on the island a car or bike rides up the 15 cm kerb (raised strip, hard surface; the
  HUD calls it kostka even on grass islands); the walker steps up. The taper's flared asphalt is
  road for everyone (it is inside the carriageway outline the movers test).
- NPC traffic only runs in the core, out and back along single ways; it now skips one-way
  carriageways (`TrafficSystem` route choice). The core has no pairs, so nothing changes there
  today. For the basin traffic being reworked on another branch, the wiring is: `NetworkRoad.oneway`
  / `flow` (+1 = along the points) for lane direction, `lane.partner` for the other carriageway,
  and `split` nodes (`node.trunk`) where a two-way lane hands over to them. Lanes along the
  carriageway centrelines never cross an island.
- Villagers may treat an island as pavement (they look for raised strips). Trees and posts keep
  off islands, tapers and fillet patches (junction layout).
- Night, rain, fog: the island and hatching use the shared asphalt / kerb / paver materials, so
  they wet and light like the rest; the grass top uses its own simple material (prewarmed).
- Bridges and roundabout rings stay ribbons; a carriageway pair on a bridge would draw its taper
  geometry but its lane u-coordinates as a plain ribbon (no such pair exists today).
- Not handled: island noses are pointed, not rounded; no bollards or signs (C-9) on the nose;
  height steps (348) are left to the terrain/grading branch.
