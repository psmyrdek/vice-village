# Vice Village WebGL renderer

This is a local patch fork of Three.js r174 (MIT). The npm lockfile supplies
the exact upstream tree. The Vite plugin in `plugin.ts` checks
for revision 174 and applies `renderer.patch` in memory to the ESM
renderer before serving or bundling it. All Three.js examples use that same
module. Plain Node imports in offline data builders use the stock package.
There is no install hook or modification of node_modules.

- Each draw can select compact instance attributes for the current camera.
  The original mesh remains intact for bounds, raycasts and other views.
  The game opts in through `src/world/instanceRanges.ts`. Only static batches
  with matrix and optional RGB attributes and no instance-ID semantics qualify.
  Their parents can rise vertically. Never use this for moving actors or
  mutate the source attributes after registration.
- Empty instance draws exit before program selection, state setup and VAO
  binding. The renderer still runs its normal before/after callbacks.
- With an exact identity world matrix, the view matrix is already the model-view
  matrix and the winding stays positive. All other transforms use upstream math.

Each partially visible batch can allocate up to three additional matrix and
colour streams (normally camera plus two sun cascades). Visible indices are
compared each draw to avoid repacking unchanged streams. The mesh's dispose
event releases GPU buffers. The debug switch `instanceCull=0` draws every
instance of surviving batches. It bypasses selection and is **not** the original
r174 baseline, which also had the game's older prefix trimming.

On upgrade, regenerate the unified diff against `build/three.module.js`.
Check that the shadow pass still supplies a null scene, binding setup reads
only the supplied instance attributes and instancing flag, and disposal still
runs on streamed meshes. Run `node scripts/check-three-fork.mjs`,
`npm run build`, `npm run test:graphics` and the comparisons in
`artifacts/three-fork`.
