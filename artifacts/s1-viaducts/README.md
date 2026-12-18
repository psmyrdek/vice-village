# S1 Viaducts & Flyovers Verification

Before (`--live` from `vicevillage.pl`) and after (`fix/s1-viaducts`) captures taken with identical framing (`scenes.json` for desktop 1440×810, `scenes-mobile.json` for mobile 390×844 @ 2x DPR).

## Desktop (`before/` vs `after/`)
- `ryb-air.jpg` — Aerial view of the Rybarzowice interchange: dual S1 carriageways continuing straight through with the loop ramp viaduct crossing overhead.
- `ryb-under.jpg` — Ground-level view on S1 looking under the Rybarzowice loop ramp viaduct.
- `zywiecka.jpg` — S1 viaduct over ul. Żywiecka, with villagers walking along ul. Żywiecka below and none on S1 above.
- `wilkowska.jpg` — ul. Wilkowska viaduct crossing over S1 (dual carriageways passing cleanly underneath).
- `wyzwolenia.jpg` — S1 viaduct over ul. Wyzwolenia (kostka pavement and cyclist below, expressway above).
- `zdrojowa.jpg` — S1 viaduct over ul. Zdrojowa & ul. Grabecznik.
- `mikuszowice.jpg` — Curved multi-level Mikuszowice interchange viaducts over the river and DW 942 / local roads.

## Mobile (`mobile/`)
- `ryb-air.jpg`, `zywiecka.jpg`, `mikuszowice.jpg` — Mobile viewport with touch HUD active.

## Checks
- `clearances.txt` — `npm run test:flyovers -- --list`: every place a road passes over or under the S1 or a flyover, with the deck's height, the road's under it and the room left under the girder.
- `scripts/make-drives.mjs`, `scripts/drive.js`, `scripts/analyze.mjs` — the car driven by the autopilot over and under the crossings at Rybarzowice, ul. Żywiecka, ul. Wyzwolenia, ul. Zdrojowa and ul. Wilkowska (run with `--features traffic=0`: the autopilot does not give way), then 40 s of NPC cars and villagers sampled at five places. `analyze.mjs` fails when a drive leaves its level or stops, and when a villager is on a carriageway or ramp.
