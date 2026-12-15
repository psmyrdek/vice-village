# The wał's path torn by the terrain

The LiDAR ground holds the real wał too, smeared over 5 m cells; where it was higher than the modelled one the grass came through the path and the slabs. `embankmentGround()` (`src/world/zarzeczeEmbankment.ts`) takes that copy out.

`before-*` (deployed game) / `after-*`, same cameras (`scenes.json`). `npm run test:shore` before: path 6.2 %, crest 8.0 % under the terrain, up to 0.24 m; after: 0. It also checks that no road within 150 m of the lake in Zarzecze climbs over 12 % or leans over 4 % (worst measured: 7.0 % and 2.1 %).
