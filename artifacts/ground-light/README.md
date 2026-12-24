# Ground lighting

The before directories reuse the corresponding house-depth/after captures from 7c4159b. Compare matching files in the after directories. The desktop and the two mobile orientations use the same scenes.

- beskidzka.png shows soft shade along a foundation and meadow relief.
- street.png shows the transition from a garden to open grass.
- gable.png shows a tree and wall in sun and shadow.
- basin.png and evening.png show the same streamed cottage in rain and at dusk.
- roadbike.png and mtb.png show the chase view from a left turn at 28 km/h.

    npm run shot -- artifacts/ground-light/after-desktop/ --strict --scenes artifacts/ground-light/scenes.json
    npm run shot -- artifacts/ground-light/after-desktop/ --strict --scenes artifacts/ground-light/ride.json

Change the output folder and add --mobile for portrait or --mobile --viewport 844x390 for landscape. Fixed views check bad normals, invalid pixels and frozen object drift. The groundShade feature toggles the contact mask independently of normal detail. Traffic, rain and far shadow frames vary across runs.
