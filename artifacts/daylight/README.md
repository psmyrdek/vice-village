# Daylight · Beskidzka to the pass

[Starting view before](before-desktop/start.png) · [Starting view after](after-desktop/start.png) · [Mobile after](after-mobile/start.png)

The target was the first drive in clear weather. The previous changes were most obvious on water at dawn. The comparison here starts with the production source at 6c228e3. To try it locally, run npm run dev and open [Sportowa](http://localhost:5173/?pos=-418,700&snap=1&time=15&weather=clear) or [Tresna](http://localhost:5173/?pos=2685,-2645&snap=1&time=15&weather=clear).

## Appearance and limits

- Existing tree shapes retain the measured height, species selection and trunk placement. A single procedural 256 px texture breaks up the crowns, with a second layer of shaded leaves behind them. The same cutouts affect the shadow map. Trunks and fruit stay solid. The distant forest keeps its simpler silhouette and uses an average tint. Trees still have stylized outlines, particularly conifers. The texture also covers bushes, the trail forest and roundabout pines. The tree and grass switches control the existing draws.
- The meadow has finer blades and patches of drying grass. On asphalt, exposed aggregate, the dusty edge and patch seams read from the chase camera. The asphalt finish applies only to the asphalt shader, leaving pavers, dirt, bridge decks, the pier and water with their existing finishes. Wetness still comes from the weather system.
- Shared house materials use deeper reveals, larger panes, stronger eave shade, more shuttered bays and warmer render. The roof tint limits violet in warm orthophoto samples. Wall colours are still generated. Custom landmark geometry and window layouts are unchanged.
- Lower, warmer daylight separates cast shadows from indirect sky light. Both shadow cameras and the sun disc follow the same daytime arc. Cloud, fog, rain and night still attenuate the light. The car uses the existing scene reflection maps, including when parked. All reflective materials using those maps see a broken ridge at the horizon. The panorama approximates the landscape. It cannot reflect passing vehicles or individual nearby houses. Streetlights still create bright highlights at night.
- The tree and grass materials, shadows, sky and environment lighting reuse their existing debug switches. No additional render pass, physics, placement, controls, UI, geography or villager changes. All movers see the same scene, including while wading, swimming, airborne, reversing or changing transport.

## Checks

Each before and after folder contains start (the normal driving HUD), sportowa, houses (on foot with the parked car), tresna, pass (MTB), lake (boat), lower (road bike in a storm below the dam) and night. Time and weather are fixed. Traffic, pass movement, dust and boat drift can differ. The after JSON includes the results from check.js. Each scene checks the shared crown texture and UVs, car paint and glass, frozen transforms, invalid pixels, normals and trees within 500 m. The checker caught the forest prewarm mesh using a distant proxy without UVs during development. It now uses the real spruce geometry and instance tint. Chrome emulates the phone. Physical devices and Safari remain unverified.

Run from the worktree root. For the phone captures append --mobile. For the phone performance run append --mobile --cpu 4 and substitute mobile for desktop in the destination and log.

```sh
D=artifacts/daylight
npm run shot -- "$D/after-desktop" --scenes "$D/scenes.json" --state --eval @"$D/check.js"
npm run shot -- "$D/after-bench-desktop" --scenes artifacts/next-gen/scenes.json --eval @artifacts/next-gen/bench.js --hitches --state 2>"$D/after-desktop.log"
node artifacts/next-gen/repeat.mjs --daylight
node artifacts/daylight/report.mjs
```

## Performance protocol

Each tier uses the same pinned scenes from ../next-gen/scenes.json and the same 120-frame samples in ../next-gen/bench.js. The first run of each version and tier is in the bench directories, with boot times from shot in the corresponding log. The interleaved runs in repeats.json use Vite to supply the original modules from Git on the before turns. The mobile benchmark includes fourfold CPU slowdown. Traffic and frame pacing vary and a fixed number of frames covers different distances on different runs.

The first version exceeded the desktop drive call budget (633 to 681) and the desktop boot and stationary JS budgets. Mobile drive hitches rose from 5 to 10. See medians.json. The two sun cameras now test the existing conservative boxes of the static batches after their bounding spheres pass. This skips shadow draws outside each light volume. The boxes cover the entire rise of streamed geometry. The test only applies to registered static meshes and the chunkCull switch controls it. The fixed Żywiec shot in cull.png and cull.json showed 627, 671, 627 calls with all batch culling on, off and back on. That check measures both the camera and shadow optimizations.

The final source can be checked with the following commands. The first comparison above documents an intermediate version. Running --daylight again on a newer checkout will replace its repeats. The --daylight-final run stores the first screenshot set per tier in refined-bench-* and the three runs per tier in refined.json. The final report compares their medians with the three original samples.

```sh
npm run shot -- artifacts/daylight/cull.png --pos 1335,2990,5 --time 13 --weather clear --state --eval @artifacts/next-gen/light/cull.js
node artifacts/next-gen/repeat.mjs --daylight-final
node artifacts/daylight/report.mjs --refined
```

## Final measurements

The numbers in each scene are draw calls, triangles and JS milliseconds. The first number in each comparison comes from 6c228e3. See final.json for the full results.

- Desktop boot went from 6880 to 7597 ms (+10.4%). Sportowa went from 745 / 2538883 / 6.0 to 765 / 2551709 / 8.1. The Tresna map went from 472 / 2639560 / 5.4 to 469 / 2638964 / 7.3. Żywiec went from 633 / 2264582 / 7.6 to 662 / 2253602 / 7.9. Drive hitches went from 78 to 5.
- Mobile boot went from 11080 to 11077 ms. Sportowa went from 305 / 1066772 / 6.0 to 309 / 1086068 / 7.0. The Tresna map went from 259 / 1063287 / 5.1 to 254 / 1063043 / 6.2. Żywiec went from 298 / 873555 / 6.4 to 306 / 877419 / 7.3. Drive hitches went from 5 to 0.
- The 5% budget is still open. Calls, triangles and drive hitches passed in both profiles. No new drive hitch cause appeared in the final trials. Desktop boot, stationary JS on both profiles and mobile drive JS exceeded the limit. Stationary hitches at Sportowa went from 9 to 0 on desktop and 9 to 10 on mobile. Map hitches went from 8 to 0 and 20 to 1 respectively. The desktop baseline drives recorded 87, 41 and 78 hitches. The revised drives recorded 8, 5 and 0. Hitch counts measure individual long frames relative to the recent median and cannot establish sustained frame rate.
- All sixteen final visual checks passed. The pass shot includes dust and the trail start sign in some frames. The sky scheduling, gameplay and mandatory road checks passed. The existing road report still lists 56 junctions without fillets and 326 height steps among other geometry findings. No road shape was edited.
