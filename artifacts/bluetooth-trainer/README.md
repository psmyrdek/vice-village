# Turbo trainer (Wahoo, Web Bluetooth)

Captures with a fake KICKR (`scripts/fake-kickr.js`) or `__vv.trainer()`; scenes in `scenes.json`
(prefix the first scene's `eval` with `fake-kickr.js`).

- `riding.png`: after pairing from the car, ul. Beskidzka, watts and cadence on the bike computer
- `panel.png`: the pairing panel after the browser's device list was closed
- `junction-core.png`: exits at ul. Jana Pawła II / Beskidzka, left picked with A, making room for an oncoming car
- `roundabout-zywiec.png`: an exit coming up in Żywiec (outside the core)
- `climb-przegibek.png`: 280 W on the 10 % climb, 11 km/h
- `trailhead-mtb.png`: choosing a trail at Gibki Park on the MTB
- `rides.png`: the recorded rides in the trainer panel, at the end of `scripts/rides.js` (recording, a stop, a reload, going on, the FIT file)
- `mobile.png`: phone, none of it offered
- `scripts/flow.js`: pairing cancelled, refused, done; `scripts/session.js`: traffic, map open, dropped link, dismounting, jumps, unpairing (run each after `fake-kickr.js`)
