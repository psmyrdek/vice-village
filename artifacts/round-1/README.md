# Round 1: Odkrycia (places to discover)

16 real places around Jezioro Żywieckie (`src/world/Discoveries.ts`) are recorded the first time the player reaches them in any vehicle or on foot. Progress is saved in localStorage. Captures were made with `npm run shot` at 1440x810, DPR 1 (desktop), and with `--mobile` (390x844, DPR 2) or `--mobile --viewport 844x390`.

| File | What it shows | Scene |
|---|---|---|
| `before-hud.png` | HUD before the change (no goal on screen) | `--pos -234,232 --snap --time 15 --weather clear` |
| `after-chip.png` | Counter `★ 0/16` and an arrow with the distance to the nearest place; `?` marker on the minimap | `--pos -650,300 --snap --time 15 --weather clear` |
| `after-card.png` | The "NOWE MIEJSCE" card right after driving into the church's radius; a found star and the next target marked on the minimap | `--pos 285,-30 --snap --time 15 --weather clear` |
| `after-map.png` | Full map (M): gold `?` markers with their trigger areas, the progress line | same as above, plus `--eval` opening the map with KeyM |
| `after-complete.png` | Last place (Przełęcz Przegibek) found at dusk: the "KOMPLET" card, chip at 16/16 | `--time 18.5`, `--eval` visiting every place through `__vv.apply` |
| `after-mobile-portrait.png` | Touch HUD at night in rain: the chip under the speed read-out, the card under it | `--mobile --pos 285,-30 --snap --time 21 --weather lightRain` |
| `after-mobile-landscape-boat.png` | Boat in fog, landscape phone: the boat is only pointed at places on or by the water | `--mobile --viewport 844x390 --vehicle boat --pos 700,-200,270 --time 10 --weather fog` |
| `after-mobile-map.png` | Full map on a phone, with the progress line above the jump hint | `--mobile --pos -650,300 --snap`, `--eval` tapping the map button |

`*.json` next to the images is the `__vv.state()` read at capture time (`discoveries` holds found / total / ids / lockout).
