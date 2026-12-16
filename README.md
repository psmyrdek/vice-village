# Vice Village

A Three.js + TypeScript driving and exploration game set around Zarzecze and
Jezioro Żywieckie. Drive the Skyline, ride either bike, explore on foot, or take
the boat out on the lake. Includes keyboard and mobile touch controls.

## Run locally

Requires Node.js 24 and npm.

```bash
npm ci
npm run dev
```

```bash
npm run build
npm run preview
```

Run the accelerated day/night sky-traffic checks with `npm run test:sky`.

## Turbo trainer

Desktop only, in a browser with Web Bluetooth (Chrome or Edge; not Safari or
Firefox), over HTTPS or on localhost. **Trener** (top right) opens the browser's
device list. Once a Wahoo trainer is paired the player is put on a bike on the
nearest road: real watts drive it, it keeps to the middle of the road or trail,
and before a junction the exits appear as buttons (click, or A / D). The trainer
gets the slope of the road. S brakes, F gets off. Close other apps that hold the
trainer first (Wahoo, Zwift).

Every ride is recorded from the first turn of the pedals and kept in the browser.
**Jazdy** (under Trener) lists them; **Pobierz** saves one as a FIT file (map,
distance, height, power, cadence, marked as a virtual ride) to upload to Strava.
Unpairing ends a ride; after a reload or a lost trainer it goes on if the rider is
back within 30 minutes. Clearing the site's data deletes the rides.

`npm run test:trainer` checks the Bluetooth messages and the FIT file byte by byte and rides about
80 km of the map on the real bike solver, failing if a bike strays more than
1.5 m from the middle, gets lost, stands still or ends up in the water.

## Vehicle checks

`npm run test:physics` runs the 24 driving scenarios with the real car and
bike solvers in Node. It repeats them to catch nondeterminism, then sweeps
432 kerb crossings (vehicle, approach angle, speed, weather and physics rate).
`.vv-debug/physics.json` includes a frame URL for each crossing at peak lift
or first contact. The test exits nonzero on any failure, including missed
pavement contact. No browser is required.

`npm run test:vehicles` additionally checks the full game and compares the
failure reasons for each drive against the fast runner.

Desktop, portrait and landscape run in parallel with two Chrome workers each.
One keeps Wyszyńskiego loaded for street tests. The other runs the coasting
tests at Tresna and Przegibek. Each device runs eight scenarios for the
car, road bike and MTB, for 72 checks in total.

While `npm run frames` is running, repeated `npm run test:vehicles` commands
reuse six game pages and a shared Vite server. Each page applies the next
scene directly, returns parked vehicles to their original locations, and
pauses between runs. Edits to the game, public data or driving scenarios
trigger a page reload on the next suite run. The pool closes after ten
minutes without a suite request. Without the frame service the same test
command starts its own browsers and closes them on completion.

Each device reports timings for its slower worker. `boot` includes the
initial page load or reload, `settle` includes world streaming and scene
setup, and `drive` includes physics and rendering. The workers run in
parallel, so these times overlap across devices. The runner resets the
vehicle after streaming, checks every physics step and draws every twelfth
step during a drive. Use the frame service for a specific intermediate tick.
These timings measure test throughput and cannot be used to estimate game FPS.

The drives cover acceleration, wet nighttime braking, steering, a kerb crossing,
the handbrake (MTB bunny hop), and coasting on level, uphill and downhill roads.
The runner uses the game's debug controls and a 30 Hz physics step. It disables
traffic and villagers for repeatability. Touch gestures and keyboard bindings
need separate checks.

The kerb check requires pavement contact above 18 km/h and at least 4 m of
travel after contact. An unrequested launch or 20 cm of lift fails the drive.
At the first detected MTB pavement contact, the suite backs up 1.6 m and
coasts across the same edge at 30 and 60 Hz. If a slower run stays grounded
and the faster one jumps, four more runs narrow the speed range where this
changes. These are measurements at one crossing, not a universal speed limit.

The coast checks start at 21.6 km/h and release all controls for 1.5 seconds.
Compared with level ground at Tresna, the climb and descent on Przegibek
must each change final speed in the expected direction. The suite measures
the grade from the drive itself. It allows 40–160% of the speed change
predicted by gravity along that slope, to accommodate drag, engine braking
and smoothing of the ground normal. Bikes must also gain speed downhill.

A failed drive or page problem exits nonzero. See `.vv-debug/vehicles-*.json`
for the latest results per device and full samples for failed drives. Sample
positions and gaps use metres, speed uses m/s and heading uses radians.
Each row's relative URL opens the starting scene on the dev server. The
script applies the rolling start and controls after the scene has loaded.
Edit the routes and checks in `scripts/vehicle-drives.js`.

## Request a frame or a physics trace

