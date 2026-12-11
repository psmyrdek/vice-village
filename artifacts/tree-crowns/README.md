# Tree crowns detached from their trunks

Bug: broadleaf trees (the LiDAR-measured trees of the core) showed their crown floating above a
trunk that ended below it; fruit trees too.

## Cause

Not the instancing: each species tree is one merged model (trunk + leaf masses) drawn with one
instance matrix, so trunk and crown always move together, and there is no wind sway or crown LOD.
The models themselves were wrong, and scaling made it worse:

- In `TreeBuilder.ts` the trunks of oak (3.6 m), lime (3.0), poplar (3.0), willow (3.0) and apple
  (2.4) ended **below** the lowest point of their crown at the trunk's axis: model gaps of
  0.2 to 1.2 m (poplar: a 3 m trunk under a leaf column starting at 4.2 m).
- Measured trees scale the model by `h / modelHeight`, up to 3.2×. A 25 m lime or poplar turned
  the gap into 2.5 to 3.7 m of empty air between the trunk and the crown.
- Garden trees of any height were made apples, so a 16 m LiDAR crown by a house became a
  3.2× apple with fruit the size of footballs.
- Conifers looked fine but their trunks barely entered the crown (spruce reach 0.26, pine 0.17;
  the streamed chunks' cones 0.13; the trails' spruces 0.06), and the trails' beeches had the
  same floating-crown fault (gap up to 0.12 m).

## Fix

- Every species model's trunk now runs up into its crown (≥ 40 % of the crown's height): oak
  6.0 m, lime 5.6, poplar 8.0 (crown also lowered to start at ~3 m), willow 5.0, apple 3.7,
  pine 9.2, spruce 5.6. Leaning trunks (pine, birch, willow, apple) place every leaf mass on
  the bent axis at its own height (`leanX()`), not where a straight trunk would be.
- `treeVariantGeometry()` measures each model when it is built (`treeAnatomy()`) and warns if
  a trunk ends below its crown, so a new species cannot regress silently.
- Measured proportions: crown width relative to height is kept to 0.55..1.5× the model's
  (was 0.45..1.8×), so a LiDAR blob of two merged crowns or a thin stem never makes a disc on a
  post or a needle (`treeScale()`).
- `pickTreeSpecies()` takes the measured height: garden trees over 9 m are limes or birches,
  never apples (657 → 481 apples in the core).
- Rule 6, the other tree builders: streamed chunks' cone trees (`WorldStreamer.ts`, trunk 2.5 →
  4.0 m) and the trails' forest (`MtbTrailsBuilder.ts`, spruce and beech trunks scaled to reach
  ~40 % into their crowns), both registered for the check with `tagTreePair()`.

### For ForestStreamer (relief branch)

TreeBuilder now exports the same API the relief branch introduced (`treeVariantGeometry`,
`treeVariantOf`, `treeVariants`, `treeMaterial`, `writeTreeInstance`), so its near trees get the
fixed models and placement with no change. On merging it should also:

1. pass the measured height to `pickTreeSpecies(x, z, { ..., height: t.h })` (no 20 m apples);
2. size its far LOD crowns with `treeScale(t, treeVariantGeometry(species, variant))` instead
   of `(crown * 1.1, h, crown * 1.1)`, so the near/far switch does not change the proportions;
3. nothing else for the check: `__vv.treeCheck` already measures any mesh drawn with
   `treeVariantGeometry()`; a far crown drawn apart from a trunk would need `tagTreePair()`.

## Check

`__vv.treeCheck(x, z, radius = 50, worst = 10)` (`src/world/treeCheck.ts`) measures every tree
drawn within `radius` from its instance matrices: `gap` (crown base on the trunk's axis minus
trunk top; > 0 floats), `reach` (how far the trunk goes up into the crown, fraction of crown
height), `offset` / `offsetRel` (crown centroid from the trunk's axis, m / crown radii),
trunk to crown radius, per kind with counts of `floating` (gap > 0) and `shallow` (reach < 0.3).

| | trees | floating | shallow | max gap | min reach | max offset (rel) |
|---|---|---|---|---|---|---|
| core before (`treeCheck(0, 0, 1700)`) | 6012 | 2432 | 5370 | **+3.71 m** (poplar), lime +2.56, oak +1.89, apple +0.93 | −0.19 | 0.95 m (0.55) |
| core after | 6012 | 0 | 0 | −0.88 m | 0.40 | 0.75 m (0.13) |
| trails before (`treeCheck(-3252, -8228, 400)`) | 692 | 232 (beeches) | 692 | +0.12 m | −0.01 | 0.35 m (0.09) |
| trails after | 692 | 0 | 0 | −1.92 m | 0.40 | 0.35 m (0.09) |
| outer basin before (`treeCheck(1870, 1833, 1200)`) | 422 | 0 | 422 | −0.68 m | 0.13 | 0.36 m (0.09) |
| outer basin after | 422 | 0 | 0 | −2.04 m | 0.40 | 0.36 m (0.09) |

Cost (same scenes): street level desktop 521 → 518 calls, 3.02 M → 3.01 M triangles; mobile
310 → 309 calls, 1.37 M → 1.37 M; aerial 630 → 622 calls, 3.11 M → 3.08 M (fewer fruit). Mobile
`--cpu 4 --hitches`, 25 s autopilot on the Żywiec route at dusk: p50 17 ms, p99 28.5 ms, 4 hitches,
all in the scene jump (`[apply]`), none while driving. `__vv.frozen().drift` empty, no page
errors, `npm run build` clean.

## Captures

`scenes.json` (pinned time and weather; desktop 1440×810, `--mobile` 390×844 DPR 2).
`before/` and `after/` (desktop, every scene), `before-mobile/` and `after-mobile/`
(apples-dusk, limes-day, poplar-side, trails-forest, outer-basin).

- `apples-day`, `apples-dusk`: garden trees at eye height, core (505, −462).
- `oaks-day`, `oaks-dusk`: oaks, limes, birches, a pine, core (362, −210).
- `limes-day`, `limes-dusk`: the lime that floated highest in the street view, core (222, −318).
- `poplar-side`: a measured poplar and an apple from the side, core (195, −240).
- `aerial-core`: the village from 70 m.
- `trails-forest`, `trails-forest-dusk`: outside the core, the trails' spruce and beech forest at
  Przełęcz Przegibek.
- `outer-basin`: outside the core, the streamed chunks' cone trees by the lake.

## Rule 7: cases

- Wind / rain sway: there is none for trees (no vertex animation); trunk and crown are one model
  under one matrix, so any sway added later moves both. Nothing to keep in step.
- Night / dusk: same geometry, same material; checked at 18:00.
- LOD: the core has none (full models, frustum-culled per 300 m cell); the chunk cones and the
  trails' forest have none. The relief branch's far LOD: see "For ForestStreamer" above.
- Shadows: cast from the same geometry, so they follow the fix.
- Colliders: unchanged (trunk boxes keyed by species at the tree's root). Tall garden trees that
  were apples (0.35 m half-size) are now limes (0.5) or birches (0.35).
- Left as it was: trunk thickness scales with crown width (one matrix per tree), so a short
  tree with a wide measured crown has a stout trunk; within the 0.55..1.5 clamp it stays
  plausible.
