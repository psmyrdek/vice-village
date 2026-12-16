# Streaming at the Żywiec road crossing

Each directory contains street.png on the road south of Zarzecze, outside the central area. The car is just west of x = 0 where the game requests chunk -2_2. The before images use 07022d4. The after images use the sliced building and pavement builders. Traffic and pedestrians remain live.

Run from the root, replacing after with before when checking the original revision.

```sh
npm run shot -- artifacts/stream-slices/after-desktop/ --scenes artifacts/stream-slices/scenes.json --strict
npm run shot -- artifacts/stream-slices/after-mobile/ --scenes artifacts/stream-slices/scenes.json --mobile --strict
npm run shot -- artifacts/stream-slices/after-landscape/ --scenes artifacts/stream-slices/scenes.json --mobile --viewport 844x390 --strict
node scripts/road-check.mjs --fail
```

A temporary check at mount time counted 37 meshes in -2_2 on all six runs. A rolling 32-bit hash over position and index buffers, instance transforms and colours, and serialized colliders was 492908505 in each run. The temporary timers and hash are excluded from game code.

For that chunk the longest individual generator step from house placement through street furniture in Chrome was 13.8 to 4.5 ms in portrait, 10.5 to 10.0 ms in landscape, and 12.2 to 7.1 ms on desktop. These are single samples with JIT and GC noise. They exclude terrain, road surface construction and final mounting. They cannot establish a frame rate gain on Safari.

The map-wide road validator returned the same report as 07022d4 except elapsed time. Existing kerb and pavement findings are unchanged.

## Phone measurements

The local benchmark used the same older game revision 232487a for both drives, applying only the three builder and streaming files for the second drive. Safari viewport 402 × 714, pixel ratio 1.2, clear weather at 13:00, Żywiec route from metre 2010, measured from 45 to 170 m into the drive. The two drives ended within one metre. Traffic and villager placement vary.

- First full scene, 23.2 FPS, frame median 42 ms, p99 82 ms, maximum 106 ms, streaming maximum 69 ms, 6.06% over 50 ms.
- Full scene with the change, 24.8 FPS, frame median 41 ms, p99 55 ms, maximum 55 ms, streaming maximum 20 ms, 2.92% over 50 ms.

One pair of cold drives is indicative only. A warm baseline had a p99 of 56 ms. With the game loop paused before the second drive, 47 of 48 Safari animation frame intervals were 41 or 42 ms. The page remained loaded. The source of that cadence is unknown.
