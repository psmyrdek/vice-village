# Mobile steering keys — before / after verification captures

Captured with headless Chrome (puppeteer-core, iPhone viewport 390x844 @ DPR 2,
SwiftShader WebGL) at the same spawn state, once the HUD became live:

- `steering-before.png` — `d13ffb8` (main): analog thumb pad (`#mobile-steer`
  with sliding knob) in the bottom-left corner.
- `steering-after.png` — branch tip: two left/right steering keys
  (`.mobile-steer-keys`) in the same spot; pedals and aux unchanged.

Each run waited for `#hud` to un-hide, for its control selector
(`#mobile-steer` / `.mobile-steer-keys`) and a 10 s settle for the arrival
title card to fade, with identical viewport, DPR and UA.
