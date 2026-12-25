# Tree canopies

The comparison uses production 507780e (before) and this revision (after).
Each PNG has state, render counts and checks in its matching JSON. Mobile
runs use Chrome touch emulation. Traffic and shadow refreshes can vary.

- before and after use scenes.json. The oak grove is shown in daylight,
  snow and dusk. Other views cover apples, limes, poplars, the core from
  above, the MTB forest, and a car beyond the core.
- before-portrait and after-portrait use mobile.json. The landscape pair
  repeats these four views at 844x390. After shots use cold shaders.
- ride-portrait and ride-landscape use ride.json, resetting to the cyclist's
  camera on Pogodna. Compare to ../attics/{portrait,landscape}/pogodna.png.
  This scene runs separately to avoid inheriting a fixed forest camera.

From the repo root, use --live for the deployed baseline and add
--viewport 844x390 to --mobile for landscape.

```sh
node scripts/check-canopy.mjs
npm run shot -- artifacts/canopy/after/ --viewport 1152x720 --scenes artifacts/canopy/scenes.json --strict --state
npm run shot -- artifacts/canopy/after-portrait/ --mobile --cold-shaders --scenes artifacts/canopy/mobile.json --strict --state
npm run shot -- artifacts/canopy/ride-portrait/ --mobile --scenes artifacts/canopy/ride.json --strict --state
```

## Rendering workload

sample.json repeats the four portrait views. Each scene skips 12 animation
ticks and samples 48 successive frames via the debug API. frames.json stores
[draw calls, triangles] for each one. Run the command below twice, adding
--live and changing the output directory for the baseline. Compare the eval
arrays across the full sequence since not every frame updates both shadow
cascades. These are counts, not iPhone GPU timings.

```sh
npm run shot -- /tmp/vv-canopy-after/ --mobile --strict --state --scenes artifacts/canopy/sample.json
```
