# Soła from Beskidzka to the Tresna outlet

The same four views in each before/after pair use `scenes.json` with clear weather at 15:00.
Run `npm run shot -- <directory>/ --scenes artifacts/sola/scenes.json --strict --state`.
Desktop uses 1440×810 at DPR 1. Add `--mobile` for 390×844 at DPR 2, and
`--viewport 844x390` for mobile landscape. Captures are stored as JPEGs.

- `aerial.jpg` shows the floodplain and both bridge approaches.
- `upstream.jpg` looks towards the Soła from above the eastern end of the bridge.
- `downstream.jpg` looks towards Jezioro Międzybrodzkie.
- `lake.jpg` shows the deck and piers from the lake.

The aerial frame went from 488 draw calls and 1,933,714 triangles to 529 and 1,978,148 on desktop.
Mobile portrait went from 233 and 429,078 to 217 and 420,974. Landscape went from 378 and
803,914 to 321 and 724,657. Traffic and streaming vary between runs.

The lake and river share an edge in OpenStreetMap (relation 16864830 and way 173441696).
The banks follow that way. GUGiK orthophotos and terrain data were used for cross-checks.
The submerged bed is modelled. The level remains −21.8 m relative to Jezioro Żywieckie.
Run `npm run test:shore` to check the outlet, the wide channel and the dry deck over water.
