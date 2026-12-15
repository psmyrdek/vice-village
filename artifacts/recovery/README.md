# WebGL recovery at Tresna dam

Each pair uses the same scene, viewport and DPR. The script deliberately loses and restores the context, then waits three seconds. The console error for the injected loss is expected. These captures test recovery only.

- before-desktop/dam.png and before-mobile/dam.png show the stuck restart dialog after Chrome restored WebGL. The frame counters stayed at 173 and 162.
- after-desktop/dam.png and after-mobile/dam.png show resumed play. The counters advanced from 176 to 214 and 172 to 213, respectively.

Reproduce with the commands below. Use another output directory for the baseline.

```sh
npm run shot -- artifacts/recovery/after-desktop/ --scenes artifacts/recovery/scenes.json --eval @artifacts/recovery/restore.js
npm run shot -- artifacts/recovery/after-mobile/ --mobile --scenes artifacts/recovery/scenes.json --eval @artifacts/recovery/restore.js
```

Run `npm run test:graphics` for repeated loss, visibility, rotation, frame scheduling, saved position and restart assertions. Run `npm run test:preload` for the two-release Pages simulation. All tests run locally with the production Sentry transport disabled.
