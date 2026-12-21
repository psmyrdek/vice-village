# Freezes while driving, shadows and trees that popped in

Measured in headless Chrome on an M4 Max: desktop 1728x1050 at DPR 2, mobile 390x844 with the CPU slowed 4 times. No physical phone was measured. "Before" is the released game (`--live`), and every run uses `--cold-shaders`, a player's first visit after a release; with warm shader caches the freezes do not show. One run of each.

Longest frame (ms), before and after

- Street lamps coming on at dusk, mobile: 2525 and 18
- Road up Żar, desktop: 147 and 19
- Road up Żar, mobile: 63 and 25
- Żywiec, desktop: 34 and 18
- Żywiec, mobile: 43 and 20

Loading from a cold cache takes 1 to 2.5 s longer (desktop 16.7 to 19.1 s, mobile 23.4 to 24.5 s, local dev server).

- `before-*`, `after-*`: `shadows-core` (Zarzecze), `shadows-town` (outside the core), `drive-forest` (road up Żar), same scenes.json
- `night-*`: lamps and headlights after the change
- `scripts/run.sh <label> [desktop|mobile]` with `OUT=<dir>`: the two drives; `show.py` prints the result
- `scripts/dusk.js`: the lamps and the headlights coming on
- `scripts/trace.js`: names the GL call and the object behind a slow draw
