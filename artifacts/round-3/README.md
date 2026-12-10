# Round 3: light columns, Odcinki (timed runs), car paints

Places still to find carry a gold light column (`src/world/PlaceBeacons.ts`); reaching one makes it flare and go. A found place with a run gets a start gate in its mover's colour (`src/world/Runs.ts`): standing still in it for 5 s on that mover starts the clock (the ring wall and column rise, a ring round the HUD icon fills, the panel counts 5..1); driving through does nothing, and any route to the finish counts. Five runs: car OSP to the Soła bridge in Żywiec, road bike school to the Pietrzykowice halt, MTB cemetery chapel to the pitch, on foot dance hall to the pier head, boat Halny to the dam. Best time per run and a medal against three target times are saved; medal points open car paints (full map).

`before/` was shot at the start of the round, `after/` at the end, with `scenes.json` (desktop 1440x810, DPR 1) and `scenes-mobile.json` (`--mobile`). The other `after/` shots set up their state with `--eval` (find the start place, stand in the gate, drive); each has its `state()` as `.json`.

| File | What it shows |
|---|---|
| `*/core-car-day.png`, `*/core-car-night.png`, `*/core-mtb-fog.png`, `*/aerial-village*.png`, `*/lake-boat.png`, `*/mobile-core-*.png` | Same scene before / after: gold columns over the places still to find, day, night, fog |
| `after/gate-car-day.png`, `after/gate-car-night.png` | OSP found: the car gate (blue ring wall and column); the panel shows destination, best time, the three medal times |
| `after/gate-car-countdown-dusk.png` | Standing in the gate: countdown 3, ring round the icon filling, gate risen |
| `after/run-car-running.png` | Clock running: arrow and distance to the finish, next medal time in reach; finish on the minimap rim |
| `after/run-car-result.png` | Finish on the Soła bridge: time in medal colour, the new paint swatch, the car repainted, the finish flare |
| `after/arrival-flare.png` | Reaching the church at dusk: the column flares and goes |
| `after/beacons-fog.png`, `after/beacons-night.png`, `after/beacons-storm.png` | Columns from the road in fog, at night, in a storm |
| `after/run-boat-fog.png` | Boat run Halny to the dam, morning fog |
| `after/run-foot-night.png` | Foot run to the pier head at night |
| `after/gate-mtb.png` | MTB gate at the cemetery chapel |
| `after/map-desktop.png` | Full map: gates with mover icons and best times, the finish of the running run, paints row (points / 15, locked swatches show the points they need) |
| `after/mobile-running.png`, `after/mobile-result-night.png`, `after/mobile-landscape-boat.png`, `after/mobile-map.png` | Phone portrait and landscape |

Render cost (`state().render`, same frame phase, beacons mesh shown vs hidden): +1 draw call, +770 triangles (most of them collapsed off-screen for hidden slots), on desktop and on the mobile tier. Before/after scene numbers differ only by traffic and the mobile tier's every-4th-frame far shadow cascade. `__vv.frozen().drift` is empty.
