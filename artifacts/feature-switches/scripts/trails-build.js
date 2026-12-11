// Jumps from the spawn to Przełęcz Przegibek (the MTB trails' scenery builds on first approach)
// and returns the hitches of the jump, with the 'scenery mtb trails' event and its cost.
// Usage: node scripts/shot.mjs --state --hitches [--cpu 4] --eval @artifacts/feature-switches/scripts/trails-build.js
(async () => {
  const vv = window.__vv;
  vv.hitches({ reset: true });
  await vv.apply({ vehicle: 'roadbike', pos: [-2421.7, -8419.5] });
  await vv.frames(30);
  const h = vv.hitches({ all: true });
  const ev = h.records.flatMap((r) => r.events).filter((e) => e.kind === 'scenery');
  return { trailsBuild: ev, worst: h.worst.slice(0, 3) };
})()
