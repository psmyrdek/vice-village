# Smart streaming and masked teleports

The design is described in AGENTS.md, under "Streaming" and "Jumps". In short:
- `src/world/StreamScheduler.ts` runs every lazy build as a sliced job: terrain tiles, chunk content (including the road surface from `roadNetwork.ts`), and the MTB trails' scenery.
- `relocate()` in `src/main.ts` runs every jump: the map jump, the trails jump, Backspace, and a save resumed where the world is not built yet.

## Files

| Path | What |
|---|---|
| `scenes.json`, `before/`, `after/` | Settled world in six scenes, before any code change and with the final code (before the merge with main): core road and aerial, Żywiec, dam aerial, Przegibek trailhead, trails aerial. |
| `teleport-scenes.json`, `teleport-desktop/`, `teleport-mobile/` | A teleport frame by frame: start, cover (the view frosts over), hold (frosted, nothing drawn), reveal (clearing), arrived. Also a hold at night in a storm, and a Backspace hold in fog. The toast in the reveal frames is left over from the previous scene's jump. |
| `check-scenes.json`, `merged-check/` | After merging main (`6944d59`, the road junctions): the Oczkowska/Krakowska junction and Żywiec. |
| `scripts/teleport-seq.js` | Seven map jumps across the basin and up to the pass. For each jump it records the ms until control returns, the hitches, and whether the mover is on the road. |
| `scripts/approach-pass.js` | The car driven by the autopilot up the Przegibek road, from 6.5 km before the pass. |
| `measurements/` | Hitch summaries: `before-*` is the code before this work, `after-*` the final code, `merged-*` the final code after the merge with main. |

## How the numbers were taken

Before and after use the same Vite dev server, the same scripts and `--hitches`:
- **Before:** a `git archive` copy of `4577168`. Its only change is `__vv.isJumping` added to the debug API.
- **Drives:** `node scripts/shot.mjs out/ --scenes artifacts/feature-switches/drive-scenes.json [--mobile --cpu 4] --hitches --eval @artifacts/round-4/scripts/drive-runs.js`
- **Teleports:** `--scenes` with one car scene at `[-418, 700]`, then `--eval @artifacts/smart-streaming/scripts/teleport-seq.js`.
- **Contention:** another agent's captures ran on the same machine during some of the after runs.

## Results

A hitch is a frame over 50 ms that is also more than 1.8 times the recent median. "Play" means outside the debug scene's own `apply` jump. Mobile is `--mobile --cpu 4`.

| Run | Before | After |
|---|---|---|
| Teleport sequence, desktop | 3 hitches; p99 18.2 ms; worst 219.7 ms (MTB scenery build) | 3 hitches; p99 17.6 ms; worst 153 ms (texture upload, see below). The first after-run had 0, worst 20.2 ms. |
| Teleport sequence, mobile | **42 hitches**; p99 71 ms; worst **972.7 ms** (the MTB trails built in one frame) | **0 hitches**; p99 17.6 ms; worst 36.5 ms |
| Teleport sequence, mobile, merged with main | | 0 hitches; p99 18 ms; worst 34.8 ms |
| Time until control returns | desktop 1.65 to 1.83 s; mobile 1.7 to 2.9 s | desktop 1.40 to 1.50 s; mobile 0.97 to 1.30 s |
| Żywiec run, desktop | 2 hitches (1 tile build 94 ms, 1 autopilot setup) | 2 hitches in play: 1 autopilot setup, 1 gap of 62 ms at 176 km/h with no JavaScript and no streaming in it (it reads as a GPU or idle gap) |
| Przegibek run, desktop | 2 hitches (MTB scenery build 307.8 ms, 1 autopilot setup) | 1 hitch (autopilot setup) |
| Żywiec run, mobile | 16 hitches (11 tile builds up to 98 ms, chunk builds up to 149 ms, texture uploads); p99 26.7 ms | 2 hitches: autopilot setup, and one 107 ms chunk build at the `apply` jump; p99 18.1 ms |
| Przegibek run, mobile | 9 hitches, **MTB scenery build 1065.8 ms**, tile builds up to 109 ms | 1 hitch (autopilot setup); p99 17.9 ms |
| Approach to the pass, mobile | 13 long frames, all corridor tile builds; worst 70.4 ms | **0**; p99 17.9 ms; worst 22.8 ms. The trails were queued 4.6 km out and built without a single long frame. |

Medal times are unchanged: Żywiec 123.5 to 123.8 s, Przegibek 375.2 to 375.4 s.

Notes:
- **The trails freeze.** It is visible in the mobile teleport sequence (972.7 ms → 36.5 ms) and in the before Przegibek run (1065.8 ms at the run's start). The approach drive only shows the corridor's tile stalls going away: its before run did not hit the trails freeze inside the counted window. In the after runs, the trails' jobs never take more than a few ms in a frame.
- **The remaining desktop teleport hitches** are not builds:
  - two texture uploads (+4 textures in one draw, 153 ms; then +1) when the view clears after the jump back into the core;
  - one shader program compiled at Oczków (65 ms).
  The streaming work in those frames was 0 to 8 ms. They did not occur in the first after-run, and which textures they were is not identified.
- **Remaining long frames in the after drives** are the autopilot's own setup (`debug-tool`) or the debug scene's direct jump (`apply`). A debug scene is not masked, so the solid chunk under the mover is finished at once there; a player's jumps are always masked.
- **Frames behind the veil** are counted under `masked` in the hitch summary and kept out of the frame times, because nothing is drawn in them.

## Settled world before and after

Mean pixel difference before → after (final code, before the merge), out of 255:

| Scene | Difference |
|---|---|
| core aerial | 2.3 |
| core road | 3.8 |
| dam aerial | 2.6 |
| Żywiec road | 1.8 |
| trails aerial | 1.6 |
| trailhead | 8.4 |

The run-to-run noise is about 2 to 3: traffic, wind and animation. The trailhead difference is the rider's pose and the wheels. The first after-run's Żywiec shot was captured while the chunk's road was still rising into place (10.7). Now nothing rises within 120 m of the mover or during a jump, and the scene waits for rising content to finish.

After the merge with main, the Oczkowska/Krakowska junction shots differ from main's own `artifacts/road-junctions/after/` by 2.5 (road) and 2.8 (aerial), the same noise level. Żywiec differs from the old before shot by 7.0 because main's new asphalt replaced the old road look. There were no page errors, and `__vv.frozen().drift` is empty.

## Teleport UX

- **Desktop map jump** (`teleport-desktop/`):
  1. Cover: the camera lifts off (0.5 s) and the view frosts over in its second half.
  2. Hold: nothing is drawn while the destination is built at 28 ms a frame, for at most 3.5 s.
  3. Reveal: the camera comes down behind the mover (0.8 s), the frost clears in the first 70 %, and the touchdown ring shows.
- **Phone, and Backspace on any device** (`teleport-mobile/`):
  1. Cover: the view frosts in place (0.22 s), with no flight over a valley that is still being built.
  2. Hold: the destination is built at 40 ms a frame, for at most 5 s.
  3. Reveal: the camera settles down from a little above (0.45 s).
- **The frost** is a 24-tap blur on desktop and 12 taps on a phone, done in MoodFilter's grade pass (no CSS filter). It drains the colour by 45 % and tints toward the fog's colour, so it follows the hour and the weather. At night in a storm the frozen frame is almost black.
- **No text** is added; the old "Przeskoczono" toast after a map jump is unchanged.
