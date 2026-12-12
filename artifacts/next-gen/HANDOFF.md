# Next-gen handoff

The gameplay iteration, captures and measurements are complete on feat/next-gen in ~/worktrees/vice-village-next-gen. Local only. No stash, push or merge. Villagers.ts is untouched.

See README.md for commands, results and limits. The performance follow-up is to reproduce the stationary GPU or idle stalls on an isolated machine and a physical phone. The three-run median for the gameplay revision d0fe1ab met budget. A single desktop pass picked up causes previously seen in the mobile baseline. No game logic or capture thresholds were changed to suppress hitches.

Run node artifacts/next-gen/check.mjs, node artifacts/next-gen/compare.mjs --final and npm run build to review.

## Graphics follow-up at cf48741

The graphics work is local on the same branch. Build and gameplay tests pass. See light/README.md for matched captures and the unresolved performance exceptions. Run node artifacts/next-gen/compare.mjs --control for the interleaved original versus graphics comparison and --light for the historical comparison. The desktop drive misses its hitch budget in both, despite lower calls and JS. Mobile Sportowa JS misses in the control. Mobile drive hitches miss in the historical comparison.

The next useful investigation is GPU timing on a dedicated machine, separating compositor waits from rendering. Compare clouds, mood and chunkCull individually on the same Żywiec drive. Keep the 120-frame benchmark unchanged and add equal-distance samples separately to control for the additional scenery visible around 50 m. The existing switch test is light/cull.js. No hitch thresholds were altered.
