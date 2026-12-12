# Villagers: surplus going home, no clipping, no chat groups of one

Three fixes in `src/world/Villagers.ts` (plus the debug read-out in `src/debug/DebugApi.ts` / `src/main.ts`).

## Files

- `scenes.json`: before / after captures (time and weather pinned; core, Żywiec ul. Sienkiewicza, Pietrzykowice, Tresna; night and storm on the same spot with no jump).
- `before-desktop/`, `before-mobile/`: captured before any code change (1440x810 DPR 1 / `--mobile`).
- `after-desktop/`, `after-mobile/`: the same scenes on the fixed code. The game camera mostly shows the street ahead, so the numbers below carry the evidence, not the pictures.
- `scripts/crowd.js`: bug 1. Per place a fresh 14:00 crowd, then night (22:00) or a storm on the spot; count / desired / leaving over 1800 frames, and the removal tally.
- `scripts/clip.js`: bug 2. Six places, three phases each (14:00, 21:00, storm), every villager sampled every 5 frames against the static boxes and guardrail segments: `inside` and `crossing` (the step since the last sample enters or passes through a solid). Leaving a seat inside a shelter's box is counted apart (`seatExit`).
- `scripts/chat.js`: bug 3. Six places at 14:00 and 21:00, 4 fresh crowds each, read at 30 / 300 / 900 frames: chat group sizes and lone chatters.
- `scripts/states.js`: rule 4 (leaving ends on vehicle change, `villagers('clear')`, a jump) and the drive from the core out to the fields.
- `before-crowd.json`, `before-chat.json`: the original code with only the removal tally added (no behaviour change).
- `before-clip.json`: the deployed game (`--live`, main) scored with the final `clip.js`. `before-clip-first-scoring.json`: the first run on the local original code, scored before `seatExit` existed (its 34 hits are all people getting up from bus shelter benches).
- `after-crowd.json`, `after-chat.json`, `after-clip.json`, `after-states.json`: the same scripts on the fixed code.

## Numbers

### Bug 1: the crowd when fewer are wanted (crowd.js, desktop tier)

`count / desired` after the change at 0 / 300 / 600 / 1800 frames; `inView` = removed while drawn in front of the camera (< 30 m / 30-80 m / > 80 m).

- Core centre, night: before 13/6, 13/6, 13/6, 7/6 (stays at desired+1); in view removed 0 / 6 / 9. After 10/6, 8/6, 8/6, 7/6 (one walker still going home); in view 0 / 0 / 0.
- Core centre, storm: before 15/14 all the way, in view 0 / 2 / 6. After 18/14, 16/14, 14/14, 14/14; in view 0 / 0 / 3.
- Żywiec Sienkiewicza, night: before 13/6, 10/6, 8/6, 7/6; in view 0 / 3 / 11. After 20/6, 6/6, 6/6, 6/6; in view 0 / 0 / 1; 14 went in at a door.
- Żywiec, storm: before 15/14 throughout, in view 0 / 0 / 8. After 22/14, 17/14, 14/14, 13/14; in view 0.
- Pietrzykowice, night: before 13/6, 11/6, 7/6, 7/6; in view 0 / 2 / 15. After 20/6, 9/6, 8/6, 6/6; in view 0; 14 at a door.
- Pietrzykowice, storm: before 14/14 throughout, in view 0 / 0 / 16. After 24/14, 17/14, 14/14, 14/14; in view 0.
- Tresna, night: before 6/4, 5/4, 5/4, 5/4; in view 0 / 2 / 3. After 10/4, 6/4, 4/4, 4/4; in view 0.
- Tresna, storm: before 10/9 throughout. After 15/9, 12/9, 11/9, 9/9; in view 0.

Before, the surplus stuck at desired + 1 and the people who did go were taken off at 72 m from the mover even in plain view (`inViewMid`, 30-80 m). After, nobody is removed within 80 m in front of the camera. The few `inViewFar` are people more than 136 m away (0.8 x draw distance). "After" starts higher at frame 0 because out-of-sight removal is now driven by the camera cone instead of a 72 m radius, so people in the picture stay and walk off instead of vanishing.

### Bug 2: clipping (clip.js)

- Before (deployed main): 41,972 samples; 1 villager walked through a D-6 sign post (Pietrzykowice, 1 inside + 1 crossing). Earlier run on the local original code: 46,734 samples, 34 hits, all people getting up from a shelter bench (now `seatExit`).
- After: 46,624 samples, 0 inside, 0 crossings at all six places (core centre, Staszica, Żywiec, Pietrzykowice, Tresna, Oczków); 33 seat exits, all through the shelter's open front.

Clipping was rare in these runs. The fix is structural, so it does not depend on the sample: every step is now tested against the solids.

### Bug 3: chat groups (chat.js)

- Before: 279 group observations, 198 of them a single person in the chat pose; no group of three ever (Żywiec 14:00: 33 of 42 alone, Pietrzykowice: 57 of 96, core centre: 24 of 24).
- After: 249 observations, 0 alone (93 pairs, 156 threes).

### Rule 4 and the drive (states.js)

Night on the spot: 4 leaving after 60 frames. They carry on after the switch to the car (the camera moved, so they went out of the picture and were removed: 6/6, 0 leaving). After `villagers('clear')`: 0 leaving. After a jump to Żywiec: 0 leaving, 6/6. On the drive from the core to the fields (debug steps of 20 m, about 70 km/h), the count followed desired down to 4 with 0 removed within 80 m in view (4 removed beyond 136 m, 5 out of frame, 119 beyond despawn range).

`state()` reported no page errors in any run. `npm run build` passes.
