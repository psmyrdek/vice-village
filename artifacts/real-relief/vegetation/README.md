# Grass, bushes and reeds across the whole map

Before this change, `Vegetation.ts` built everything once over the 2.4 km Zarzecze core, from the core's land cover map (`zarzecze-landcover.png`) and the core's 5 m height lattice. Grass tufts had an `inside` test, so they stopped at the core's edge. Bushes, hedges and reeds existed only inside the core, and the reeds only along the core's western shore.

Now everything follows the camera, with one set of rules everywhere:
- **Grass tufts** read their ground height and masks from a 400 m window that follows the camera. The window is rebuilt as a sliced job on the StreamScheduler when the camera is about 80 m from its centre. The heights come from the terrain meshes' 5 m lattice, which the core and every streamed high-detail tile share.
- **Bushes, hedges and undergrowth** are built in 300 m cells within 600 m of the camera (420 m on mobile) and dropped 150 m beyond that. A cell has the same density as the old core-wide pass: the same attempts per m² and the same cap per m².
- **Reeds** are built in the same cells, along the shores of both Jezioro Żywieckie and Jezioro Międzybrodzkie. Their density per metre of shore is the old core value of 0.22, in patches. The Halny pier, the Plażowa beach and the dam's paved faces and chute stay open.
- **The masks** are rasterised per window or cell. They cover:
  - roads: core, basin network, loop and local roads, the Przegibek road, and junction polygons;
  - rails, MTB trails, rivers, both lakes with their sand strip;
  - core footprints and the streamed chunks' solid boxes (their houses);
  - the pitch, the embankment, the Dino/OSP plac, and the Tresna dam structures.

  The land cover inside the core is the LiDAR map. Everywhere else it is the map-wide `basin-landcover.png` (`basinLandcover.ts`), eased together over 60 m along the core's edge. Masks are redrawn when the streamed solids in a window or cell change, for example when a chunk's houses arrive after its bushes were placed.

## Files

| Path | What |
|---|---|
| `scenes.json` | Seven scenes: core road, core shore, ul. Bielska, Żywiec, Tresna, Przegibek climb, Międzybrodzie shore (time 14, clear). The first one's `eval` counts bush and reed instances. |
| `before/`, `before/mobile/` | Commit c714749, before this change (desktop 1440×810, then `--mobile`). |
| `after/`, `after/mobile/` | With this change, same scenes and same viewport. |

## Numbers

Draw calls and triangles that vegetation adds, measured as feature switch `grass` on minus off. Calls include shadow passes.

| Place | Desktop calls | Desktop triangles | Mobile calls | Mobile triangles |
|---|---|---|---|---|
| ul. Bielska (1100, -7556) | +22 | +1.63 M (grass) | +16 | +0.45 M |
| Żywiec (2600, 2700) | +19 | +1.60 M | +6 | +0.41 M |
| Core (-418, 700) | +23 | +1.62 M | +13 | +0.44 M |

The grass costs the same as it already did in the core. Outside the core it is now drawn as well, which is the point of the change.

Worst slice per job kind on a phone CPU (`--mobile --cpu 4`, seven jumps across the map):
- `vegetation:grass`: 11.7 ms;
- `vegetation:cell`: 12 ms;
- for comparison, `tile:far`: 10 ms.

The first version spent up to 47 ms in one slice: it scanned every road, junction and trail segment of the map for each window. Now one 200 m index is built behind the loading screen.
