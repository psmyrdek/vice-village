# Wheels on the ground

One rule for everything the player moves (`src/vehicle/groundHold.ts`): after all easing and springs, no tyre or foot is below the ground.

- `before-*.png`, `after-*.png`: the same tick of the same drive from the side (`scripts/shots.mjs`). `kerb-roadbike` shows it best: the rear wheel was in the kerb.
- `after-mobile-*.png`: the same on a phone.
- `scripts/contacts.mjs`: drives every mover over a climb, a verge, a kerb and a meadow and compares each tyre with the ground that is really drawn. Deepest before: 12.1 cm (road bike, kerb). After: 0.4 cm (the asphalt mesh's own tolerance is 0.5 cm).
