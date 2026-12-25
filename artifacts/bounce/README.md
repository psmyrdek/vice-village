# Local light and porch fixtures

The before directories were captured via --live from d56fa2f. The after
directories use this change. Every PNG has state and checks in its JSON.
Camera settings, time, weather and starting poses match within each pair.
The bike rolls downhill on Nad Witem, shifting its chase camera by up to 2.1 m.
Actors, clouds, streaming and shadow refresh frames can also differ.

- desktop uses scenes.json. Pogodna, basin (Nad Witem) and gold are bike
  views. Eaves, gable, winter and evening are fixed house details. Oaks-day
  covers trees, night shows wet asphalt and the bike headlight outside the core.
- portrait and landscape repeat the two streets and house details with
  mobile.json and touch emulation. The local runs use --cold-shaders.
- checks uses checks.json in landscape. Porch, basin-dusk and wet cover
  nighttime and dusk, into-sun and pass check sunlight and a mountain
  corridor, overcast checks the variant with shadows and clouds disabled.

- switches uses switches.json for the same porch with groundShade off
  (light-only), bounce off (off) and both on again (restored).

Run from the repo root. Use --live in place of --cold-shaders for mobile
baselines and add --live to the other commands for deployed baselines.

```sh
node scripts/check-bounce.mjs
npm run shot -- artifacts/bounce/switches/ --mobile --viewport 844x390 --strict --state --scenes artifacts/bounce/switches.json
npm run shot -- artifacts/bounce/after-desktop/ --viewport 1152x720 --strict --state --scenes artifacts/bounce/scenes.json
npm run shot -- artifacts/bounce/after-portrait/ --mobile --cold-shaders --strict --state --scenes artifacts/bounce/mobile.json
npm run shot -- artifacts/bounce/after-landscape/ --mobile --viewport 844x390 --cold-shaders --strict --state --scenes artifacts/bounce/mobile.json
npm run shot -- artifacts/bounce/after-checks/ --mobile --viewport 844x390 --strict --state --scenes artifacts/bounce/checks.json
```

The bounce debug switch controls the local field, facade fill and porch lamps.
The groundShade switch independently controls the existing contact and lawn
map. The field approximates walls and crowns using a single weighted height
per metre and the closest entry fixture per two metres. Porch lighting has
no dedicated shadow pass. Objects under a lamp receive light without casting
a new shadow. The field fades out between 40 and 64 m along each world axis.
