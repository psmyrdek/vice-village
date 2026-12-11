# Village life: NPC villagers on foot

`src/world/Villagers.ts`: procedural villagers built from the same body parts as the player's walker (`CharacterParts`). There are no external assets: every mesh is generated in code, so there is no third-party licence to record.

## Files

| File | What |
|---|---|
| `scenes.json` | Before/after scenes (same viewport, DPR, time and weather pinned) |
| `before-desktop/`, `before-mobile/` | Captured before any code change (1440×810 DPR 1 / `--mobile` 390×844 DPR 2) |
| `after-desktop/`, `after-mobile/` | The same scenes with villagers |
| `extras.json`, `extras-desktop/`, `extras-mobile/` | After-only close-ups: bus stop, pier anglers, bleachers, light rain, night |
| `scripts/check.js` | Behaviour check: 25 s on foot in the centre (nobody in water, nobody inside an NPC car, crossings), then the car driven through, then frozen-matrix drift |
| `scripts/ram.js` | Drives the car straight at the chatting group outside the Mini Market: they must dodge |

Scenes in `scenes.json` inherit the state of the scene before them. `centre-night` and `centre-rain` follow `centre-day` at the same spot with no jump, so the daytime crowd is still there: surplus villagers only leave once they are out of view. `extras.json` → `night-fresh` jumps away and back, which shows the real night crowd. For scenes with an `eval`, the state JSON is read before the eval runs.

## Render cost (state().render, after vs before)

| Scene | Desktop calls | Desktop tris | Mobile calls | Mobile tris | Villagers d/m |
|---|---|---|---|---|---|
| centre-day | 904 → 933 | 2.99M → 3.22M | 423 → 444 | 1.45M → 1.52M | 34 / 16 |
| pitch-day | 551 → 580 | 2.68M → 2.91M | 235 → 256 | 1.08M → 1.15M | 34 / 16 |
| car-core | 569 → 598 | 2.80M → 3.03M | 232 → 253 | 1.15M → 1.23M | 34 / 16 |

There are 16 instanced part meshes, so the crowd costs at most 16 draws in the main pass plus 10 per shadow pass, whatever its size. Each villager is about 2.3k triangles. On mobile the draw-call counts jump between frames because the far shadow cascade only redraws every 4th frame. JS per frame on centre-day: desktop 3.3 → 3.4 ms, mobile 2.6 → 2.5 ms. The profile shows no villager function in the top 30.
