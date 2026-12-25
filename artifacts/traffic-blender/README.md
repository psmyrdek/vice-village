# NPC traffic and bicycle controls

Run `node scripts/bake-traffic.mjs` with Baku 0.7.5 (`ba`) on PATH from the project root.
The generator reads the same specs as the distant meshes. Blender triangulates the
bodywork, bevels and wheels in a rollback session. Vite fingerprints the resulting
536272-byte asset. Each model shares three draw batches across its paint variants.
The close-up range is 45 m on mobile and 75 m on desktop with 4 m of hysteresis.
The previous models also cover a pending or failed download.

- `far/` and `near/` show the original geometry and replacement under the same current materials.
  Each pair uses a stationary debug fixture, no unrelated traffic or pedestrians.
  Sedan and SUV show the front, city the side, hatchback, kombi and van the back.
  Kombi is on Nad Witem outside the core. The other five are on Pogodna.
  Use `npm run shot -- artifacts/traffic-blender/near/ --scenes artifacts/traffic-blender/near.json --viewport 1056x624 --strict --state` and substitute far for near.
- `before-*` (live main d353763) and `after-*` (local traffic change with cold shaders, before the icon change)
  show the same two road-bike views. Pogodna is in Zarzecze and basin is on Nad Witem.
  Use scenes.json for desktop 1152×720 and mobile.json for portrait (--mobile) and landscape (--mobile --viewport 844x390).
  Moving cars may be distant. The JSON sidecars record each scene and its checks.
- `follow.png` shows actual moving traffic with lamps on. The debug script toggles
  trafficDetail off and on and checks the moving car at close range. The recorded
  SUV had the same 3 mm wheel gap in both samples. To repeat use
  `npm run shot -- artifacts/traffic-blender/follow.png --pos -60,-20 --snap --time 21.8 --weather lightRain --no-ui --strict --state --eval @artifacts/traffic-blender/follow.js`.
- `icons-*` with icons.json checks roadbike (pogodna), MTB (basin) and the switch back to car (car)
  in each viewport. The JSON records the visible SVG classes and accessibility labels.
  The mobile checks emulate touch in Chrome. They do not measure iPhone Safari performance.
