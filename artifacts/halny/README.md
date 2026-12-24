# Halny

Run `npm run shot -- artifacts/halny/after-desktop/ --scenes artifacts/halny/scenes.json --strict`.
For portrait add `--mobile`, for landscape add `--mobile --viewport 844x390` and change the output directory accordingly.
Each before/after pair uses the same scene. Waves and idle roll vary slightly.

- `stern.png` shows the pivoting motor and cockpit from behind, outside central Zarzecze.
- `helm.png` shows the wheel, driver, chairs, bench and slatted floor.
- `chase.png` shows the ordinary gameplay camera and HUD.

Rebuild the mesh data with `node scripts/bake-gear.mjs` using Baku 0.7.5. Playing and building the game require no Baku installation.
