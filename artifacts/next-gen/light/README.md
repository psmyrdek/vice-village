# Light over the valley

Try [sunrise by boat](http://localhost:5173/?pos=1100,-300,-114&vehicle=boat&time=6.85&weather=clear) or [a storm in Żywiec](http://localhost:5173/?pos=1341,3064,19&time=16&weather=storm) with npm run dev.

[Before dawn lighting](before-desktop/dawn.png) · [New dawn lighting](after-desktop/dawn.png) · [Cloudy evening on a phone](after-landscape/evening.png) · [Night in Tresna](after-mobile/night.png)

- The sky, sun and cloud banks share one dome. The horizon takes the fog colour, the sun lights cloud edges, and clear nights reveal a fixed procedural star field. The stars are decorative. The clouds debug switch now hides the entire dome including the sun. The mood switch controls the revised grade, lighter vignette and grain.
- Both lakes have more colour near the camera and finer highlights. Rain raises their base roughness together. The river keeps its own material. Reflections approximate the sky colour and light direction. There is no second scene render.
- Core and streamed asphalt use the same wetness value, including roads that load during a storm. Water darkens worn patches unevenly and leaves markings legible. The separate bridge asphalt receives the simpler uniform wet treatment. Grass, pavers, pier boards and dirt keep their own materials.
- The changes follow the material and camera everywhere, including the pass and below the dam. They apply equally on foot, on either bike, in a car or boat, at rest or moving, and around parked vehicles and NPCs. Existing weather controls drying. Vehicle changes and relocation create no new persistent effects. Physics, collision, water levels, actors and UI are unchanged.

## Captures

Each before and after folder contains road (Sportowa), dawn and evening (lake), pass (Przegibek), night (Tresna) and rain (on foot) from scenes.json. Traffic, wind and cloud movement can vary. The check folders add starlight, lower (road bike below the dam), mist, wet-road and dry-road. The state checks cover both lake materials, asphalt presence, invalid pixels, normals and frozen transforms. Chrome mobile emulation does not establish physical phone or Safari performance.

Run from the worktree root. For landscape use --mobile --viewport 844x390. For portrait use --mobile --cpu 4.

```sh
D=artifacts/next-gen/light
npm run shot -- "$D/after-desktop" --scenes "$D/scenes.json" --state
npm run shot -- "$D/check-mobile" --scenes "$D/weather.json" --state --eval @"$D/check.js" --mobile --cpu 4
node artifacts/next-gen/repeat.mjs --light
node artifacts/next-gen/compare.mjs --light
node artifacts/next-gen/compare.mjs --light --previous
```

## Performance

All trials use the parent folder’s scenes.json, bench.js and npm run shot with --hitches. Each scene samples state().render over 120 frames. Each line gives median draw calls, triangles and JS milliseconds over three page loads. The drive uses the Żywiec autopilot. Mobile includes 4× CPU slowdown. The same number of frames can cover different ground, with different traffic and streamed objects in view.

### First series

The original baseline predates the gameplay work. The first graphics pass is in initial.json. The previous gameplay revision is also available for comparison with --previous.

- Desktop boot went from 8059 to 6930 ms. Sportowa went from 761 / 2543659 / 7.9 to 761 / 2544075 / 5.5. Tresna map went from 497 / 2646367 / 6.9 to 495 / 2646071 / 5.5. Żywiec went from 731 / 2250666 / 7.9 to 716 / 2257590 / 7.6. Drive hitches rose from 0 to 39. Stationary hitches rose from 0 to 20 and 0 to 6.
- Mobile boot went from 11990 to 10996 ms. Sportowa went from 306 / 1069138 / 7.8 to 307 / 1068968 / 5.5. Tresna map went from 261 / 1065804 / 6.8 to 258 / 1065700 / 5.0. Żywiec went from 341 / 879911 / 8.8 to 369 / 887319 / 7.0. Drive hitches fell from 22 to 10. Stationary hitches rose from 0 to 2 and 0 to 26.

Desktop drive hitches and mobile drive calls (+8.2%) missed the requested limit here. In the first desktop drive, the longest GPU or idle stall lasted 150.2 ms with 4.7 ms of JS. The capture cannot distinguish GPU cost from scheduling delays.

### Alternating trials

Before adding scenery culling I alternated the six original graphics modules from d0fe1ab with the first graphics pass, three times per tier. No gameplay or benchmark settings changed. See pairs.json for every trial and node artifacts/next-gen/compare.mjs --pairs for medians. Repeating with node artifacts/next-gen/repeat.mjs --pairs compares d0fe1ab to the current source and replaces that file.

- Desktop boot went from 7207 to 7113 ms. Sportowa went from 757 / 2544389 / 8.6 to 755 / 2542895 / 8.5. Tresna map went from 498 / 2646459 / 7.2 to 494 / 2646067 / 7.1. Żywiec went from 693 / 2257631 / 7.8 to 708 / 2233404 / 8.1. Drive hitches went from 1 to 0. Stationary hitches went from 9 to 4 and 8 to 0.
- Mobile boot went from 10708 to 11128 ms. Sportowa went from 307 / 1069048 / 5.0 to 306 / 1069326 / 5.7. Tresna map went from 262 / 1066004 / 4.5 to 262 / 1066062 / 4.6. Żywiec went from 308 / 888625 / 6.2 to 369 / 888281 / 7.2. Drive hitches went from 7 to 23. Stationary hitches stayed at 1 and 5.

The paired desktop median passed. One desktop drive recorded geometry uploads, a category also seen on mobile before the change. Mobile missed the limit on Sportowa and drive JS, drive calls and drive hitches. The old mobile drive covered a median of 46.2 m and the new one 91 m. Sampling draw calls along the route showed a jump from 307 at 33.8 m to 366 at 51 m, mostly in the scenery.

### Final graphics with tighter visibility checks

Roads, buildings and street furniture in the village and streamed chunks now use the actual bounds of their meshes before submission. Each camera, including the mirrors, gets its own test. Batches beyond the view or 60 m past full fog coverage are skipped if they also lie outside the shadow area. Terrain and the distant relief remain. The bounds include the rise of new scenery. This affects drawing only. The chunkCull debug switch disables this test.

The first final trial is in the bench folders. All three are in measurements.json. Use --light with compare.mjs for the original baseline and add --previous for the gameplay revision.

- Desktop boot went from 8059 to 7127 ms. Sportowa went from 761 / 2543659 / 7.9 to 741 / 2538669 / 6.2. Tresna map went from 497 / 2646367 / 6.9 to 469 / 2638952 / 5.7. Żywiec went from 731 / 2250666 / 7.9 to 657 / 2221576 / 5.4. Drive hitches went from 0 to 4. Stationary hitches went from 0 to 11 and 0 to 10.
- Mobile boot went from 11990 to 10933 ms. Sportowa went from 306 / 1069138 / 7.8 to 308 / 1067206 / 5.2. Tresna map went from 261 / 1065804 / 6.8 to 259 / 1063287 / 5.2. Żywiec went from 341 / 879911 / 8.8 to 309 / 872735 / 6.5. Drive hitches went from 22 to 37. Stationary hitches went from 0 to 8 and 0 to 6.

Switching chunkCull on, off and back on in one phone scene gave 295, 303 and 295 calls (cull.json). In the first desktop and mobile drives respectively, 12 of 15 and 34 of 37 hitches were classified GPU or idle. No drive cause was new across both platforms. Desktop alone logged stalls in categories previously seen on mobile. **The historical comparison fails the hitch budget on both tiers.** The graphics work reduced submission cost but the measurements do not establish smoother frame delivery.

```sh
npm run shot -- artifacts/next-gen/light/cull.png --mobile --cpu 4 --pos 1335,2990,5 --time 13 --weather clear --state --eval @artifacts/next-gen/light/cull.js
```

### Final matched control

Run node artifacts/next-gen/repeat.mjs --control then node artifacts/next-gen/compare.mjs --control. This interleaves the original 2b5d990 and cf48741 sources in ABBAAB order per tier and stores all twelve trials in control.json.

- Desktop boot went from 7168 to 7242 ms. Sportowa went from 755 / 2543117 / 8.7 to 751 / 2539815 / 7.0. Tresna map went from 495 / 2646115 / 7.7 to 471 / 2639096 / 6.5. Żywiec went from 729 / 2283216 / 9.0 to 644 / 2253442 / 7.2. Drive hitches went from 0 to 39. Stationary hitches went from 2 to 1 and 0 to 3.
- Mobile boot went from 11230 to 11058 ms. Sportowa went from 310 / 1070028 / 5.5 to 307 / 1067192 / 6.0. Tresna map went from 261 / 1066012 / 5.8 to 259 / 1063287 / 4.2. Żywiec went from 341 / 884921 / 7.6 to 295 / 858707 / 5.9. Drive hitches went from 8 to 5. Stationary hitches went from 0 to 32 and 25 to 12.

**Open performance work.** This control missed the desktop hitch budget and mobile Sportowa JS (+9.1%). No new category of drive hitch appeared on either tier in this comparison. The desktop baseline logged 0, 59 and 0 hitches and the changed version logged 0, 39 and 51. Attribution remains uncertain. The phone drive passed in this comparison but missed in the historical one. All ten supplementary checks passed with zero invalid pixels, bad normals or transform drift. No physical phone or GPU trace was available.
