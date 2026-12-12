# Vice Village previews

The production artwork lives in `public/social/`. Both cards use the in-game camera on ul. Beskidzka at sunset. The square view has a wider vertical field of view to keep the spoiler and tyres visible. The icon uses the first letter of the loading wordmark. The overlay in card.js runs only during capture.

Recreate the source PNGs from the project root on macOS with Chrome.

```sh
npm run shot -- /tmp/vv-wide/ --scenes artifacts/social/scenes.json --viewport 1200x630 --dpr 1 --eval @artifacts/social/card.js
npm run shot -- /tmp/vv-square/ --scenes artifacts/social/square.json --viewport 1200x1200 --dpr 1 --eval @artifacts/social/card.js
npm run shot -- /tmp/vv-icon/ --scenes artifacts/social/scenes.json --viewport 192x192 --dpr 1 --eval @artifacts/social/card.js
```

Export the two zarzecze.png cards as JPEG at quality 91. Keep the icon as PNG. Use fresh filenames when replacing artwork and update index.html so preview caches can distinguish releases.
