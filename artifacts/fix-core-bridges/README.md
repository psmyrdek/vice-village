# Fix: core bridges (Żylica / ul. Beskidzka, Kalonka / ul. Żywiecka, Kalonka / Most kolejowy)

Before = deployed `main` (`--live`); after = this branch. Same `scenes.json`, viewport 1440x810, DPR 1, time 13:00, weather clear.

- `scenes.json`: all scenes (`npm run shot -- artifacts/fix-core-bridges/after/ --scenes artifacts/fix-core-bridges/scenes.json --state`)
- `probe.js`: terrain, deck, road surface, `__vv.ground()` and the topmost rendered surface along each bridge, the crossing (channel floor, water, deck, clearance), every mover standing on each deck, `frozen()`, `signAudit()`. `numbers-before-after.txt` = this branch before / after the change.
- `drive.js`: car, road bike, MTB and walker driven across both road bridges in both directions with `__vv.autopilot`, then each mover dropped into the river next to each bridge. Results: `drive-after.txt`.
- `render.txt`: draw calls / triangles per scene, before -> after.

| file | shows |
|---|---|
| `*-side`, `*-side-other` | each bridge from both banks, low |
| `*-aerial` | each bridge from above |
| `beskidzka-driver-a/b`, `zywiecka-driver-a/b` | the driver's view approaching from each end |
| `rail-track-a/b` | along the track onto Most kolejowy from each end |
| `beskidzka-aerial-mid-lod`, `*-far-lod` | same aerial with the player 1.4 km / 2.3 km away (expected "camera over 800 m" warning) |

Numbers at the river crossing (this branch, before -> after):

| bridge | channel floor | water | deck (driving surface) | deck above water | road ribbon there |
|---|---|---|---|---|---|
| ul. Beskidzka / Żylica | 9.40 | 10.65 | 14.02 -> 14.02 | 3.38 | 10.65 (in the water) -> 14.02 (on the deck) |
| ul. Żywiecka / Kalonka | 10.11 | 11.36 | 14.27 -> 13.07 | 2.91 -> 1.71 | 11.36 -> 13.04 |
| Most kolejowy / Kalonka | 7.45 | 8.70 | rail deck 8.76 (at the water) -> track bed 9.65, ballast 9.81 | ~0 -> 0.95 | ballast 7.6 (channel) -> on the deck |
