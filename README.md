# Vice Village

An open-world driving and exploration game in your browser, set in a real place:
the village of Zarzecze and the mountains around Jezioro Żywieckie in southern Poland.

**[Play at vicevillage.pl](https://vicevillage.pl/)**: no install, desktop or phone. The game's interface is in Polish.

![Driving through Zarzecze at sunset](docs/images/zarzecze-sunset.jpg)
![Riding up to the Przegibek pass](docs/images/przegibek-bike.jpg)
![Out on the lake by boat](docs/images/lake-boat.jpg)

## Features

- **A real map**: terrain, roads, buildings and trees built from public map, LiDAR and aerial photo data
- **Five ways to get around**: a Skyline R34, a road bike, a mountain bike, a motorboat, or on foot
- **A living world**: traffic, villagers, trains, aircraft, day and night, rain, fog and snow
- **Things to do**: timed runs with medals, downhill MTB trails, an arcade football match, basketball shots, places to discover
- **Indoor cycling**: pair a Bluetooth smart trainer and heart rate sensor, ride the real climbs, export the ride for Strava (desktop Chrome or Edge)
- **Made for phones too**: its own touch controls, portrait and landscape

## Controls

| Key | Action |
|---|---|
| `W` `A` `S` `D` / arrows | Move and steer |
| `F` | Get in or out, interact |
| `Space` | Handbrake, MTB jump |
| `Shift` | Run, sprint |
| `C` / `T` / `P` | Camera, time of day, weather |

The in-game help lists the rest. Phones get on-screen controls.

## Run locally

Requires Node.js 24.

```bash
git clone https://github.com/psmyrdek/vice-village.git
cd vice-village
npm ci
npm run dev
```

## Privacy and analytics

On the hosted game, the optional Google Analytics 4 tag loads only after the visitor
chooses to allow analytics. Refusal leaves the game playable and persists locally;
privacy settings (desktop HUD or the mobile menu) let visitors change their choice.
Withdrawing consent disables measurement and removes this integration's analytics
cookies. The game sends a canonical page-view event without position, URL query or
hash, raw referrer, gameplay, training data or player IDs; advertising features are
not enabled. Existing crash/error reporting is separate from optional analytics.

The GA4 web stream should have Enhanced Measurement and Google Signals disabled,
with no advertising destinations linked. The measurement ID is public, not a secret;
`VITE_GA_MEASUREMENT_ID` can override it at build time (an empty value disables the
integration). Development and preview hosts never load the tag.

## Contributing

Issues and pull requests are welcome. Start with [AGENTS.md](AGENTS.md) for how the
code is organised, [development notes](docs/development.md) for tests and debugging
tools, and [deployment](docs/deployment.md) for releases.

## License and credits

The code is under the [MIT license](LICENSE). Third-party data and assets keep their own terms:

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL
- Terrain, LiDAR and orthophoto: [GUGiK](https://www.geoportal.gov.pl/)
- Car model: [Nissan Skyline R34 GT-R](https://sketchfab.com/3d-models/nissan-skyline-r34-gt-r-ff8fb2251dfa4bb9979e7022c5a6666c) by [Lexyc16](https://sketchfab.com/Lexyc16), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), modified
