# Trees across the basin

Each before/after folder uses the same scene file and display settings.

- `oaks-day.png` shows forks, bark and foliage. The tree check covers 1,700 m around the origin.
- `oaks-snow.png` shows the same trees with snow cover.
- `aerial-core.png` shows the village and the transition to distant trees.
- `trails-forest.png` shows tiered conifers and mixed woodland at Przegibek.
- `outer-basin.png` shows the view from the car outside Zarzecze.

Run `npm run shot -- artifacts/forest-detail/after-desktop/ --strict --scenes artifacts/forest-detail/scenes.json`.
For portrait add `--mobile`, for landscape add `--mobile --viewport 844x390` and change the output directory.
The scene checks record frozen drift, invalid pixels, normals and crown support. Traffic, wildlife and stream timing vary.
