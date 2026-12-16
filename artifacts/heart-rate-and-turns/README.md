# Heart rate and the exit buttons

Desktop, 1440x810. "Before" is the deployed game.

- `before-junction.png` / `after-junction.png`: ul. Jana Pawła II in the core, 32 m before the junction. Larger exits, the heart rate on the bike computer.
- `before-roundabout.png` / `after-roundabout.png`: ul. Krakowska in Żywiec (outer basin).
- `after-panel.png`: the trainer and the heart rate sensor paired separately.
- `mobile.png`: the phone has neither, as before.
- `scenes.json`, `scenes-before.json`: the shots (`npm run shot -- <dir> --scenes ...`, the second with `--live`).
- `scripts/fake-strap.js`, `scripts/flow.js`: pairing, a refused first attempt, no skin contact, silence, a dropped link, and how long the exits stay on offer. Run after `../bluetooth-trainer/scripts/fake-kickr.js`, joined into one `--eval @file`.
