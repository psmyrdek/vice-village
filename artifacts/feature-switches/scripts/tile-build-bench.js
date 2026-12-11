// Builds high-LOD terrain tiles the way the streamer does (__vv.tileCost) a little after it is
// called, so that --profile records where a tile's cost goes; returns nothing itself.
// Usage: node scripts/shot.mjs --state --pos 1341,3064 --profile 3000 --eval @artifacts/feature-switches/scripts/tile-build-bench.js
(() => {
  setTimeout(() => {
    window.__benchResult = [[1, 3], [2, 2], [0, 2], [1, 2]].map(([cx, cz]) => window.__vv.tileCost(cx, cz, 'high', 2));
  }, 300);
  return 'scheduled';
})()
