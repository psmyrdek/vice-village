# Per-camera instance ranges

Each folder pairs PNGs and JSON from the same Chrome session. The before frame has instanceCull off and the after frame has it on. Pogodna is in Zarzecze, basin is ul. Nad Witem outside Zarzecze and pass is the wooded road to Przegibek. The brake holds the bike while the scene settles. Final pose is in eval.pose, with small differences possible on slopes. Each of the 32 rows in eval.rows lists draw calls, triangles and the rolling JS time reported by the debug API. It covers eight far shadow updates on mobile. Traffic and other variable movers are disabled for the comparison.

    d=artifacts/mobile-culling
    npm run shot -- $d/portrait/ --mobile --scenes $d/scenes.json --strict --state --eval @$d/ride.js
    npm run shot -- $d/landscape/ --mobile --viewport 844x390 --scenes $d/scenes.json --strict --state --eval @$d/ride.js
    npm run shot -- $d/desktop/ --viewport 1280x720 --scenes $d/scenes.json --strict --state --eval @$d/ride.js
    node scripts/check-instance-ranges.mjs

In portrait the average submitted triangles fell from 758k to 694k on Pogodna, 634k to 572k on Nad Witem and 797k to 572k on Przegibek. This costs CPU checks and 16 bytes of cached sphere data per eligible instance. The JS time readings are rolling half-second samples and include unrelated work. These are geometry counts in Chrome, not a measure of Safari frame rate.
