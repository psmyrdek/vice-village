# Car shadow on the mobile tier — verification captures

`npm run shot -- artifacts/mobile-car-shadow/<before|after>/ --scenes artifacts/mobile-car-shadow/scenes.json --mobile`
(390×844, DPR 2, mobile tier, ul. Sportowa, clear). Near shadow cascade 1024 px → 2048 px:
the stair-stepped edge of the car's cast shadow is gone. Still a harder edge than the
desktop tier's soft filter. The cost on a phone GPU was not measured.

- `car-shadow-chase` — chase camera, 15:18
- `car-shadow-close` — fixed camera on the shadow side of the car
- `car-shadow-morning` — chase camera, 9:00, long shadow
