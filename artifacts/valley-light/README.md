# Valley light

Each PNG has a matching JSON with the scene, game state, draw counts and debug checks.
The five scenes in scenes.json are Pogodna at 15 (pogodna), Nad Witem outside the
core at 15 (basin), Pogodna at 16:48 (gold), a garden view at 14 (garden), and
Nad Witem in light rain at 22 (night). Weather and initial poses are pinned.
Traffic, shadow refreshes, streaming and downhill movement can vary between frames.

- week-portrait reproduces 0d60305 from 18 December.
- before-portrait, before-landscape and before-desktop use db621e4.
- final-portrait, final-landscape and final-desktop use this change.
- weather uses weather.json with cold shaders. It covers backlighting (into-sun),
  the mountain road (pass), snow, fog, storm and overcast with shadows and clouds disabled.

Rebuild the periodic cloud texture with Node 24 and repeat the captures from the repo root.

```sh
node scripts/bake-clouds.mjs
npm run shot -- artifacts/valley-light/final-portrait/ --mobile --scenes artifacts/valley-light/scenes.json --strict --state
npm run shot -- artifacts/valley-light/final-landscape/ --mobile --viewport 844x390 --scenes artifacts/valley-light/scenes.json --strict --state
npm run shot -- artifacts/valley-light/final-desktop/ --viewport 1280x720 --scenes artifacts/valley-light/scenes.json --strict --state
npm run shot -- artifacts/valley-light/weather/ --mobile --cold-shaders --strict --state --scenes artifacts/valley-light/weather.json
```

All 41 captures have zero invalid pixels, invalid normals and frozen-object drift.
Pass also runs treeCheck(0,0,1700). Emulated phone captures are for visual review.
Benchmark on a physical phone before drawing conclusions about Safari frame times.
