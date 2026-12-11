# Black rectangle over views of Zapora w Tresnej

## What it was

One junction polygon of the streamed roads below the dam (`x ≈ 2505, z ≈ -3895`, on the road
north of the dam along the Soła) had a vertex whose normal was `(0, 0, 0)`. The shader's
`normalize()` turned it into NaN, every triangle on that vertex shaded NaN, and the bloom pass
(UnrealBloomPass in `MoodFilter`) blurred those NaN pixels across its mip chain. The NaN
spread into a screen-aligned black block, much bigger than the junction.

Why the normal was zero: a ribbon piece ended 0.05 mm short of the junction, which left a
sliver triangle there. `tri()` turns every triangle up using the double-precision corners. After
the corners were rounded to Float32 (about 0.25 mm steps at 2.5 km from the origin), the sliver
faced down. `SurfaceAccumulator.toGeometry()` then welded the seam normals by adding *unit*
normals, so the sliver's `(0, -1, 0)` cancelled the junction's `(0, 1, 0)` exactly. The
fallback `|| 1` then left a zero normal.

It was not about the dam, water or fixed cameras. The reported view showed it only when the
junction, 1.1 km away, showed through gaps between the trees (MSAA coverage). That is why it came
and went between captures. The ordinary game camera on that road was almost entirely black.

## Fix

`src/world/roadNetwork.ts`, `SurfaceAccumulator.toGeometry()` (used by every asphalt surface,
both the core and the streamed chunks):
- The winding is checked again on the Float32 positions, and a triangle that flipped is turned
  back up.
- The seam weld adds the area-weighted normals, so a sliver counts only as much as its area.
- Triangles standing on edge (more than 60° from up) are left out of the normals.
- A vertex that gets no normal is given straight up, never zero.

## Checks

- `__vv.nanCheck()` (new, `src/debug/DebugApi.ts`) draws the view into a float MSAA target and
  counts NaN or infinite pixels (`pixels`, `box`, `hits`: what draws them). It also counts drawn
  vertices with zero normals (`badNormals`, `meshes`). Every scene in `scenes.json` runs it.
- `node scripts/road-check.mjs` has a new class, `badNormals`: asphalt vertex normals that are
  not finite, are zero, or tilt more than 60°. Over the whole map it went from 585 places
  (1777 vertices) to 0. Of the 200 places listed, 26 had normals pointing down; most of the
  rest were tilted sideways by triangles standing on edge. None of the listed places had an
  exact zero normal; the zero-normal junction was outside the list's cap. All other counts are
  unchanged.

Assertion values (desktop; on mobile the junction scenes had 20210 and 6935 NaN pixels before and 0 after):
- `below-dam-junction-car-gamecam`: before `pixels 8444, badNormals 2` (98 % of the frame
  black); after `0, 0`.
- `below-dam-junction-fixed`: before `2891, 2` (82 % black); after `0, 0`.
- Every scene with the junction streamed in: before `badNormals 2`; after `0`.
- Core and Przegibek controls: `0, 0` before and after.

## Files

- `scenes.json`: the scenes for both before and after (1440×810, DPR 1; `--mobile` for the phone
  runs), with time and weather pinned. Each one runs `__vv.nanCheck()`.
- `before/`, `before-mobile/`: captures on the unfixed builder. `after/`, `after-mobile/`: with
  the fix. Each `<scene>.json` holds the state and the `nanCheck` result.
  - `reported`, `reported-noskyline`, `reported-mover-look`: the reported fixed view over the
    dam (the car in the lake at 2400,-2990). It did not show the block in these runs.
  - `reported-foot`: the same view after switching to walking. Before, desktop: the black
    block (58 % of the frame). After: clean.
  - `dam-face-foot-gamecam`, `dam-crest-car-gamecam`, `dam-boat-upstream-gamecam`,
    `below-dam-car-gamecam`: the game camera on the upstream face (swimming), on the crest road,
    in a boat above the dam, and on the road below it.
  - `below-dam-junction-car-gamecam`, `below-dam-junction-fixed`: the faulty junction itself.
    Before: almost the whole frame black.
  - `ctrl-core-lake-fixed`, `ctrl-miedzybrodzkie-fixed`, `ctrl-przegibek-fixed`: fixed control
    cameras over the core lake, Jezioro Międzybrodzkie and the pass.
- `before-reported.jpg`: the first single-shot run of the reported command. It loads fresh and
  does not reproduce the block.
- `live-before-core-street.jpg` (deployed game) and `after-core-street.jpg`: a core street at the
  same scene, showing that the change in normal weighting leaves ordinary asphalt looking the same.

Captures are stored as JPEG (quality 82) to keep the repository small.
