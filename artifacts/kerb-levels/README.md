# Kerb levels: kerb on the asphalt edge, pavement 12 cm above the road

The bug: on streets with a kostka pavement, the asphalt sat level with or above the pavement, and a strip of grass showed between the asphalt edge and the kerb.

The cause had two parts:

- **Heights.** Kerbs and pavements were set from the raw terrain function (`getTerrainHeight` + 15 / 13 cm). The asphalt is drawn on the 5 m terrain mesh (`meshDraped`). That put the pavement only 3 cm above the road, and in places 0 cm or below it, where the two height sources differ (Żywiec, around Zapora w Tresnej).
- **Position.** The kerb line came from the road's nominal width. The drawn asphalt edge is set by junction chords, fillet facets, way ends and tapers, and it can lie up to 2.6 m inside that line. The terrain showed in the space between them.

## Files

Every capture has a `before/` and an `after/` version taken with the same scene, viewport and DPR. Time is pinned to 13:00 and weather to clear. The before captures are of `main` at 10807a3.

| file | place |
|---|---|
| `core-centre-*` | Zarzecze centre, ul. Beskidzka / Wyszyńskiego (core) |
| `core-gap-*` | ul. Beskidzka (core), the thin grass line along the kerb |
| `zywiec-a-*`, `zywiec-b-*` | Żywiec, Moszczanicka / Piastowska: kerb level with the road before |
| `tresna-*` | Tresna by the dam (NMT ground): terrain through the pavement before |
| `pietrzykowice-gap-*` | ul. Nad Markiem: a 65 cm grass strip before |
| `gap-115-*` | ul. Beskidzka outside the core: a 1.15 m strip before |
| `mobile-*` | the same views on a phone (`--mobile`, mobile tier) |
| `scenes.json`, `scenes-mobile.json` | the scenes (`node scripts/shot.mjs artifacts/kerb-levels/after/ --scenes …`) |
| `road-check-after.txt` | `node scripts/road-check.mjs` output after the fix |
| `check-levels.js` | in-game check: walker height on a pavement, the pavement rise, villagers on pavements, `frozen().drift` |

## Validator (`node scripts/road-check.mjs`, also `__vv.roadCheck()`)

Both columns use the same validator. The before column was produced by adding only the diagnostics to `main`.

| class | before (places / samples) | after |
|---|---|---|
| kerbGap | 40 / 197 | 0 / 0 |
| kerbOverAsphalt | 3 / 9 | 0 / 0 |
| pavementBelowRoad (not 8-18 cm above the asphalt) | 1476 / 28661 (almost every section: 3 cm) | 1 / 1 |
| kerbFloating | 16 / 73 | 1 / 1 |
| kerbBuried | 202 / 1109 | 0 / 0 |
| terrainAbovePavement | 43 / 283 | 0 / 0 |
| pavementMoverMismatch (> 3 cm) | 114 / 406 | 18 / 44 |
| pavementCrossSlope > 8 % (info) | 121 / 1327 | 66 / 442 |
| ribbonOverlap / markingsCrossing / terrainAboveAsphalt | 0 / 0 / 0 | 0 / 0 / 0 |

There are about 32,700 pavement cross-sections, sampled every 2.5 m.

The cases that remain:

- **One section at the dam (2445, -3047).** The NMT ground at the kerb is above the asphalt, so the pavement is raised 23 cm to stay above the ground. The same section shows up as `kerbFloating`.
- **18 mover mismatches.** Where two pavements overlap (corner returns, adjacent ways), a foot stands on the higher of the two. That is also the one that is drawn.

## Cost (mobile tier, `--cpu 4`, autopilot over the Żywiec Odcinek, `artifacts/streets-furniture/scripts/drive-slices.js`)

| | before | after |
|---|---|---|
| chunk job, worst slice during play | 38.0 ms | 19.1 ms |
| chunk job, worst whole job | 444 ms | 317 ms |
| frames > 50 ms / > 100 ms | 169 / 7 | 39 / 5 |

The largest hitches in both runs are the scene's own forced jump builds (`[apply]`). Their size is about the same in both runs.

`node scripts/build-run-routes.mjs` produced no changes.
