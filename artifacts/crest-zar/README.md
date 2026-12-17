# Żar lights and a road crest

- `ridge.webp` looks towards Żar through the wall of a house. All three distant lamps should be occluded.
- `summit.webp` looks in the same direction from above the house. The three lamps remain visible.
- `crest.webp` shows the car after 21 ticks at 60 Hz with a rolling start at 48 m/s. The wheels clear the road. The physics suite checks the landing and a slower pass.

Run `npm run shot -- <directory>/ --scenes artifacts/crest-zar/scenes.json` with the same viewport for before and after. Desktop uses 1200×675 DPR 1. Mobile uses `--mobile` at 390×844 and 844×390 DPR 2.
