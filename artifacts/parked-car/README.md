# Parked car and speed effects

- `ride.webp` saves a road bike ride on Żar.
- `parking.webp` reloads the save, jumps via the map to Beskidzka and looks at the parked car. The model was at the world origin before. It now stands at (-808.06, 10.24, 678.18) before the player gets in.
- `speed.webp` shows the chase camera at 187 km/h. The radial effect is removed from the scene.

Run `npm run shot -- <directory>/ --scenes artifacts/parked-car/scenes.json`. Both before and after use desktop 1200×675 DPR 1, mobile portrait 390×844 and mobile landscape 844×390 DPR 2. Add `--mobile` for phones and set `--viewport` for each size. The bike rolls slightly while the save loads. The parking camera is fixed.
