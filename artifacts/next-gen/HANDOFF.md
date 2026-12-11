# Next-gen handoff

The implementation, captures and measurements are complete on feat/next-gen in ~/worktrees/vice-village-next-gen. Local only. No stash, push or merge. Villagers.ts is untouched.

See README.md for commands, results and limits. The performance follow-up is to reproduce the stationary GPU or idle stalls on an isolated machine and a physical phone. The three-run median for the scripted drive meets budget. A single desktop pass picked up causes previously seen in the mobile baseline. No game logic or capture thresholds were changed to suppress hitches.

Run node artifacts/next-gen/check.mjs, node artifacts/next-gen/compare.mjs --final and npm run build to review.
