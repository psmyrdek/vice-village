# LiDAR world: buildings, trees and ground from GUGiK open data

Every scene is in `scenes.json`. `before*/` was shot from the deployed `main` (`--live`, same commit as this
branch's base), `after*/` from this branch, with the same scenes. Desktop is 1440×810 at DPR 1; mobile is `--mobile`
(390×844, DPR 2, mobile tier). Each PNG has a `.json` next to it with the full `state()`.

| Scene | What it shows |
|---|---|
| `aerial` | Zarzecze west of the Żylica: football pitch, river, the village behind |
| `aerial-high` | high view over the core (mostly fog, kept for draw calls and triangles) |
| `street` | on foot on the straight road by the pitch |
| `street-car` | behind the car in the village centre |
| `top-origin` | straight down over (0, 0), ~400 m across. Compare it with the GUGiK orthophoto of the same square |
| `basin-aerial` | Żywiec by the Soła (streamed basin chunk), to check the chunk buildings |

## What changed
- **Buildings**: eave height, roof height, roof form (flat, gable or hip, with the ridge direction) and roof colour are measured from NMPT − NMT inside each OSM footprint and from the orthophoto. 943 of 1021 core footprints and 5482 of 5735 basin footprints are measured. The rest have no raised surface under them in the LiDAR, so they keep the procedural values. Core houses are also no longer drawn mirror-rotated: `top-origin` lines up with the orthophoto.
- **Trees**: real crowns with their real height and crown radius. Before: 4442 trees in the game, part of them synthetic in the outer ring. After: 5679 trees.
- **Ground**: the land-cover map (field / woodland / built-up) and the meadow tint are rebuilt from LiDAR and the orthophoto across the whole 2.4 km core. Before, the outer ring was synthetic noise.

## Render cost (`state().render`, after vs before)
| Scene | desktop calls | desktop triangles | mobile calls | mobile triangles |
|---|---|---|---|---|
| aerial | 1459 / 1399 | 3.24M / 3.22M | 465 / 423 | 1.41M / 1.39M |
| aerial-high | 1258 / 1211 | 3.26M / 3.14M | 1019 / 997 | 1.64M / 1.58M |
| street | 637 / 630 | 2.71M / 2.97M | 271 / 271 | 1.10M / 1.19M |
| street-car | 845 / 853 | 2.90M / 3.38M | 450 / 466 | 1.20M / 1.40M |
| top-origin | 690 / 702 | 2.79M / 3.12M | 393 / 390 | 1.22M / 1.28M |
| basin-aerial | 348 / 307 | 2.25M / 2.24M | 297 / 260 | 0.86M / 0.86M |
