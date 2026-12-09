# Mobile icon-only buttons — verification captures

Phone captures (`npm run shot -- <dir>/ --scenes artifacts/mobile-icon-buttons/scenes.json --mobile`:
390×844, DPR 2), ul. Sportowa, 13:00, clear. `before/` is `main`, `after/` this branch.

- `before/car.png` / `after/car.png` — middle button: "RĘCZNY" text → parking-brake icon
- `before/mtb.png` / `after/mtb.png` — "PRZÓD" / "TYŁ" → up / down arrows, "SPRINT" → bolt;
  the "Zsiądź" prompt no longer overlaps the weight-shift keys
- `before/foot.png` / `after/foot.png` — "BIEG" → bolt
- `after/mtb-landscape.png` — 844×390 landscape on the MTB
- `after/car-moving.png` — driving at speed: the "Wysiądź" button is hidden; it returns once the car stands still (compare `after/car.png`)
