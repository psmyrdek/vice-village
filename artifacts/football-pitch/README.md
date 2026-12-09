# ul. Sportowa football pitch verification

Captured from the running Vite dev build in headless Chrome with software WebGL,
1440 × 810 at DPR 1 (resampled to 1200 px wide for the repository). The chase
camera was frozen, the time of day pinned near 15:20, and the HUD plus every
other DOM layer hidden through the development inspection handle, so the frames
show the world only.

- `before-aerial.png`: the same vantage on `cdc5c67`, where nothing built the
  pitch — the graded pad alone.
- `after-aerial.png`: oblique from the south-east on this branch, camera at
  `(-300, 78, 900)` looking at the pitch centre `(-418, 1, 750)` — identical
  transform to the frame above. Striped turf and markings, both goals, the
  ball-catch fences, dugouts, bleachers and the four corner masts.
- `after-road.png`: low view from the north edge at `(-424, 8, 686)` looking at
  `(-418, 2.2, 752)`, i.e. just above the turf plane, across the near goal and
  the pavilion end — roughly what someone standing on the touchline sees.
- `checks.json`: scene-graph assertions read from the live page, plus pixel
  measurements of these frames (mean luminance and the share of white pixels).

The pair above compares directly: mean luminance 136.6 before against 136.4
after, and the share of near-white pixels rises from 0.082 % to 0.104 % — the
paint of the pitch markings, the only new bright geometry in frame.

A third mast-level vantage was captured and dropped: the camera sat below the
turf plane there, so the frame showed sky and mast bases rather than the pitch.

Validation: `npm run build` (`tsc && vite build`) passed with no errors, and the
runtime probe in `checks.json` reports `football-pitch in scene: false` on
`cdc5c67` against the numbers in this file on the branch.
