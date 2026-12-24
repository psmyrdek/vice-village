# Beskidzka at 28 km/h

Pairs in before/after folders show the same 39 ticks at 60 Hz with full left input from 28 km/h on ul. Beskidzka. The chase camera follows the resulting heading. The simulator pauses for the capture and resumes before the next scene.

- `roadbike.png` shows the road bike.
- `mtb.png` shows the mountain bike on the same road.

Run `npm run shot -- artifacts/bike-lean/after-desktop/ --strict --scenes artifacts/bike-lean/scenes.json`.
For portrait add `--mobile`, for landscape add `--mobile --viewport 844x390` and change the output directory.
Use `npm run test:handling` for settled lean, turn radius, braking and surface comparisons.
