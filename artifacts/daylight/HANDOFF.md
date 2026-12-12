# Daylight handoff

The local feat/next-gen branch includes the production versioning and sky-test fixes from 6c228e3. See README.md and final.json for the visuals and remaining budget misses. No push or merge for this pass.

Start with CPU profiles of Sportowa and the Tresna map in the original and revised versions under identical load. The first desktop Sportowa samples show render submission moving from 3.38 to 5.84 ms and simultaneous changes in traffic and colliders, which were untouched. Isolate the cutout leaf material, shadow filtering and GPU waits before changing geometry. The lighting uses both solar cameras. Keep the two shadow passes and the sky direction aligned. Run scripts/shot.mjs via npm run shot and keep the original workload and hitch thresholds. Recheck the phone drive and desktop boot before release.
