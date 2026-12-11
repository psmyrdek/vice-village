// Drives the car with the autopilot along line 139, 9 m off the track on the platform side, from
// the north-west (west of the Beskidzka crossing) past Pietrzykowice Żywieckie and the field road
// to Sporysz (about 3.6 km): every rail cell is built while driving. Then two map jumps along the
// line (to the Żywiec end and back to Zarzecze). Returns the drive, the streaming report and the
// railway's state; run with --hitches (and --mobile --cpu 4 for a phone).
// Usage: node scripts/shot.mjs out/ --scenes artifacts/rail-139/drive-scenes.json --hitches \
//          [--mobile --cpu 4] --eval @artifacts/rail-139/scripts/drive-line.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { RAIL_PATH, RAIL_STOPS, railPointAt, railTangentAt } = await import('/src/world/railLine.ts');
  const side = RAIL_STOPS[0]?.side ?? 1;
  const path = [];
  for (let s = 700; s <= Math.min(RAIL_PATH.length - 200, 4300); s += 12) {
    const [x, z] = railPointAt(s);
    const [tx, tz] = railTangentAt(s);
    path.push([x - tz * 9 * side, z + tx * 9 * side]);
  }
  const h = (Math.atan2(-(path[1][0] - path[0][0]), -(path[1][1] - path[0][1])) * 180) / Math.PI;
  await vv.apply({ vehicle: 'car', pos: [path[0][0], path[0][1], h] });
  vv.hitches({ reset: true });
  vv.stream({ reset: true });
  vv.autopilot({ points: path, maxKmh: 80 });
  const t0 = performance.now();
  const end = path[path.length - 1];
  let stuck = 0;
  while (performance.now() - t0 < 400000) {
    const st = vv.state();
    const d = Math.hypot(st.pos[0] - end[0], st.pos[2] - end[1]);
    const p = vv.pilot?.();
    if (d < 30 || p?.done) break;
    if (p?.stuck) stuck++;
    await sleep(500);
  }
  vv.autopilot(null);
  const drive = { seconds: Math.round((performance.now() - t0) / 1000), stuckSamples: stuck, pos: vv.state().pos.map((v) => Math.round(v)) };
  const streamDrive = vv.stream();
  // Two jumps along the line, each waited out
  const jumps = [];
  for (const [x, z] of [[600, 3000], [-780, 640]]) {
    const j0 = performance.now();
    vv.mapJump(x, z);
    await sleep(200);
    while (vv.isJumping() && performance.now() - j0 < 20000) await sleep(100);
    jumps.push({ to: [x, z], ms: Math.round(performance.now() - j0), rail: vv.rail().track.loaded });
    await sleep(2500);
  }
  return { drive, jumps, stream: { done: streamDrive.done, forced: streamDrive.forced, usedMs: streamDrive.usedMs, overruns: streamDrive.overruns }, rail: vv.rail().track };
})()
