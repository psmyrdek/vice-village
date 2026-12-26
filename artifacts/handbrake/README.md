# High-speed handbrake

The six pairs use the same car, time, weather and controls. `stock/` is the
live build 148.1-8496bf9. `fixed/` uses the working tree. Each contains
`desktop/` (1440 × 810, DPR 1), `portrait/` (390 × 844, DPR 2) and
`landscape/` (844 × 390, DPR 2). Each folder has two views.

- `sportowa.png` shows turn-in on Sportowa in Zarzecze.
- `outside.png` shows turn-in on the S1 flyover outside the village.

`turn.js` starts at 120 km/h, pulls the handbrake and steers left for 32 ticks
at 60 Hz. The reported heading change is measured at the end of those ticks.
Use this short sequence to see initial rotation before the roadside gets in
the way. Use the handling test for a full slide and release on open ground.

```sh
npm run shot -- /tmp/hb-desktop/ --strict --scenes artifacts/handbrake/scenes.json --eval @artifacts/handbrake/turn.js
npm run shot -- /tmp/hb-portrait/ --strict --scenes artifacts/handbrake/scenes.json --eval @artifacts/handbrake/turn.js --mobile
npm run shot -- /tmp/hb-landscape/ --strict --scenes artifacts/handbrake/scenes.json --eval @artifacts/handbrake/turn.js --mobile --viewport 844x390
npm run test:handling
```

On the dry test pad at 60 Hz, steering for 0.25 s before a 0.65 s pull
at 120 km/h produced about 170° total heading change on the original build.
The fix produced 80° with 26° peak slip. The tests also exercise both turn
directions, reduced grip, countersteering and release at 30, 60 and 120 Hz.
