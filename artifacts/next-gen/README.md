# Vice Village · Zawody

[Graphics update, captures and current performance exceptions](light/README.md) · The measurements below cover the gameplay iteration before the lighting changes.

Open the map with M or the phone's map button. Choose the flag marked **Zawody**. The map stays visible beside the desktop list. Portrait phones get a scrollable bottom sheet and landscape phones a right-hand sheet. The chip row scrolls horizontally.

## Play

- **Pętle** has eight races with no prescribed road. Try [Sąsiedzi at Szałas](http://localhost:5173/?pos=66,2,-90&vehicle=foot&time=15&weather=clear). Select Sąsiedzi, visit the church and the marina, then return to Szałas. Entering the first circle starts the clock. The arrow shows the next stop and the distance to its edge. The bright ring on the map marks the same target. Each loop has a saved best time shared by all modes. Finish all eight for lime paint.
- **Odcinki** brings the right vehicle or walker to any of eight start gates. Try [Szus](http://localhost:5173/?pos=-3248,-8213,-104&vehicle=mtb&time=13&weather=clear) from the list for an automatic brake hold until the countdown ends. **Powtórz** returns to the last run started this session.
- **Splits** appear beside the run clock at each checkpoint. Try [Żywiec](http://localhost:5173/?pos=1341.5,3064,19.66&time=13&weather=clear) twice. A first attempt shows checkpoint count. Green minus means ahead of your record, red plus means behind. A faster finish replaces the entire set of splits. An old save without splits needs a matching or faster finish. A revised route drops its splits along with the time.
- **Puchar dnia** picks one MTB trail and two other disciplines. The best time for each leg on the local calendar day of the finish counts, even when starting at a gate directly. Bronze, silver and gold give one, two and three points. Win a medal in all three on the same day for raspberry paint. The list refreshes when opened. Lifetime times and unlocked paints survive the daily reset.

Use npm run dev for the links. The examples below run their own server.

## Rules and limits

- Loops use horizontal distance to a place. A road, kerb, meadow, pier, bridge, dam or short jump over a bump all count. Reversing counts. Standing in a circle only advances once. Walking, running, wading, swimming, riding, driving and boating share the clock. Only the player scores. A submerged car or bike cannot claim a stop. A boat cannot reach inland stops and a car cannot take the open-water mark. Choose a suitable mode or change along the way.
- The clock keeps running on the map. Selecting a different event, cancelling, a map jump, Backspace or reloading ends the attempt. Regular Odcinki gates are inactive during a loop. The original Odcinki rules still require one mover and consecutive checkpoints. A parked vehicle stays where it was left until selected again. A race start uses the existing frosted jump and changes transport under cover.
- The same logic applies in rain, fog, darkness and daylight. Existing traction, visibility, traffic and water levels determine the difficulty. No new geometry, physical barriers, traffic behaviour or villager logic. Pętle uses the existing discovery circles plus a road point along the lower Soła. The loops debug feature switch cancels an active loop when disabled. The cup and splits are scored on events.

## Reproduction and evidence

Run from the worktree root.

```sh
npm run build
node artifacts/next-gen/check.mjs
npm run shot -- artifacts/next-gen/desktop --scenes artifacts/next-gen/play.json --state
npm run shot -- artifacts/next-gen/portrait --scenes artifacts/next-gen/play.json --state --mobile
npm run shot -- artifacts/next-gen/landscape --scenes artifacts/next-gen/play.json --state --mobile --viewport 844x390
npm run shot -- --state --mobile --viewport 844x390 --time 21 --weather lightRain --eval @artifacts/next-gen/gates.js
```

- The deterministic check passes all eight loop sequences, cancellation, invalid stops, all eight Odcinki with three attempts each, merge and reload, paint unlocks, malformed splits, daily rotation and rollover. It feeds positions into the real trackers with an in-memory storage boundary. It does not simulate vehicle physics.
- gates.json records the five real vehicle starts from gates.js on landscape mobile in rain at night. The earlier phone/ shots show the first loop implementation before adding the other tabs.
- Each comparison folder has village.png on Sportowa, map.png over Tresna in night rain, and drive.png on the Żywiec route. The matching JSON includes the initial state, sample medians in eval and the hitch summary. The capture tool records state before the script, so the final drive position differs from state.pos. Traffic moves independently.
- File groups before and after are the initial comparison and final is the optimized build. Each group has desktop and mobile subfolders named with a hyphen, for example final-mobile. All measurements used scenes.json and bench.js, the default desktop viewport at DPR 1 and 390 × 844 at DPR 2 with --mobile --cpu 4. Each sample takes 120 rendered frames, one state().render reading per frame. jsMs itself is the game's rolling average. Hitches on the drive include autopilot setup. The capture point is frame 120, so different frame rates and traffic can put the car at different distances.
- Boot is browser navigation to the shot tool observing __vv.ready, including dev server module loads. The only capture tool change logs this value. boot-before.json and boot-after.json contain the first observations. repeats.json has two more trials per tier for each version, in original, modified, modified, original order. repeat.mjs serves the original changed modules from 2b5d990 directly through Vite. All browser work uses npm run shot. final.json has three fresh trials per tier after the optimization. Compare medians with node artifacts/next-gen/compare.mjs --final. The commands to regenerate repeat data overwrite the corresponding measurements.
```sh
npm run shot -- artifacts/next-gen/sample --scenes artifacts/next-gen/scenes.json --eval @artifacts/next-gen/bench.js --hitches --state
npm run shot -- artifacts/next-gen/sample-mobile --scenes artifacts/next-gen/scenes.json --eval @artifacts/next-gen/bench.js --hitches --state --mobile --cpu 4
node artifacts/next-gen/repeat.mjs
node artifacts/next-gen/repeat.mjs --final
```

## Performance

Medians of three independent page loads per version and tier. Each scene lists draw calls, triangles and JS milliseconds in that order. The drive is the opening of Żywiec, with traffic and scenery enabled.

- Desktop boot went from 8,059 to 7,213 ms.
- Sportowa went from 761 / 2,543,659 / 7.9 to 757 / 2,543,731 / 7.1.
- Tresna map went from 497 / 2,646,367 / 6.9 to 499 / 2,646,531 / 6.9.
- Żywiec went from 731 / 2,250,666 / 7.9 to 727 / 2,252,874 / 8.2. Drive hitches went from 0 to 0.
- Mobile at 4× CPU slowdown booted in 11,990 and 11,672 ms respectively.
- Sportowa went from 306 / 1,069,138 / 7.8 to 305 / 1,068,242 / 7.3.
- Tresna map went from 261 / 1,065,804 / 6.8 to 260 / 1,065,780 / 5.9.
- Żywiec went from 341 / 879,911 / 8.8 to 310 / 881,565 / 7.6. Drive hitches went from 22 to 12.

The largest increase among those medians was 3.8% for desktop drive JS. The first implementation missed the threshold for mobile boot and drive JS, and desktop drive hitches rose to 2. The optimized build stops fixed scene and streaming parents from forcing matrix updates through frozen scenery. It also skips unused discovery targeting during races.

**Variance and exceptions.** The original drive logged GPU or idle, scenery build, geometry upload and debug tool stalls across both tiers. The final drive introduced no category outside that set. Looking at desktop alone, one final trial logged six hitches from GPU or idle, scenery build and the debug tool. Neither of the other desktop drives hitched. The original desktop trials had zero. Thus per-tier cause parity and a hard limit on every individual sample are unverified. Outside the scripted drive, median stationary hitches rose from 0 to 37 in the desktop village, 0 to 4 in the mobile village and 0 to 23 on the mobile map. The desktop map stayed at zero. These additional captures include mostly GPU or idle stalls. No stall was attributed to race logic. The three-run median cannot establish the cause of the variation. The fixed-frame drive covers a variable distance and is a short test, not a sustained frame-rate guarantee.

## Gameplay checks and remaining uncertainty

- In desktop/, portrait/ and landscape/, board.png shows loop selection, loop.png the active compass, cup.png today's standings, runs.png all starts and split.png a first checkpoint against a synthetic reference time. The paired JSON reports zero transform drift in all 15 captures. The first landscape attempt loaded the reference after the run had started and showed 1/22. play.json now loads it before entering the gate. The rerun showed −4.6 s. The parallel capture servers initially reported a Vite dependency-cache rename race. All three pages loaded and completed the checks, with the landscape series repeated separately.
- lap.png and lap.json show a complete car lap through Szałas, church, Halny and back. The pilot drove with the real controls, traffic and physics. The stops advanced at 10.3 and 34.2 seconds. The record saved as 66.8 seconds. Reproduce with the following command.
```sh
npm run shot -- artifacts/next-gen/lap.png --state --viewport 800x450 --vehicle car --pos 79.6,3.2,-84 --time 15 --weather clear --eval @artifacts/next-gen/lap.js
```
- The other seven loops passed tracker tests. They have not each been driven end to end. Night rain was tested at all five types of direct start. The full cross-product of weather, surface, mover and route was not played. The browser tests emulate phones in Chrome. Physical devices, Safari, subjective enjoyment and long-term retention remain unverified.
