# House depth

Compare the same files in before- and after- directories for desktop, portrait and landscape. The baseline is 68a6b32. The two rider baselines are the captures from bike-lean/after on that revision.

- beskidzka.png shows a two-storey home, garden, windows and eaves.
- street.png shows the street-facing entrances and gables.
- gable.png shows the roof edge from the side.
- basin.png and evening.png show the same cottage in a streamed chunk at (2347, 872), in rain and at dusk.
- roadbike.png and mtb.png show the chase view during a left turn from 28 km/h.

Run both commands from the repository root.

    npm run shot -- artifacts/house-depth/after-desktop/ --strict --scenes artifacts/house-depth/scenes.json
    npm run shot -- artifacts/house-depth/after-desktop/ --strict --scenes artifacts/house-depth/ride.json

Use --mobile for portrait and --mobile --viewport 844x390 for landscape, changing the output directory accordingly. The fixed views also check static transforms and invalid pixels and normals. Moving traffic, rain and shadow updates can vary between frames.
