# Residential details

All PNGs have state and diagnostic JSON alongside. The original street views
are in ../valley-light/final-{portrait,landscape,desktop} at 0f08073.
The corresponding new views are in portrait, landscape and desktop.
scenes.json is identical in both series. Pogodna, gold and garden show the
village at 15, 16:48 and 14. Basin and night show Nad Witem outside the
core at 15 in clear weather and at 22 in light rain.

The additional fixed cameras in details.json compare the deployed 0f08073
(reference, --live) to this revision (details-final). Gable faces the attic,
eaves covers the door and dormer, winter and evening repeat the latter view
in snow and after dark. NPCs, clouds, streaming state and shadow refreshes
can vary between frames. The roof additions are procedural, not surveyed.

Run from the repo root, adding --live only when capturing a deployed baseline.

```sh
npm run shot -- artifacts/attics/details-final/ --viewport 1152x720 --scenes artifacts/attics/details.json --strict --state
npm run shot -- artifacts/attics/portrait/ --mobile --cold-shaders --scenes artifacts/attics/scenes.json --strict --state
npm run shot -- artifacts/attics/landscape/ --mobile --viewport 844x390 --scenes artifacts/attics/scenes.json --strict --state
npm run shot -- artifacts/attics/desktop/ --viewport 1280x720 --scenes artifacts/attics/scenes.json --strict --state
```
