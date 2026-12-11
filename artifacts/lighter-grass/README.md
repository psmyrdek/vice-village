# Lighter grass

The meadow grass (`src/world/Vegetation.ts`) is drawn every frame by the vertex shader
(hashes, four noise lookups, texture reads and wind per vertex), so its vertex count is its cost.
Trees, bushes and reeds are unchanged.

- Blade tufts: 9 → 6 blades on desktop, 6 → 4 on mobile, each a little wider so the meadow
  stays full. Outer ring a little coarser (cell 1.65 → 1.85 m desktop, 1.8 → 1.9 m mobile).
- Meadow plants (seed stalks and wildflowers) are a separate instanced mesh, drawn only in the
  inner rings (desktop: within 52 m, mobile: within 15 m) and lighter (desktop 1 stalk + 2
  flowers instead of 2 + 3; mobile 1 + 1 instead of 1 + 2). Farther out a flower was a few pixels.

Measured at the core meadow (-300, 500), on foot, 15:00, clear (`state().render.triangles`;
grass = total minus `--features grass=0`, which also hides bushes and reeds):

- desktop: grass about 1.64 M → 0.93 M triangles (-43 %), scene 3.23 M → 2.52 M
- mobile tier: grass about 0.42 M → 0.21 M triangles (-50 %), scene 1.29 M → 1.08 M

Frame rates were not compared: other captures were running on the machine at the same time.

Rule 7: grass is the same everywhere (core, outer basin, corridor); the change is per tier only
in how much is drawn, nothing in what exists or how it behaves. No grass in water or on roads,
as before.

Files (same `scenes.json`, 1440x810 DPR 1 desktop, `--mobile` phone): `before/`, `after/`,
`before-mobile/`, `after-mobile/`: `core-meadow-foot`, `core-meadow-high`, `outer-meadow-low`
(Pietrzykowice fields, outside the core), `corridor-foot` (Przegibek), `outer-car`.
