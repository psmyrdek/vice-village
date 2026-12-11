# Next-gen checkpoint

Worktree ~/worktrees/vice-village-next-gen, branch feat/next-gen. Keep local. No stash, push, merge or edits to Villagers.ts.

Baseline and Pętle are committed. The map opens Zawody. Direct starts for Odcinki are being checked with gates.js on a landscape phone. Next come checkpoint deltas, the daily cup and final captures. Run node artifacts/next-gen/check.mjs and npm run build before committing.

Use npm run shot -- artifacts/next-gen/after-desktop --scenes artifacts/next-gen/scenes.json --eval @artifacts/next-gen/bench.js --hitches --state and repeat into after-mobile with --mobile --cpu 4. Boot ms goes to stderr. Compare eval medians and hitches against before-desktop and before-mobile. See DESIGN.md.
