# Mobile frame cost and daylight

Before is b121dce. Each folder contains the named PNG and debug state from scenes.json.
Pogodna and evening show ul. Pogodna at 15:00 and 18:24. Basin and night show ul. Nad Witem outside Zarzecze at 15:00 and in light rain at 22:00. Traffic, hints and the cadence of the distant shadow map vary between frames.

Run from the root with a fresh output directory for each capture.

    npm run shot -- artifacts/mobile-light/after-portrait/ --scenes artifacts/mobile-light/scenes.json --mobile --strict --state
    npm run shot -- artifacts/mobile-light/after-landscape/ --scenes artifacts/mobile-light/scenes.json --mobile --viewport 844x390 --strict --state
    npm run shot -- artifacts/mobile-light/after-desktop/ --scenes artifacts/mobile-light/scenes.json --viewport 1280x720 --strict --state
    npm run shot -- /tmp/ride.png --vehicle roadbike --pos 135.4,102.4,79 --time 15 --weather clear --mobile --features traffic=0,villagers=0,skyTraffic=0,train=0,lakeLife=0 --uncapped --strict --eval @artifacts/mobile-light/ride.js
    node scripts/check-resolution.mjs

The 108-step ride ends at [126.57, 4.56, 100.68] in both runs. Final frame calls 369 → 367, triangles 706178 → 706176, textures 115 → 114. Across the ride the average call count was approximately 424 in both runs. The removed HDR intermediate alone is 585 × 1266 × 8 bytes at mobile DPR 1.5. Headless Chrome callback intervals include queueing and are unsuitable for estimating iPhone FPS. No physical iPhone measured.
