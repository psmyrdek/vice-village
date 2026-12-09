# Perf optimization — verification captures

before/after pairs of the traffic GLB re-bake (quadric decimation to ≤45 k tris,
error budget 2 cm, micro-component drop, join per material). Each `*-original.png`
/ `*-optimized.png` pair is the **same frame**: same frozen game loop, fixed clock
(water phase, grain), fixed car layout and camera, time of day 13:00 — only the
GLB asset on disk differs between the two runs.

Pairs (pixel diff over the whole 1600×757 frame, threshold 8/255):

- `volvo-240-original.png` / `volvo-240-optimized.png` — mean 0.06/255, 0.23 % of
  pixels differ (the car's own silhouette + shading edges)
- `xiaomi-su7-original.png` / `xiaomi-su7-optimized.png` — mean 1.17, 2.21 %
- `subaru-xv-original.png` / `subaru-xv-optimized.png` — mean 0.69, 1.77 %
  (this is the 549 k → 45 k tris car; the diff stays inside its screen footprint)
- `bmw-m2-original.png` / `bmw-m2-optimized.png` — mean 0.74, 2.75 %
  (260 k → 45 k tris, 897 → 21 primitives)
- `vw-golf-5-original.png` / `vw-golf-5-optimized.png` — mean 3.4, 5.78 % (golf
  frame also contains several background traffic cars whose assets changed)

Everything outside the affected cars' footprints is bit-identical in every pair.

Whole-frame renderer stats, identical code + frozen frame, only assets swapped:

- original GLBs: 5 525 draw calls, 6 519 209 triangles (incl. 3 shadow passes)
- optimized GLBs: 1 134 draw calls, 3 598 056 triangles

Pipeline: `SIMPLIFY_ERROR=0.02 node scripts/optimize-traffic-glbs.mjs`
(idempotent, originals in git). Captures: headless Chrome via CDP with the game
loop frozen and `elapsedTime` + `performance.now()` pinned, so both runs render
the identical instant.
