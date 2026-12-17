# Road Elevation Normalization

Before/after captures comparing the old flat-hierarchy road grading (`σ = 14/20/27 m`, `R = 150/250/400 m`, `archH = 0.35 m` on the Zapora Tresna spillway bridge) against the new top-down hierarchical road normalization (`σ = 16/28/45 m`, `R = 180/350/700 m`, class-locked junctions & lateral couplings, flat spillway bridge, and Gaussian + `R >= 500 m` vertical-curve smoothing on `PRZEGIBEK_ROUTE`).

## Scenes (`scenes.json`, 1440×810, DPR 1, 14:30 clear)

- `before/zapora-spillway.png` / `after/zapora-spillway.png` — Zapora w Tresnej spillway bridge onto the dam crest (artificial `0.35 m` bridge hump removed).
- `before/tresna-zywiecka.png` / `after/tresna-zywiecka.png` — `ul. Żywiecka` approaching Zapora w Tresnej (`2720, -2586`), where steep side streets (`ul. Leśna`, `ul. Wąska`) previously pulled the main road into a `+0.83 m / -1.06 m` rollercoaster.
- `before/nad-jeziorem.png` / `after/nad-jeziorem.png` — `ul. Nad Jeziorem` (`2175, -2383`), where `ul. Górska` previously pulled the arterial up by `+2.6 m` (`R = 82 m` → `543 m`).
- `before/core-beskidzka.png` / `after/core-beskidzka.png` — `ul. Beskidzka` in Zarzecze core (`272, -510`).
- `before/przegibek-dw948.png` / `after/przegibek-dw948.png` — DW 948 / `PRZEGIBEK_ROUTE` in Międzybrodzie Żywieckie (`1886, -6037`).

## Map-Wide Metrics

| Metric | Before | After |
|---|---|---|
| Main roads (`>= 8.5 m`, 63.3 km) points with `R < 400 m` | 212 | 27 (-87%) |
| Main roads points with `R < 250 m` | 62 | 12 (-81%) |
| Main roads grade reversals (`>= 0.25 m`) | 105 | 58 (-45%) |
| Local roads (`6..8.5 m`, 125.9 km) points with `R < 250 m` | 272 | 195 (-28%) |
| Local roads grade reversals (`>= 0.25 m`) | 194 | 149 (-23%) |
| `PRZEGIBEK_ROUTE` grade reversals (`>= 0.30 m`) | 16 | 9 (-44%) |
