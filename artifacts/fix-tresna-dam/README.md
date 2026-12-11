# Zapora w Tresnej: real ground, a believable dam

Before (`before/`) is `main` at 6944d59, after (`after/`) is this branch, same `scenes.json`
(desktop 1440x810, DPR 1) and `scenes-mobile.json` (`--mobile`). Time and weather are pinned in
every scene. `before/night-crest.png` and `before/fog-bridge.png` were retaken from the deployed
`main` (`--live`) after `"cam": null` was added to those two scenes (they had inherited the
aerial camera of the scene before them). `wip-patch/` shows three of the same scenes with the
abandoned half-finished patch applied, which the user's screenshots came from.

| File | Scene |
|---|---|
| `user-bridge.png` | Road bike on the spillway bridge towards the ul. Żywiecka / ul. Spacerowa junction (the user's first view) |
| `east-approach.png` | ul. Żywiecka coming down from Tresna to the junction and the crest |
| `spacerowa-to-dam.png` | ul. Spacerowa on its bench above the spillway chute, looking back at the bridge and gates |
| `crest-west.png` | On the crest road, looking west |
| `west-abutment.png` | The Przegibek road below the west abutment, looking back at the dam |
| `aerial-se.png` | Aerial from the south-east: lake, upstream face, crest, spillway, chute, both approaches |
| `aerial-downstream.png` | Aerial from below the dam: rip-rap face, chute and stilling basin, Soła |
| `aerial-west.png` | Aerial from the west hillside: west abutment, start of the Przegibek road |
| `night-crest.png` | Crest road at 21:30 |
| `fog-bridge.png` | The first view in fog at 09:00 |
| `mobile-bridge.png`, `mobile-spacerowa.png` | Phone (mobile tier, HUD on) |

Heights used (GUGiK NMT 1 m, EVRF2007, tiles in `data-raw/lidar/`): reservoir in the scan
341.31 m ASL (game Y 0), crest road 348.05 m (+6.7 m), tailwater below the dam 319.75 m
(-21.5 m), spillway chute floor -4.3 m at the gates to -21.4 m at the stilling basin, ul. Spacerowa
bench +6.6 m beside a 9-11 m chute wall, ul. Żywiecka from +21.1 m at (2630, -2626) to +7.0 m at
the junction.
