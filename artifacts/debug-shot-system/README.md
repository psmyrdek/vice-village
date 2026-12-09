# Debug and screenshot system — verification captures

Taken with the system this branch adds, on this branch: `npm run shot` driving
`window.__vv` in headless Chrome (GPU WebGL), time and weather pinned in every scene.

    npm run shot -- artifacts/debug-shot-system/ --scenes artifacts/debug-shot-system/scenes.json --state
    npm run shot -- artifacts/debug-shot-system/mobile-portrait.png --mobile --time 13 --weather clear

- `scenes.json`: the four scenes below, applied in one page load (1440 × 810, DPR 1).
- `car-default.png`: spawn on ul. Beskidzka, opening skipped, game camera, full HUD.
- `aerial-no-ui.png`: fixed camera at `(-300, 78, 900)` looking at the ul. Sportowa pitch, DOM layers hidden.
- `mtb-storm-overlay.png`: switched to the MTB through the F-key path, 21:00, storm, with the F3 read-out.
- `car-dam-no-ui.png`: back in the car, snapped to the road on Zapora w Tresnej (streamed chunk), DOM layers hidden.
- `mobile-portrait.png`: 390 × 844 at DPR 2 with touch emulation.
- `*.json`: the scene and the game state `__vv.state()` returned for each frame (`--state`).

There is no "before": the branch adds tooling and changes nothing a player sees.
Validation: `npm run build` passed; the page reported no errors in either run.
