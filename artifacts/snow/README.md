# Śnieg

Use **P** on desktop or **••• → Pogoda** on mobile. Snow follows fog, then the cycle returns to clear. To hold snow, open [Zarzecze](http://localhost:5173/?weather=snow&time=12) or [Przegibek](http://localhost:5173/?weather=snow&time=10&vehicle=mtb&pos=-3248,-8213,-104) after starting Vite.

Automatic weather can bring snow from overcast or fog. Cover builds over about 14 seconds of full snowfall. A full thaw takes about 45 seconds in dry weather and leaves damp roads. Manual changes preview the complete cover in 0.8 seconds. Debug scenes set the requested weather immediately.

- Wind carries flakes around the camera, with day and night lighting. Visibility drops, automatic lights come on and traffic slows. The precipitation mesh switches between rain streaks and snow. Snow alone has no rain sound, thunder or umbrellas.
- The same materials cover streamed terrain, shore, roads, paving, the dam road, bridge decks, Halny pier, trails, vegetation and procedural roofs. Wheel paths follow the road shader's existing wear pattern. They do not record each car's route.
- Full cover scales car and bike grip to 0.62. Wheels throw powder on land in place of mud or smoke. Skid marks and tyre squeal are suppressed on settled snow. The existing water, walking and swimming rules remain in effect. Boats stay afloat on open water.
- Cover changes shading and traction only. There are no snowbanks, frozen lakes, footprints, winter clothing or snow accumulating on vehicles, people and aircraft. Flakes use scene depth and a camera exclusion zone, without a roof or interior shelter simulation. The snow switch controls the falling flakes and surface shading. Grip and tyre effects follow the underlying weather.

## Verification

The before and after directories contain road (car), Tresna (road bike), pass (MTB), lake (boat) and night (foot) captures and states for each tier. They share inputs apart from overcast versus snow. Moving riders and traffic can shift between frames. The captures precede a refinement to flake timing and the manual crossfade.

```sh
D=artifacts/snow
npm run shot -- "$D/after-desktop" --scenes "$D/snow.json" --state --eval @"$D/check.js"
npm run shot -- "$D/after-mobile" --scenes "$D/snow.json" --state --mobile --cpu 4 --eval @"$D/check.js"
npm run shot -- "$D/controls.png" --weather snow --time 12 --state --eval @"$D/transitions.js"
npm run shot -- "$D/landscape.png" --weather snow --time 12 --state --mobile --viewport 844x390 --cpu 4 --eval @"$D/transitions.js"
node "$D/benchmark.mjs"
node "$D/benchmark.mjs" --repeat
```

All ten snow scenes reported 4,250 flakes, zero invalid pixels and zero bad normals. The switch disabled and restored precipitation without changing grip. Ignore hitch counters in the visual checks, which include synchronous debug readbacks. Use results.json for the timed drives.

The benchmark feeds Vite the changed source files from 305e467 for the baseline, then uses the working tree for both overcast and snow. Each profile runs the Żywiec autopilot for 120 frames with the existing bench.js. The second command adds two runs per condition, reversing the order on the middle trial. Boot is in milliseconds. Calls, triangles and JS milliseconds are frame medians. Distance varies with frame pacing.

## Drive results

Medians across three runs per condition. In each line the values are **original overcast → new overcast → new snow**. Only the two overcast samples compare identical weather. Snow adds precipitation, reduced visibility, automatic lights, different grip and tyre spray.

- Desktop boot in ms 7,635 → 6,928 → 8,106. Draw calls 628 → 625 → 602. Triangles 2,256,020 → 2,264,262 → 2,143,031. JS ms 8.9 → 7.4 → 9.8. Hitches 0 → 9 → 0.
- Mobile with CPU ×4 boot in ms 10,527 → 11,490 → 11,235. Draw calls 290 → 296 → 292. Triangles 870,621 → 868,093 → 853,492. JS ms 6.2 → 7.5 → 7.1. Hitches 28 → 4 → 10.

The 5% budget remains open for desktop overcast hitches, mobile overcast boot and JS, and snowy boot and JS on both tiers relative to original overcast. The desktop overcast trials recorded GPU or idle, geometry upload and debug tool hitches absent from the three desktop baseline runs. Those categories also occur in the mobile baseline. No new category appeared in the snowy runs. Frame pacing varied widely. Equal frame counts covered 43 to 96 metres. This comparison cannot isolate a single cause.

Both controls.json and landscape.json verify the thaw, renewed snow, storm, rain switch, clearing and manual weather cycle. The stills show the final snowy view. The camera checks cover representative scenes. Below-dam water, individual deck contacts, high-speed weather transitions and a physical phone were not independently tested.
