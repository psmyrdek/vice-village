# Round 2: orientation (street plate, street signs, readable minimap)

Scenes are in `scenes.json` (desktop), `scenes-mobile.json` (`--mobile`), `scenes-signs.json` (sign close-ups, taken after only).
`before/` was shot from the working tree at the start of the round, `after/` at the end, with the same scenes, viewport and DPR.
Each PNG has a `.json` with `state()` next to it; `place` is the shared location answer.

| File | What it shows |
|---|---|
| `*/core-car-day.png` | ul. Beskidzka by car: blue street plate over the minimap, street names and the followed road (blue) on the minimap, N on the rim |
| `*/core-foot-junction.png` | On foot at ul. Szkolna / ul. Beskidzka: the street-name post at the corner |
| `*/core-car-night.png`, `*/core-mtb-fog.png` | Night and fog: HUD plate and minimap stay readable |
| `*/outer-zywiec-car.png` | Streamed outer basin (ul. Krakowska, Żywiec) |
| `*/przegibek-car.png` | Przegibek corridor (ul. Bielska) |
| `*/lake-boat.png` | Boat: lake plate, nearest shore street with distance, wide minimap zoom |
| `*/field-foot.png` | Off-road on foot: nearest street and its distance |
| `*/mobile-*.png` | Phone portrait: plate top-left, live minimap under the speed read-out |
| `after/mobile-landscape-zywiec.png` | Phone landscape |
| `after/sign-zywiec-foot*.png` | Street post in a streamed chunk, day and night (plates glow a little at night, as retroreflective plates do in headlights) |
| `after/sign-core-*.png` | Approach along ul. Beskidzka at day, night, fog, storm at dusk |

Render cost (`state().render`, same scene before → after): core +3 to +5 draw calls and about +8k triangles; a streamed area adds one draw call (plus its shadow pass) per chunk with street posts (Żywiec +8 calls, about +3k triangles); Przegibek unchanged. `__vv.frozen().drift` is empty in every scene.
