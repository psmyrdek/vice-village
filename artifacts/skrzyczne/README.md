# Skrzyczne Corridor, Scenery, MTB Trails & Winter Slalom Verification

- `before/` & `before-mobile/` — Baseline captures before Skrzyczne.
- `after/` — Desktop verification (`play.json`): Zimnik approach, Schronisko PTTK Skrzyczne (`hut.png`), summit sign (`summit-sign.png`: 0 frozen drift, 0 NaN, 0 floating trees), winter slalom menu (`choose.png`), ski & snowboard runs (`ski.png`, `board.png`), weather/time restoration (`return.png`), and full map jump (`map.png`).
- `mtb-desktop/` & `mtb-mobile/` — Skrzyczne MTB trailhead and trails (*Pod Masztem*, *Malinowa*, *Zakosy*) on desktop and mobile.
- `winter-test/` — Finish-gate and mobile winter slalom captures.
- `lifecycle.js` — Automated E2E check of storm/night → winter snow/noon → restore and mode-switch cleanup.
