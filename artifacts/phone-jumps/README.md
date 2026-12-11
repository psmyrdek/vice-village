# Phone map jumps: frost at night, touchdown ring, controls during a jump

Three bugs on phone map jumps (`relocate()` in `src/main.ts`):

1. At night in a storm the frosted frame was almost black: the veil tinted towards the fog's colour, which is near black at night.
2. The cyan touchdown ring showed as a wide band across the road behind the car during the phone's reveal.
3. "Wysiądź" (and the pedals and steering) stayed on screen during a jump, but did nothing.

## Files

- `scenes.json`: the scenes used for both "before" and "after", one page load per device.
  - Portrait: `--mobile`, 390x844 at DPR 2.
  - Landscape: `--mobile --viewport 844x390`.
  - Desktop: the default 1440x810.
  - Every scene pins the time and the weather.
- `scenes-ring.json`: the same jump, frozen later in the reveal, when the desktop ring is at its widest.
- `scripts/helpers.js`: passed as `--eval @…` to every run. It installs `window.__pj`:
  - `controls()`: what the touch layer shows, read from the DOM, so it also works on the old code.
  - `jumpTo(x, z, pred)`: a map jump that is stopped with `__vv.jump({ freeze: true })` once `pred` holds. On the old code, which has no freeze, the jump keeps running.
  - `arrive()`: waits until control comes back.
- `scripts/luma.mjs`: the mean sRGB luma of the middle of each capture, with the HUD bands left out.
- `before/`, `after/`: one folder per device: `portrait/`, `landscape/`, `desktop/`. Each `.json` holds the scene's state and its eval result.
  - The PNGs of scenes 7–12 are kept for portrait only. On desktop they show no touch controls, and landscape repeats portrait. Their assertions are in the `.json` files for every device.

How to run it again:

```bash
node scripts/shot.mjs artifacts/phone-jumps/after/portrait/ --scenes artifacts/phone-jumps/scenes.json --mobile --state --eval @artifacts/phone-jumps/scripts/helpers.js
```

The "before" captures were taken on `cae929d` before any code change.

The old code has no `jump({ freeze })`, so its reveal frames were taken a few frames later than the "after" ones. In `before/desktop/r*` the flight had already come down to the asphalt.

## Scenes

- `0-night-start`: the car at ul. Sportowa (core), at 22:00 in a storm.
- `1-night-hold-zywiec`: a jump to Żywiec (outside the core), held behind the frost.
- `2-night-reveal-core`: a jump back to the core, frozen at veil 0.74 in the reveal.
- `3-night-arrived-zywiec`: after a jump to Żywiec, once control is back.
- `4-day-start`: 13:00, clear.
- `5-day-hold-dam`: a jump to Zapora w Tresnej (outside the core), held.
- `6-day-reveal-oczkow`: a jump to Oczków (outside the core), in the reveal.
- `7-mtb-hold`, `8-roadbike-hold`, `9-foot-hold`, `10-boat-hold`: what the controls offer before, during and after a jump, for every mover. A jump from the boat leaves it floating and switches to the car.
- `11-car-takeover`: one jump is taken over by another while it is held, and again while it reveals. Then the scene waits for the end.
- `12-car-apply-ends-jump`: a debug scene (`apply`) ends a jump while it is held.
- `r1-day-reveal-late-oczkow`, `r2-night-reveal-late-zywiec` (`scenes-ring.json`): later in the reveal. On desktop this is the flight coming down, with the ring around the car.

## Results

Mean luma of the middle of the frame (portrait / landscape / desktop):

- Night, storm, frosted (hold):
  - Before: 0.100 / 0.089 / 0.054. That is darker than the unfrosted night frame (0.110 / 0.090 / 0.080).
  - After: 0.297 / 0.282 / 0.216.
- Night reveal:
  - Before: 0.124 / 0.099 / 0.106.
  - After: 0.276 / 0.246 / 0.202.
- Day, frosted (hold):
  - Before: 0.514 / 0.600 / 0.561.
  - After: 0.522 / 0.604 / 0.562.
  - So by day the frost is unchanged: there is no lift, the frost takes the fog's own colour, and nothing goes white.

`__vv.jump().frost`:

- Night: `{ color: [0.25, 0.29, 0.35], lift: 1 }`.
- Day: `{ color: [0.49, 0.77, 0.96], lift: 0 }`.

`__vv.jump().ring`:

- Phone reveal: `null` (portrait and landscape, scenes 2, 6, r1, r2).
- Desktop flight reveal: `{ opacity: 0.74, radius: 5.08 }` in r1.

Controls during a jump, after the fix, from `__pj.controls()`:

- Every mover (car, road bike, MTB, on foot, boat → car), while held, in the reveal, and after a jump is taken over in hold or in the reveal:
  - `{ interact: null, pedals: false, steer: false, aux: false, map: true, camera: true, menu: true }`.
- After the jump ends, and after `apply` ends one: the same as before the jump.
  - Car and boat → car: `Wysiądź`.
  - Bikes: `Zsiądź`.
  - On foot: the prompt for whatever is in reach.
  - The pedals and steering show again.
- Before the fix, every one of these showed `interact: "Wysiądź"` / `"Zsiądź"` and `pedals: true` all the way through the jump.
