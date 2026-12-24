# Silhouette regression

On 13b3adf, compare before-portrait/pogodna.png with before-portrait/without-shade.png. The stationary rider has a second outline outside both arms and legs only with contactShade enabled. The screen-space depth samples darken the road around the rider. The same effect applies to pedestrians. The game's terrain and directional shadows are independent.

Each device folder contains pogodna.png and basin.png (a streamed road outside Zarzecze). The before folders also contain without-shade.png, an A/B control on Pogodna. The UI hint can time out between captures.

    npm run shot -- artifacts/clean-edges/after-desktop/ --strict --scenes artifacts/clean-edges/scenes.json

For before captures on 13b3adf use baseline.json, which references the removed switch. Change the output folder and add --mobile for portrait or --mobile --viewport 844x390 for landscape.
