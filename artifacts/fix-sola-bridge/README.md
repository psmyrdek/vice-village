# Fix: Soła bridge in Żywiec and the roundabouts nearby

Before = deployed `main` (`--live`); after = this branch. Same scenes, same viewport (1440x810, DPR 1; mobile = `--mobile`), time 13:00 (night: 22:00), weather clear.

- `scenes.json`: Soła bridge and roundabout scenes (`npm run shot -- artifacts/fix-sola-bridge/after/ --scenes artifacts/fix-sola-bridge/scenes.json`)
- `others.json`: the other river bridges (Łękawka / ul. Krakowska, Żylica / ul. Beskidzka, Kalonka / ul. Żywiecka), the Soła mouth, rondo Jeziorskiego and rondo Brasse
- `mobile.json`: the deck, bank and rondo Caputy scenes at the mobile tier
- `probe.js`: the numbers (`--eval @artifacts/fix-sola-bridge/probe.js`): terrain, deck and lake queries across and along the bridge, plus what a ray from above hits. Results: `numbers-before.txt`, `numbers-after.txt`

| file | shows |
|---|---|
| `side-day`, `aerial-day`, `bank-day` | the Soła bridge from the side, from the air and from the west bank |
| `deck-westbound`, `deck-eastbound`, `night-westbound` | the driver's view on the deck (night = the owner's report) |
| `aerial-mid-lod`, `aerial-far-lod` | the same aerial view with the player 1.5 km and 2.4 km away (coarse terrain tiles) |
| `rondo-*-aerial`, `rondo-*-driver` | the roundabouts |
| `lekawka-krakowska-side`, `zylica-beskidzka-side`, `kalonka-zywiecka-side`, `sola-mouth-aerial` | the other river bridges and the Soła mouth |
| `mobile-*` | mobile tier |

Numbers at the Soła centreline under the deck (858, 3036):

| | before | after |
|---|---|---|
| ground (channel floor) | 7.96 | 3.31 |
| water surface | 9.22 (above the deck) | 4.56 |
| deck top (`getBridgeDeckHeight`) | 8.07 | 9.27 |
| deck top above water | -1.15 | 4.71 (soffit 4.17 m above the water) |
