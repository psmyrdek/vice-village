# Mobile brake lever

Compare `../traffic-blender/icons-{portrait,landscape,desktop}/` at 4267e21 with
`after-{portrait,landscape,desktop}/` here. Both use the same icons.json.
Pogodna shows the road bike, basin the MTB on Nad Witem outside Zarzecze,
and car the pedal controls after returning to the car.

Run `npm run shot -- artifacts/brake-lever/after-portrait/ --mobile --strict --state --scenes artifacts/brake-lever/icons.json`.
For landscape add `--viewport 844x390`. For desktop use `--viewport 1152x720` without `--mobile`.
Each JSON sidecar records the visible SVG classes and accessibility labels.
