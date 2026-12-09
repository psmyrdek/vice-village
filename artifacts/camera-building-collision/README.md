# Chase-camera building collision verification

Captured from the running dev build in headless Chrome (identical framing: 1440 × 900,
clear day 13:00, car reset beside the kościół with the free chase position inside the
nave). Checked numerically via the dev `__game` handle: collider boxes, camera position,
pull distance.

- `after-car-church.png`: chase camera floats on the church facade instead of inside the nave.
- `after-foot-church.png`: on-foot over-the-shoulder camera hugging the same wall.
- `after-car-approach.png`: driving off along the facade; camera slides around the corner.

Measured at the wall (after):

- Church collider: `x ∈ [267.1, 288.9]`, `z ∈ [-37.1, -20.9]`, `topY = 38.1` — 942 world
  colliders carry `topY` (all core & streamed houses + 6 hero landmarks).
- Car settled at `x = 291.07` facing east; free camera would sit at `x = 282.9` — inside
  the nave, ~8 m from the car (the old peeking-through-the-wall artifact).
- Resolved camera: `x = 289.8` = collider face + 0.9 m eaves clearance, distance to car
  smoothed down from 8.2 m to 1.27 m. `cameraInsideChurch: false`.

Validation: `npm run build` (`tsc && vite build`) passes on the branch.
