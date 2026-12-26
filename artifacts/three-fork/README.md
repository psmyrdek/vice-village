# Three.js renderer experiment

The `before/` captures use 0f3508b. The `fork/` captures use the local r174
patch. Both sets have the same six files under the following folders.

- `desktop/` uses 1440 × 810 at DPR 1 and a 2 second CPU profile.
- `portrait/` uses touch at 390 × 844 and DPR 2.
- `landscape/` uses touch at 844 × 390 and DPR 2.

Each folder has `village.png` (Sportowa, clear afternoon) and `outside.png`
(Tresna, night and rain). See `scenes.json` for the two pinned scenes and
diagnostics. NPCs, weather particles and timed HUD messages can vary.

## Reproduce

Run from the root with a fresh output directory for each command.

```sh
npm run shot -- /tmp/vv-desktop/ --strict --scenes artifacts/three-fork/scenes.json --profile 2000
npm run shot -- /tmp/vv-portrait/ --strict --scenes artifacts/three-fork/scenes.json --mobile
npm run shot -- /tmp/vv-landscape/ --strict --scenes artifacts/three-fork/scenes.json --mobile --viewport 844x390
```

For the measurements below omit `--profile 2000` and add
`--eval @artifacts/three-fork/sample.js` to each command. The baseline uses
the original instance trimming, tree builder and streamer from 0f3508b with
stock Three.js. The mobile renderer updates distant shadows every fourth
frame. The single landscape screenshots caught different parts of that cycle,
so the comparisons use averages over 40 consecutive frames per scene.

## Results

- Desktop, Sportowa — 2,156,163 → 2,058,797 triangles (-4.5%), 710 → 721 calls.
- Desktop, Tresna — 1,659,683 → 1,485,296 triangles (-10.5%), 395 → 393 calls.
- Portrait, Sportowa — 924,732 → 875,000 triangles (-5.4%), 299 → 305 calls.
- Portrait, Tresna — 587,349 → 492,172 triangles (-16.2%), 214 → 207 calls.
- Landscape, Sportowa — 1,277,512 → 1,201,823 triangles (-5.9%), 638 → 632 calls.
- Landscape, Tresna — 772,892 → 679,815 triangles (-12.0%), 277 → 283 calls.

Each pair shows mean submissions per frame, baseline → fork. These are
single runs with live actors. The extra per-camera buffers trade memory and
CPU selection for fewer submitted vertices. No frame-rate multiplier can be
inferred from these counts. Mobile results use Chrome device emulation.
