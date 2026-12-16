# Mobile ground cover and pedestrians

Each before/after pair contains street.png (outer basin, driving) and village.png (Zarzecze, walking). Mobile portrait and landscape use the same pedestrian settings as desktop. Desktop retains its low vegetation. The mobile scene omits the entire vegetation group including grass, flowers, bushes and reeds. Terrain and trees remain independent.

At 13:00 in clear weather, the mobile population targets changed from 15 to 33 on the street and from 17 to 37 in the village. The village reached 37 in both phone orientations. Pedestrians appear progressively. The street reached 33 after 120 additional frames in portrait. Counts include people outside the camera view.

All six after captures returned empty frozen drift, zero invalid pixels and zero bad normals. To repeat, use a fresh directory per command.

```sh
npm run shot -- <dir> --scenes artifacts/mobile-walkers/scenes.json --mobile --strict
npm run shot -- <dir> --scenes artifacts/mobile-walkers/scenes.json --mobile --viewport 844x390 --strict
npm run shot -- <dir> --scenes artifacts/mobile-walkers/scenes.json --strict
npm run shot -- --state --mobile --pos -28,2211,16 --time 13 --weather clear --pixel-ratio 1.2 --strict --eval "(async()=>{await __vv.frames(120);return {crowd:__vv.state().villagers,vegetation:!!__vv.scene.getObjectByName('vegetation')}})()"
```
