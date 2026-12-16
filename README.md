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

## Contributing

Issues and pull requests are welcome. Start with [AGENTS.md](AGENTS.md) for how the
code is organised, [development notes](docs/development.md) for tests and debugging
tools, and [deployment](docs/deployment.md) for releases.

## Credits

Built with [Three.js](https://threejs.org/) and TypeScript. Map data
© [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors; terrain, LiDAR and
orthophoto from [GUGiK](https://www.geoportal.gov.pl/). Engine sounds:
[credits](public/audio/skyline/CREDITS.md).
