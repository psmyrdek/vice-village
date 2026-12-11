// Samples the game's terrain height along the cross-sections used for the RMS check
// (artifacts/real-relief/README.md). Run: node scripts/shot.mjs --state --eval @artifacts/real-relief/scripts/sections.js
(() => {
  const sections = {
    'miedzybrodzie-ns': { from: [1100, -9300], to: [1100, -5800] },
    'przegibek-ew': { from: [-4900, -8215], to: [-1700, -8215] },
    'sola-valley-ew': { from: [-500, -5400], to: [4500, -5400] },
    'zywiec-ew': { from: [-1000, 2500], to: [4700, 2500] },
    'core-ew': { from: [-1150, 0], to: [1150, 0] },
  };
  const out = {};
  for (const [name, s] of Object.entries(sections)) {
    const n = Math.round(Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1]) / 25);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const x = s.from[0] + ((s.to[0] - s.from[0]) * i) / n;
      const z = s.from[1] + ((s.to[1] - s.from[1]) * i) / n;
      pts.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round(__vv.ground(x, z) * 100) / 100]);
    }
    out[name] = pts;
  }
  return out;
})()
