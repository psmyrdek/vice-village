# Camera switching while driving

Run the 64-switch desktop test from the repo root.

```sh
npm run shot -- --state --pos -808,678,315 --vehicle car --time 15 --weather clear --hitches --eval @artifacts/camera-cycling/stress.js
```

The driver accelerates, cycles C every four frames and restarts the drive if blocked. Rows give the switch index, mode, milliseconds to the first and fourth frames, speed (km/h), position and shader program count. In `results.json`, `desktop` is the original run, `nomirror` the control with `--features mirrors=0`, and `repeat` the fixed run with working mirrors. The first four interior frames took 1965, 185 and 275 ms respectively. The longest single frames were 1379.7, 145.3 and 146.1 ms.

For the paired captures run the following command twice per viewport, changing the output directory for each run.

```sh
npm run shot -- <dir>/ --scenes artifacts/camera-cycling/scenes.json --hitches --eval @artifacts/camera-cycling/cycle.js --viewport 1440x810 --dpr 1
```

Use `--mobile --viewport 390x844 --dpr 2` or `--mobile --viewport 844x390 --dpr 2` for the touch button. In each before/after directory, `cockpit.webp` is Beskidzka and `outer.webp` is Tresna. The car returns to the start pose after each drive for a comparable still. Traffic and trains move independently.

Chrome's first-use costs varied between launches, including a fast second desktop baseline. Check the first-use allocation as well as timings. The mirror target appeared during play before the fix (1024×256 desktop, 512×128 mobile) and in none of the post-fix drives. Warming the passes adds work during loading. Phone captures are Chrome emulation.
