# Phone rendering resolution

Before is live b5ca1e9. The after captures use the same scenes.json. Pogodna is
in Zarzecze, basin is Nad Witem outside the core. The two roadbike views are
pinned at 15:00 in clear weather. Chrome emulates the mobile viewport, not
iPhone hardware or Safari. The world streams while actors move, so draw counts
vary. No geometry budgets, textures, AA or shadow settings changed.

- before-portrait and after-portrait use --mobile --dpr 3. At 390×844 CSS pixels
  the maximum drawing buffer goes from 585×1266 to 780×1688.
- before-landscape and after-landscape add --viewport 844x390.
- before-desktop and after-desktop use --viewport 1152x720. Both render at 1×.
- The paired shots pin the maximum. Run e.g.
  `npm run shot -- artifacts/phone-resolution/after-portrait/ --mobile --dpr 3 --strict --state --scenes artifacts/phone-resolution/scenes.json`.
  The after sidecars also record the canvas dimensions.
- auto.png was a smoke test with concurrent Chrome sessions. auto-before.png and
  auto-after.png were taken sequentially with --pixel-ratio auto on Pogodna.
  The paired JSONs record [scale, fps, calls, triangles] once per second for 12 seconds.
  These test adaptation under load, not phone frame rates.
- `node scripts/check-resolution.mjs` tests 30 Hz caps, stalls, overload,
  recovery, a failed increase and retry, tablet and reduced memory limits.