Start `npm run frames` from the repository root. The service listens only on
`127.0.0.1:5399`. The first image or game-state request starts Chrome through
the same session code as `npm run shot`. Subsequent requests reuse that
game. Stop with Ctrl+C and restart after changing code or world data.

- [Physics trace](http://127.0.0.1:5399/physics.json?vehicle=mtb&speed=22.5&tick=17) returns every step including tick zero in Node.
- [Game state](http://127.0.0.1:5399/state.json?vehicle=mtb&speed=22.5&tick=17) returns the final sample in Chrome.
- [PNG at tick 17](http://127.0.0.1:5399/frame.png?vehicle=mtb&speed=22.5&tick=17) and [the same instant at 60 Hz](http://127.0.0.1:5399/frame.png?vehicle=mtb&speed=22.5&hz=60&tick=34) render 960×540 images. The `X-Vehicle-State` header reports the sample used for the picture.
- [All 24 Node drives](http://127.0.0.1:5399/tests.json) reuse the loaded road data. Each response includes `Server-Timing` in ms.

Example of a downhill coast on Przegibek

```bash
curl -f 'http://127.0.0.1:5399/frame.png?vehicle=roadbike&pos=-2260.2,-8350.86,-114.71&speed=21.6&tick=45&camera=chase' -o downhill.png
```

All three scenario endpoints accept the same query parameters.

- `vehicle` is `mtb` (default), `roadbike` or `car`. `pos=x,z,headingDeg` defaults to `165.475,-6.733,-70` approaching the Wyszyńskiego kerb. North is 0°, west 90°.
- `speed` sets initial km/h (0–240, default 0). Output `speed` is forward m/s. Heading is returned in radians. Gap is metres above the wheel surface at the vehicle centre.
- `tick` is the number of steps from reset (0–600, default 0). `hz` is the physics frequency (20–120, default 30). Controls are held for that many steps. `throttle` and `brake` take 0–1, `steer` and `pitch` take −1 to 1, and `handbrake` and `sprint` take 0 or 1. Defaults are zero.
- `time` defaults to 14. `weather` accepts clear, cloudy, overcast, lightRain, storm, fog or snow. `camera` accepts side (default), chase or fixed with `cam=x,y,z&look=x,y,z`. `fov` defaults to 38 degrees.

The fast path loads terrain, roads, junctions and validator pavement strips
for both networks. It omits scenery colliders, speed bumps, parked vehicles
and some local kerb lowering at crossings. Use Chrome to confirm a finding.
The frame service resets the vehicle after streaming and advances the game
without drawing intermediate ticks. It disables traffic, villagers, train,
aircraft and lake life. The URL describes a short controlled drive, not a
save of the entire world. Animated scenery, lighting and weather particles
can vary between pictures. Compare the numerical state for repeatability.

## Play online

[Play at vicevillage.pl](https://vicevillage.pl/).

The [Pages workflow](.github/workflows/pages.yml) builds and deploys on pushes to
`main` and `master`, and can also be started manually. The repository currently
uses `main` as its default branch.

See [deployment documentation](docs/deployment.md) for Pages configuration,
local checks under the repository URL prefix, and troubleshooting.

Engine recording credits are in [public/audio/skyline/CREDITS.md](public/audio/skyline/CREDITS.md).
Mobile screenshots and verification notes are in [artifacts/mobile-ux](artifacts/mobile-ux/README.md).

## Production crash reporting

The official Pages deployment sends errors to the Vice Village Sentry project
in the EU. The public browser DSN (not an API token) is configured in
`src/crash/ErrorMonitoring.ts` and only used on `vicevillage.pl` and
`www.vicevillage.pl`. Development and ordinary local previews do not report
errors. For a test build, override `VITE_SENTRY_DSN` with a test project DSN
or set it to an empty string to disable reporting on any host.

Reporting covers uncaught JavaScript errors, unhandled rejections, and the
game’s boot, frame and WebGL crashes. Reports include the deployment version;
replay, tracing, breadcrumbs and crash screenshots are not sent. Stack traces
point to built assets until source map upload is configured.

When WebGL is lost during play the game flushes progress and pauses. The
restart button remains available if the browser never restores the context,
if graphics initialization fails, or if the loss happened during startup.
Once the context returns and the tab is visible, the same game rebuilds its
reflections, redraws shadows and resumes. Graphics reports include startup
or play, quality tier, tab visibility and whether the buffers were resized in
the preceding two seconds. These fields describe circumstances only.

If the game stylesheet fails to preload, the entry script checks version.json
again. Only a different release triggers automatic navigation. The vvRetry
query flag blocks further attempts until the game module loads successfully.

Run `npm run test:graphics` and `npm run test:preload` with Chrome available
to check these paths. See [recovery captures](artifacts/recovery/README.md).
