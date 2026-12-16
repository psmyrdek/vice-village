# Shadow and post-processing checks

The before directories include the streaming changes on 07022d4. The after directories also include per-instance rejection for static shadow casters and the smaller framebuffer allocation. Each desktop, mobile portrait and landscape pair contains street.png (outside Zarzecze at 13:00) and night.png (Zarzecze in a storm at 21:00). The route, camera heading, pixel ratio and weather are in scenes.json. Traffic, rain streaks and pedestrians vary between runs.

All six after scenes had zero invalid pixels, zero bad normals and no frozen transforms drifting. Both tiers passed the graphics recovery test, including background restore, resize and restart. A separate forced frame error displayed the restart dialog.

The mobile shadow check draws the same scene twice in one callback, forcing both cascades to update. The first draw bypasses the extra per-instance box checks and the second enables them. On the street the calls fell from 507 to 470 and submitted triangles from 1,135,960 to 1,127,022. At night the counts went from 498 to 481 and 1,325,311 to 1,317,879. Both shadow textures matched byte for byte in both scenes. These forced draws differ from normal gameplay with a staggered far cascade. Readback and the repeated CPU checks are for verification only. No iPhone frame rate improvement is inferred.

Run from the root using a fresh output directory for each capture.

```sh
npm run shot -- <dir> --scenes artifacts/render-cost/scenes.json --mobile --strict --eval '({drift:__vv.frozen().drift,nan:__vv.nanCheck()})'
npm run shot -- <dir> --scenes artifacts/render-cost/scenes.json --mobile --viewport 844x390 --strict
npm run shot -- <dir> --scenes artifacts/render-cost/scenes.json --strict
npm run shot -- <dir> --scenes artifacts/render-cost/scenes.json --mobile --strict --eval @artifacts/render-cost/verify-shadows.js
node scripts/check-hitches.mjs
npm run test:graphics
```
