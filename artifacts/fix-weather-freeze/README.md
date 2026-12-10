# Weather change freeze

Report: "something memory-related broken with weather changes, makes app freezing".

## Cause

Nothing leaked. Some weather changes rebuilt every lit shader in the scene. three.js puts the number of
visible lights into every lit shader, so a light that is shown or hidden produces a new program
for every material (about 50 programs). The boot prewarm (`prewarmLightShaderVariants()`, main.ts)
compiles only two light setups: everything off (day) and lamps plus headlights on (night).

- `src/vehicle/NissanSkyline.ts` and `src/vehicle/Bicycle.ts` `setHeadlights()` hid the headlight SpotLights.
  Daytime rain, storm or fog switches the headlights on while the street lamps stay off (`isDark()`),
  which gives a third setup.
- `src/world/SkyTrafficSystem.ts` hid the whole helicopter root between flights, and its searchlight
  SpotLight was inside it, so each arrival and departure added or removed one spot light.

Together these give S0/S1/S4/S5 spot-light counts by day, and none of them was prewarmed except the
first. The first time each combination came up it rebuilt about 50 programs: **3.7–8.3 s frames in headless
desktop Chrome** at a weather change (worse on a phone). The program count climbed 250 → 361 in 24 changes,
which is why it looked like memory.

## Fix

- Headlight SpotLights always stay visible and are switched by intensity only (Nissan, both bikes).
- The helicopter is hidden part by part and the searchlight stays in the scene at intensity 0.

Spot-light count is now constant (5), so the shader set depends only on the street lamps, and both
lamp states are already prewarmed. By day the shaders now loop over 5 spot lights at intensity 0;
night already paid this cost, so the worst-case frame is unchanged.

## Numbers (`weather-loop.js`, raw output in `runs/`)

| run | transitions | programs start → end | worst frame | lights |
|---|---|---|---|---|
| before, branch, desktop day, cycle (`c2`) | 24 | 251 → 361 | **7216 ms**, 3717 ms | S0/S4/S5/S1 |
| before, live main, desktop day/mobile cpu4/night, force | 60 each | 239 → 241 | 33–83 ms | S0/S4 (no helicopter flight came) |
| after, desktop day, cycle (`aDayCyc`) | 66 | 190 → 190 | 67 ms* | S5 |
| after, desktop morning, natural pick (`aDayNat`) | 66 | 190 → 190 | 67 ms* | S5 |
| after, mobile tier cpu×4 day (`aMobDay`) | 66 | 190 → 190 | 34 ms | S5 |
| after, desktop night (`aNight`) | 66 | 190 → 190 | 67 ms* | P10 S5 |
| after, mobile cpu×4 night (`aMobNight`) | 66 | 190 → 190 | 34 ms | P4 S5 |
| after, standing still (`aStill`) | 60 | 190 → 190 | 17 ms | S5 |

\* three runs shared the GPU in parallel; the run alone (`aStill`) never went above 17 ms.

JS heap goes up and down between 82 and 154 MB with no trend. No audio nodes and no DOM nodes are created
per change. Geometries creep up by about 40 over the first few minutes with or without weather changes
(a control run with no change: 811 → 845), so that comes from traffic and streaming, not the weather.
`__vv.frozen().drift` is empty. `npm run build` passes.

## Files

- `weather-loop.js`: soak test, `npm run shot -- --state <scene> --eval @file` with a `window.__WL={n,mode,blend,hold,drive}` prefix line.
  Modes: `cycle` (all six through the timed blend), `natural` (the game's own weighted pick), `force` (`apply({weather})`).
- `scenes.json`, `before/*.png` (live main), `after/*.png`: one capture per weather, 15:30, same scene. The only difference is the random rain streaks.
- Debug API added: `__vv.weatherTransition(next|null, blendSec, holdSec)` (WeatherSystem `debugTransition`).
