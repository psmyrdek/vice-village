# Settlements: real building sizes and types, corridor side streets, POIs, localities (WP-B)

Captures for the WP-B work package (audit gaps 5, 8 and 10). Every image pair uses the same
scene from `scenes.json` (1440×810, DPR 1, time and weather pinned):

- `before/<scene>.png`: taken before any code change. The first 19 scenes come from the local
  checkout. The close-ups (`*-close`, `zywiec-blok-street`) were added later and taken from the
  deployed game with `--live` (main).
- `after/<scene>.png`: this branch.

Images are compressed with `pngquant --quality=70-90`.

| Scene | What to look at |
|---|---|
| `zywiec-blok-close`, `zywiec-blok-street` | Blocks of flats in Żywiec at their real size (87 × 18 m, 11.8 m eaves from LiDAR). Storeys, stairwells, balconies, coloured bands, roof housings. |
| `zywiec-blok-night-close`, `zywiec-bloki-night` | Lit windows on bloks at night, the same as on houses. |
| `zywiec-school-close` | A school (`building=school`), shown as a public building. |
| `zywiec-hall-close`, `zywiec-industrial-aerial` | An industrial hall with steel cladding, a ribbon of windows and sectional doors. |
| `zywiec-church-close`, `pietrzykowice-church-close`, `miedzybrodzie-church-close`, `czernichow-church-close` | Churches: a nave with stained glass, a portal and a rose window, a tower with a belfry and clock, a spire and a cross. |
| `core-kaplica-close` | A core chapel built as a church archetype with a ridge turret. |
| `miedzybrodzie-village-aerial`, `miedzybrodzie-bielska-*`, `bielska-west-aerial` | Corridor side streets (97 pieces, 13.8 km) and the houses along them. |
| the other aerials and street shots | The audit's places: no regressions, and big buildings now at their real size. |

Render cost (state `render`, same scenes): draw calls rise by 2 to 18 % per view (each new
archetype material is one instanced mesh per chunk). Triangles are unchanged within ±1 %, apart
from `zywiec-blok-close` at +9 %.

## Other files

- `before/map-zywiec-desktop.png`, `after/map-zywiec-{desktop,mobile}.png`: the full map over
  Żywiec, fully zoomed in. The new basin pins come from OSM POIs: churches, schools, shops,
  cafés and hotels. Small places get a pin and a label only when zoomed in, and labels never
  overlap.
- `hitches-mobile-cpu4-zywiec-{before,after}.txt`: the `zywiec` Odcinek driven by the autopilot
  on the mobile tier at 4× CPU (`--mobile --cpu 4 --hitches`, `artifacts/round-4/scripts/drive-runs.js`).
  The "before" run is `--live` (main). Results:
  - before: 13 hitches; p50 / p90 / p99 frame time 16.9 / 20.9 / 28 ms; chunk builds up to 78 ms.
  - after: 10 hitches; p50 / p90 / p99 frame time 16.7 / 18.3 / 22.8 ms; chunk builds up to 68 ms.
  - after, during play: one chunk-build hitch (89 ms, chunk -1_2 at 35 ms). The rest are
    terrain tiles and the scene being applied.
