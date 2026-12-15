# NPC behaviour

Drivers (`src/world/TrafficSystem.ts`, `src/world/driving.ts`) and villagers (`src/world/Villagers.ts`) react to the player and to each other.

- `mobile-photo.png`, `mobile-photo-flash-dusk.png`, `mobile-angry.png`: people next to a car the player has stopped (camera, flash in poor light only, angry wave)
- `mobile-knock.png`: a driver after being hit stops with the hazard lights on
- `mobile-lane-blocked.png`: a driver going round the player's standing car
- `measure.json` + `scripts/measure.js`: hard braking, overlaps, crossings and priority over five scenes
- `scenes.json` + `scripts/pose.js`: the captures above; `scripts/player.js`, `scripts/photo-count.js`: the player's car in the way of traffic and people

Not handled: a hit NPC car is not pushed by the impact, people do not react to a bike stopped beside them, children only wave. Backing away from a car stopped bumper to bumper has no run that shows it.
