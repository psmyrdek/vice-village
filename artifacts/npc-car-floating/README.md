# NPC car floating at Pietrzykowice, ul. Łączki (641, 3101)

## What was wrong

ul. Łączki (a living street running north–south to the map's south edge) passes under the
**DW 945/946 viaduct** (OSM bridge `1189566944`, "Most", 310 m long from (870, 3036) to (570, 3114)).
The railway also passes under it there. The deck is at 13.1 m and the street at 3.4–3.6 m, so there
is 9.7 m of clearance.

A bridge deck in the game is a plan shape with no levels. `getBridgeDeckHeight(x, z)` returned the
deck for any point inside the footprint, whatever was asking. `getWheelSurfaceY()` puts the deck
first, and every mover uses one or the other:

- NPC cars (`TrafficSystem.computePose`)
- the player's car, bikes and walker
- villagers

So anything on ul. Łączki that entered the 12 m strip under the viaduct was put on top of it.

The drawn road was never wrong. The streamed chunk draws ul. Łączki on the ground, because only a
bridge's own way is draped on its deck (`WorldStreamer` `deckRoad` / `terrainRoad`). The road beds
were also right, because `onRoadBridge()` tests the direction. Only the movers' queries were wrong.

Evidence, from the code before the fix:

- **Height queries along ul. Łączki** (`before-along-laczki.json`, `scripts/along-laczki.js`).
  From z 3090 to 3102, `getWheelSurfaceY` is 13.10–13.11 while the ground is 3.41–3.62. The deck
  query returns 13.1 there. There is no raised strip.
- **Every mover put down under the viaduct** (`before-movers.json`, `scripts/movers.js`). The car,
  road bike, MTB and walker all stood at y 13.1, which is 9.65 m above the ground.
- **Driving through** (`before-movers-drives-live.json`, the same script on the deployed `main`).
  No mover could pass along ul. Łączki under the viaduct, so none of the four finished the route
  in 1500 frames. Walker, road bike and MTB stopped at the viaduct's edge at (634–635, 3089–3090):
  the walker refuses a 9.7 m step, and the viaduct's guard rails (`BRIDGE_BARRIERS`) are flat
  segments with no height, so they block everyone at ground level. The car got deflected
  sideways, reaching 2.7 m over the ground at (648, 3086).
- **NPC wheel gap.** A car with some tyres inside the footprint and some outside fits its body
  plane through 13.1 m and 3.6 m contacts, then is lifted to the highest tyre. That explains the
  reported 6.8 m. `wheelGap` is measured against the same query, so it reads 0 for a car fully
  under the deck. That is why the map-wide sweep did not show this case.
- **This is the only such place on the map** (`underpasses.json`, `scripts/underpasses.js`). Of
  every core and basin road, ul. Łączki is the only one that crosses under a road deck or through
  a bridge's guard rail.

Candidates ruled out:

- Grading or ground missing at the map edge: `ground()` is smooth here, and the road beds are right.
- A tile not built at high detail: the drawn road lies on the ground.
- A route leaving the playable area: the cars were inside it.

The bridge-deck candidate was right in a narrower form. The deck is real, but it was applied to
movers passing under it.

## Fix: decks and their rails know which level a mover is on

- **`mapData.ts`**
  - `getBridgeDeckHeight`, `getBridgeDeckNormal`, `getWheelSurfaceY` and `getRoadSurfaceHeight`
    take an optional `levelY`, the mover's own height. A mover more than `DECK_UNDER_CLEARANCE`
    (2.5 m) below the deck is under it and gets the ground. Near a deck's ends the deck is within
    2.5 m of the ground, so it counts for everyone as before.
  - Without `levelY` nothing changes, so scenery builders and checks behave as before. `road-check`
    counts are identical.
  - `deckLevelAt(x, z, dx, dz)` gives the level of something heading along a road: the deck if it
    runs along one, else the ground. This is the same direction rule the road beds and the drawn
    roads use.
  - `moverResetLevel()` gives the level after a reset:
    - the level given, or
    - the mover's own height if the reset leaves it in place, or
    - `deckLevelAt`.
  - Bridge guard rails carry `footY(t)`, the deck or track bed they stand on.
    `isBelowBarrier(bar, t, y)` lets a mover under the bridge pass under its rails. Street
    guardrails and the dam's rails have no `footY` and stop everyone, as before.
- **`TrafficSystem.ts`.** The NPC level is `deckLevelAt` from the car's heading (`carLevel()`).
  It needs no memory, so a car is right the moment it spawns or is drawn again. The pose,
  `wheelGap`, the view test (spawning and recycling), the spawn's lake test and the night glow
  all use it.
- **`CarPhysics.ts`, `BikePhysics.ts`, `WalkerPhysics.ts`.**
  - Each keeps a `level`: the height of the frame before, set on reset by `moverResetLevel`.
  - Every deck height and deck normal query uses that level.
  - Each skips a bridge rail it is under.
  - `WalkerPhysics.reset` takes the height of what the walker steps out of.
- **`main.ts`.**
  - Stepping out of the car, a bike or the boat, and the debug vehicle switch, pass the vehicle's
    height to the walker.
  - Skid marks lie at the car's level.
  - The map jump's destination height uses `deckLevelAt`.
- **`Villagers.ts`.**
  - Feet follow `ground(x, z, onRoad, v.y)`.
  - Spawns are put on the ground. Spawns already kept off decks.
  - A street under a viaduct keeps its pavement line: `baseLat` tests "on the deck" by direction.

## Results

Movers on the spot, after the fix (`after-movers.json`):

- **Put down under the viaduct:** the car, road bike, MTB and walker all stand at y 3.50–3.56,
  which is 0.10–0.11 m over `ground()`. That is the asphalt lift.
- **Put down on the viaduct at (700, 3080):** all four stand at 12.18, unchanged from before.
- **Driven along ul. Łączki under it:**
  - every mover finishes the route (129–288 frames);
  - the most they reach over the ground is 0.10–0.13 m;
  - the car drives under the rails without hitting them.
- **Car driven along the whole viaduct:** it stays on the deck (minimum 1.47 m over the ground
  below it, i.e. at the abutments), as before.
- **NPC cars on DW 945/946 on the deck:** wheelGap 0 before and after.

Captures (`scenes.json`: same scene, 1440×810, DPR 1, 15:00, clear, trees off for a clear view).
In each "before" picture the car or walker stands on the deck:

- `before/car-under-viaduct.png` and `after/car-under-viaduct.png`: the car put down on ul. Łączki.
  Before, it was on the deck; after, it is on the street under the viaduct.
- `before/foot-under-viaduct.png` and `after/foot-under-viaduct.png`: a view from under the viaduct.
- `before/car-on-viaduct.png` and `after/car-on-viaduct.png`: the car on the viaduct, unchanged.

Map-wide wheel-gap sweep (`scripts/wheel-gap-sweep.js`, 17:00, 25 samples per place). It is the
life-map-wide sweep plus `laczki-viaduct` (630, 3060), `zywiec-south-edge` (1323, 3100) and a
`groundGap` measure. `groundGap` is the body over `__vv.ground()` for cars not on a deck. It does
not trust the deck query, and its baseline is the 0.1 m asphalt lift. Traffic is random, so the
worst car differs between runs. The code path is identical wherever no deck footprint is under a
tyre.

- **core Beskidzka:** before 0.023, after 0.029. groundGap after: 0.145.
- **core Staszica:** before 0.026, after 0.026. groundGap after: 0.12.
- **Żywiec Sienkiewicza split:** before 0.039, after 0.034. groundGap after: 0.149.
- **Żywiec Rondo Jänicha:** before 0.008, after 0.005. groundGap after: 0.106.
- **Tresna, dam:** before 0.097, after 0.362. The after value is ul. Żywiecka (2725, -2597), the
  known twisted bed. groundGap after: 0.551, same car.
- **Tresna, ul. Wąska:** before 0.067 (ul. Nad Jeziorem), after 0.155 (ul. Plażowa, 2241, -2132,
  hidden car). groundGap after: 0.241.
- **Oczków:** before 0.043, after 0.026. groundGap after: 0.163.
- **Międzybrodzie (below the dam):** before 0.033, after 0.044. groundGap after: 0.162.
- **Przegibek hairpins (corridor):** before 0.135 (ul. Piękna, -2174, -8360), after 0.029.
  groundGap after: 0.127.
- **Pietrzykowice:** before 0.019, after 0.037. groundGap after: 0.127.
- **ul. Łączki / viaduct:** before 0.018, after 0.082. The after value is Aleja Wolności, a hidden
  car. groundGap after: 0.181.
- **Żywiec south edge:** before 0.084, after 0.083. groundGap after: 0.185.

The worst gap after the fix is 0.362 at Tresna ul. Żywiecka. That is the known 0.35 m place: it
has no deck near it and this change does not touch it. ul. Nad Jeziorem measured 0.067 m in the
before run.

Two other gaps over 0.1 m were met: ul. Piękna (-2174, -8360) at 0.135 before, and ul. Plażowa
(2241, -2132) at 0.155 after. Neither is this bug. `scripts/other-gaps.js` finds no deck cell
within 5 m of either. The ground varies 2.35 m and 1.53 m over 10 × 10 m there, so these are
steep or twisted beds, like the Tresna cases. They belong to the road-bed owner.

Raw outputs: `sweep-before-raw.txt` and `sweep-after-raw.txt`. The before run used the
life-map-wide script with the two added places, without `groundGap`.

`node scripts/road-check.mjs` gives identical output before and after. `npm run build` passes.

## Cases (AGENTS.md rule 7)

- **Who moves**
  - The car, both bikes and the walker follow their own previous height.
  - NPC cars follow their heading: along the deck they are on it, crossing it they are under it.
  - Villagers follow their own height.
  - Boats meet no decks over water at a different level. Bridges over the lake are crossed under,
    and boats never used the deck query.
- **Getting out or in mid-way.** The walker takes the vehicle's height, so getting out on the
  viaduct leaves the walker on the deck, and getting out under it leaves the walker on the street.
  A vehicle parked under the viaduct and taken again keeps its level, because a reset in place
  keeps the height.
- **Jumps, teleports and scenes.**
  - These put the mover on the deck if it heads along it, else on the ground.
  - Snapping to ul. Łączki puts it under the deck. Snapping to DW 945/946 puts it on the deck.
  - A teleport heading across a deck lands under it. This is the same rule the road beds use.
- **Rails.**
  - Bridge rails stop a mover at the deck's level and let one under the deck pass.
  - Rails on the ground (street guardrails, dam) still stop everyone.
  - Rail-bridge rails use the track bed. No road on the map passes under a rail bridge today.
- **Not handled: the viaduct's piers and abutments are not colliders.** A mover off the street
  under the viaduct can drive through a pier. This was already the case before.
- **Not handled: street furniture.** Lamps and posts are still skipped inside a deck footprint, so
  ul. Łączki has none for the 12 m under the viaduct.
- **Not handled: Odcinki route surface labels.** `Runs.ts` and the "bridge" surface label in
  `main.ts` still read the footprint without a level. No route passes under a deck.
