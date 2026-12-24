# Village gardens and mobile vegetation

Before captures use dfbdbdd. The Pogodna and basin views are the clean-edges/after shots. The additional portrait scenes came from the same release through --live. Actors, moving shadows, weather particles and tip timing can vary.

- scenes.json shows Pogodna and the outer basin (Nad Witem) in the normal road bike view on desktop, mobile portrait and landscape.
- doors.json shows a street-facing entrance (door), a side lawn (yard) and another curve of Pogodna (corner).
- close.json shows the verge (garden), houses from the west (church), snowfall (snow) and a wooded road on Przegibek (pass).

    npm run shot -- artifacts/mobile-meadows/after-desktop/ --strict --scenes artifacts/mobile-meadows/scenes.json
    npm run shot -- artifacts/mobile-meadows/after-portrait/ --strict --mobile --scenes artifacts/mobile-meadows/scenes.json
    npm run shot -- artifacts/mobile-meadows/after-landscape/ --strict --mobile --viewport 844x390 --scenes artifacts/mobile-meadows/scenes.json

For the additional portrait views substitute doors.json and close.json. Ground wear and beds are visual approximations. They do not add solid objects, paving, or new traction surfaces.
