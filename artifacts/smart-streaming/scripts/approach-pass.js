// Drives the car up the Przegibek road with the autopilot, from about 6.5 km before Przełęcz
// Przegibek to the pass: the MTB trails' scenery is queued when its first terrain tile appears
// (about 4 km out) and must build without a long frame. Returns the drive and the streaming report.
// Usage: node scripts/shot.mjs out/ --scenes <(echo '[{"name":"approach","time":13,"weather":"clear"}]') \
//          --hitches [--mobile --cpu 4] --eval @artifacts/smart-streaming/scripts/approach-pass.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { PRZEGIBEK_ROUTE } = await import('/src/world/mapData.ts');
  const pts = PRZEGIBEK_ROUTE;
  // Walk back from the pass (the route's end) 6.5 km
  let s = 0;
  let i = pts.length - 1;
  while (i > 0 && s < 6500) {
    s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    i--;
  }
  const path = pts.slice(i);
  const h = (Math.atan2(-(path[1][0] - path[0][0]), -(path[1][1] - path[0][1])) * 180) / Math.PI;
  await vv.apply({ vehicle: 'car', pos: [path[0][0], path[0][1], h] });
  vv.hitches({ reset: true });
  const stream = (o) => (typeof vv.stream === 'function' ? vv.stream(o) : null); // (absent before the scheduler)
  stream({ reset: true });
  vv.autopilot({ points: path.map((p) => [p[0], p[1]]), maxKmh: 90 });
  const t0 = performance.now();
  const end = path[path.length - 1];
  let trailsQueuedAt = null;
  while (performance.now() - t0 < 600000) {
    const st = vv.state();
    const d = Math.hypot(st.pos[0] - end[0], st.pos[2] - end[1]);
    const rep = stream();
    if (rep && trailsQueuedAt === null && (rep.trails.pending > 0 || rep.trails.colliders > 0)) trailsQueuedAt = Math.round(d);
    if (d < 40 || vv.pilot()?.done) break;
    await sleep(500);
  }
  vv.autopilot(null);
  const rep = stream();
  return { seconds: Math.round((performance.now() - t0) / 1000), trailsQueuedAtDistance: trailsQueuedAt, stream: rep && { trails: rep.trails, done: rep.done, forced: rep.forced, usedMs: rep.usedMs }, pos: vv.state().pos };
})()
