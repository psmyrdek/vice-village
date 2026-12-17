# Góra Żar funicular

Each before/after pair uses the same scene at 10:00 in clear weather. Desktop is 1440×810 at DPR 1, portrait is 390×844 at DPR 2 and landscape is 844×390 at DPR 2. Traffic and the background simulation can vary.

- `lower.jpg` and `upper.jpg` show both station approaches before and after the change.
- `ready.jpg` shows the upper station after waiting for the car.
- `descent.jpg` and `arrive-bottom.jpg` show the downhill ride and automatic exit.
- `depart.jpg`, `ascent.jpg`, `loop.jpg` and `arrive-top.jpg` show the countdown, uphill view, passing car and summit exit.
- `closed.jpg` shows the station at 23:00.
- `after-desktop/right.jpg` and `after-landscape/left.jpg` show mouse and touch views through the side windows.

Run from the repo root. Use scenes.json on bfffeaa for the baseline and ride.json on the feature branch. Append `--mobile` for portrait or `--mobile --viewport 844x390` for landscape.

```sh
npm run shot -- .vv-debug/ride/ --scenes artifacts/funicular/ride.json --strict --state
npm run shot -- .vv-debug/check.png --vehicle foot --pos 3355,-6217,-10 --weather clear --time 10 --eval @artifacts/funicular/check.js --state --strict
npm run shot -- .vv-debug/look.png --vehicle foot --pos 3355,-6217,-10 --weather clear --time 10 --eval @artifacts/funicular/look.js --mobile --viewport 844x390 --state --strict
```

For the desktop right window, omit the mobile flags and reverse the pointermove offset in look.js. The tests seek the line clock between events with `__vv.funicular(seconds)` to shorten the runs. check.js exercises departure and arrival across frames, cancellation, exit lock, closing time and cleanup.

Lower station draw calls and triangles before → after

- Desktop 509 → 507 calls, 1,986,306 → 1,979,093 triangles
- Portrait 246 → 247 calls, 527,506 → 518,814 triangles
- Landscape 309 → 305 calls, 703,337 → 670,471 triangles
