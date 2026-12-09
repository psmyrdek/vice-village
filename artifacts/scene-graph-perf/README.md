# Frozen scene-graph matrices — verification captures

`npm run shot -- artifacts/scene-graph-perf/<before|after>/ --scenes artifacts/scene-graph-perf/scenes.json --uncapped --wait 2000`
(1440×810, desktop tier, time and weather pinned). The change is not meant to be visible:
`before/` and `after/` should match apart from NPC traffic, which is not frozen in time.

- `village-day`, `village-night` — ul. Sportowa, 15:18 and 22:00
- `lakeside-day` — Wał w Zarzeczu, 13:00
- `outer-basin-day` — Zapora w Tresnej (streamed chunks), 13:00

Objects that recompute their matrix every frame: 4215 → 1748 of about 5040.
Time of the scene's matrix pass per frame, measured in one page by switching the change off
(`scene.updateMatrixWorld()`, 300 runs, village-day):

- desktop tier: 0.55 → 0.23 ms
- mobile tier, CPU slowed 4×: 1.75 → 0.70 ms

Headless Chrome on a desktop only; no phone was measured, and the frame rate on the desktop
did not change (the frame there is limited by GPU calls). Checks run after teleporting through
eight places (core, lakeside, outer basin and back), on the desktop tier by day and on the
mobile tier at night in a storm: every visible object's world matrix equals parent × local
(0 mismatches), and `__vv.frozen().drift` is empty.
