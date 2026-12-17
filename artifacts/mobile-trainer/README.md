# Trenażer na telefonie

- `menu.png`: "Trening" in the phone menu (…), which opens the trainer panel.
- `panel.png`: the panel on a phone (no blur over the game, 44 px targets).
- `steps.png`: the three steps before the browser's device list; the third tells to steer with the on-screen arrows.
- `junction-core.png`: riding on the trainer (simulated 230 W) before a junction in Zarzecze, portrait: watts and cadence under the speed, compact arrows and brake, the exits just above them (a tap on the left arrow moved the pick from 1 to 0).
- `landscape-junction.png`: the same in landscape, the exits between the thumbs.
- `roundabout-zywiec.png`: outside the core, before the Żywiec roundabout.

Scenes in `scenes.json` (`npm run shot -- artifacts/mobile-trainer/ --scenes artifacts/mobile-trainer/scenes.json --mobile`; landscape: the first scene with `--viewport 844x390`). The scene stubs `setPointerCapture`, which a synthetic touch cannot use.
