# Railway line 139 across the whole map (WP-D)

Line 139 used to stop at the edge of the Zarzecze core. It now runs from beyond the north-west edge of the map (x -1850), past the Beskidzka crossing, Pietrzykowice Żywieckie and the field road in Pietrzykowice, through Sporysz and out past the southern edge towards Żywiec (z 3500). That is 4.76 km of track, all built the same way.

## How the captures were taken

- Before and after use the same `scenes.json` (desktop, 1440x810, DPR 1) and `scenes-mobile.json` (`--mobile`), with time and weather pinned.
- The before shots were taken from this branch before any code changed.
- The two before map shots came from the deployed game (`--live`), which still had the core-only line.
- NPC traffic and villagers are not frozen, so they differ between runs.
- The `*.json` files hold the game state for each shot, including draw calls and triangles.

## Comparison shots (`before/` and `after/`)

| File | What it shows |
|---|---|
| `core-crossing` | The Beskidzka crossing (core). |
| `line-pietrzykowice` | Ground level outside the core, looking down the line towards Żywiec. Before: bare field. |
| `crossing-field` | The field-road crossing in Pietrzykowice (269, 1647). It is a category D crossing: St Andrew's crosses and STOP signs. |
| `line-sporysz` | Ground level in Sporysz, including the rail bridge at (503, 2648). |
| `aerial-south`, `aerial-northwest` | The line from 60-70 m up, south and north-west of the core. |
| `night-line` | Pietrzykowice at 21:30. |
| `rain-line` | Sporysz in light rain. |
| `mobile-line` | Phone view with the HUD. The car stands on the track and the locator reads "Linia kolejowa nr 139". |
| `map-line`, `mobile-map` | The full map at the same zoom, on desktop and phone. Before, the line ended at the core edge. After, it runs to the edge of the map. |

## After-only shots (`after/`, scenes in `scenes-train.json`)

| File | What it shows |
|---|---|
| `train-beskidzka` | The train through the Beskidzka crossing. The half barriers are down and the lights are flashing. |
| `train-halt` | The train standing at Pietrzykowice Żywieckie: platform, shelter, nameboard and lamp posts, with the overhead line across the track. |
| `train-sporysz` | The train on the line outside the core. |
| `train-field-crossing` | The train passing the category D field crossing. |
| `train-night` | Night at Beskidzka: lit windows, lamps and booms. |
| `train-fog` | Fog: headlights and the faint beam. |
| `intro.png` | The opening scene (`--intro`): booms down, the train coming from the player's right. |

## Measurements

The rail's own cost was measured by hiding the railway and the train and reading 12 frames each way, with traffic and villagers off. The mobile tier redraws its far shadow cascade every 4th frame, so mobile figures are given as a range.

| Place | Desktop | Mobile |
|---|---|---|
| Beskidzka crossing, with the opening train | +68 calls, +103k triangles | +51 to +65 calls, +97k to +103k triangles |
| Pietrzykowice, car on the track | +24 calls, +87k triangles | +19 to +23 calls, +83k to +87k triangles |
| Sporysz | +12 calls, +45k triangles | +11 to +12 calls, +43k to +45k triangles |

The whole-scene totals are in each shot's `.json`. The core crossing has fewer calls than before (931 before, 766 after) because each boom, signal and car is now one merged mesh.

### Hitches (`measurements/`)

Both runs use `scripts/drive-line.js`: an autopilot drive of about 3.6 km beside the line at 80 km/h, then two map jumps along the line.

**Desktop:**
- No hitches in 10,636 frames.
- Frame time p99 17.6 ms, worst frame 19.3 ms.

**Mobile at 4x CPU:**
- One hitch in 9,712 frames: 52.3 ms (`js:render`) at the field crossing.
- Nothing was being built in that frame (`stream 0 jobs`).
- Frame time p99 26.3 ms.
- The jumps returned control after 747 ms and 997 ms.

**Rail cell builds:**
- At most 3.1 ms per slice and 7.8 ms per cell on mobile.
- At most 0.6 ms per slice on desktop.

`__vv.frozen().drift` is empty, and no page errors were reported.

`scripts/train-cycle.js` samples the train once a second. A train put on the line at 80 km/h brakes at 0.6-0.7 m/s² and stops at the platform. It stands for 25 s, then leaves. The Beskidzka crossing reopens behind it.

## Scripts

| File | What it does |
|---|---|
| `scripts/drive-line.js` | The drive and the jumps (use with `--hitches`, and `--mobile --cpu 4` for a phone). |
| `scripts/train-cycle.js` | The timetable, halt and crossing log. |
| `drive-scenes.json` | The scene the drive starts from. |
