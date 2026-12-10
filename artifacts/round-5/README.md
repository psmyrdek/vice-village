# Round 5: one client-side save, Osiągnięcia

Captures (1440x810 desktop; phone = `--mobile` 390x844 portrait, 844x390 landscape):

- `desktop-unlock-after-run-fog.png`: car segment run in fog; "Jak we mgle", "Szybciej niż PKS" and others were earned mid-run, queued, and shown only after the finish (first card on show, run result still up).
- `desktop-unlock-lake-crossing.png`: "Na drugi brzeg" earned by driving the boat across the lake (turquoise paint opened).
- `desktop-unlock-card-night.png`, `phone-portrait-unlock-card-night.png`, `phone-landscape-unlock-card-night.png`: the card at 22:30 (earned through `__vv.achievements({ earn })`, the play path).
- `desktop-map-achievements.png`, `phone-portrait-map-achievements.png`, `phone-landscape-map-achievements.png`: the list on the full map (🏆 counter above the paints), earned and locked with progress.
- `before/`, `after/`: map-open render cost at the same scene (`scenes-cost.json`).

Tests (`tests/`, run with `npm run shot -- <dir> --state --scenes tests/<file>.json`):

- `save-scenes.json`: migration from the old keys, corrupt save, newer-version save, throwing storage; results in `tests/out` when run.
- `play-scenes.json` (built by `make-play-scenes.mjs`): achievements through real driving (fog segment, dam crest, lake crossing, pass by road bike at night), teleports adding no distance, two-tab merge, persistence across reload; results in `tests/play/*.json`.
- `counter-scene.json` (`make-counter-scene.mjs`): another tab's write before its storage event; the next write adds this tab's own distance on top.
- `capture-scenes.json` (`make-capture-scenes.mjs`): the captures above.
