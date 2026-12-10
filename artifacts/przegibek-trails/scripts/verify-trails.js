// Checks of the MTB trails from Przełęcz Przegibek (no autopilot timing, see drive-trails.js):
//   npm run shot -- --state --eval @artifacts/przegibek-trails/scripts/verify-trails.js
// - every trail: surface, clearance, ribbon vs ground and vs the drawn tile (high detail, then with
//   the mover 1.7 km away so the trail's tiles are mid / far detail);
// - the jump to the trailhead from every mover;
// - walker, road bike, MTB and car placed on a trail (height, surface, speed on a stretch);
// - clamping: inside / outside a trail's strip, the road corridor and the basin edge;
// - run aborts (map jump, Backspace, leaving the trail, getting off), guidance and finish cleared;
// - frozen-matrix drift.
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ids = ['maslo', 'szus', 'agrafki', 'listonosz'];
  const out = {};
  const wait = async (ms) => { await vv.frames(3); await sleep(ms); };
  const settle = async () => { for (let i = 0; i < 200 && vv.state().streaming; i++) await vv.frames(5); await vv.frames(10); };

  // 1. Trails at high detail (mover at the middle of the network) and at mid / far detail
  await vv.apply({ vehicle: 'mtb', pos: [-2700, -8250, 270], time: 13, weather: 'clear' });
  await settle();
  out.trails = vv.trails();
  out.checkHigh = {};
  for (const id of ids) out.checkHigh[id] = vv.trailCheck(id, 2);
  await vv.apply({ pos: [-4600, -9800, 0] });
  await settle();
  out.checkCoarse = {};
  for (const id of ids) out.checkCoarse[id] = vv.trailCheck(id, 4);

  // 2. The jump from every mover (the debug vehicle switch puts the player in it where it is)
  out.jumps = {};
  for (const v of ['car', 'roadbike', 'foot', 'boat', 'mtb']) {
    if (v === 'boat') await vv.apply({ vehicle: 'boat' });
    else await vv.apply({ pos: [-240, 236, 0], snap: true, vehicle: v });
    const before = vv.state().vehicle;
    const r = await vv.trailJump();
    out.jumps[v] = { before, ...r, streaming: vv.state().streaming, colliders: vv.colliders(r.pos[0], r.pos[2], 1.2).length, gate: vv.runs().phase };
  }

  // 3. Each mover on a trail (maslo, a straight stretch at s ~ 300 m): feet / wheels on the surface,
  // the surface it reads; then held throttle along the trail for 12 s (bikes, car)
  const route = vv.runRoute('maslo', 2);
  const at = route.points[150];
  const ahead = route.points.slice(150, 400).map((p) => [p[0], p[2]]);
  out.movers = {};
  for (const v of ['foot', 'roadbike', 'mtb', 'car']) {
    await vv.apply({ vehicle: v });
    await vv.apply({ pos: [at[0], at[2], (at[3] * 180) / Math.PI] });
    await wait(300);
    const s0 = vv.state();
    const row = { y: s0.pos[1], ground: Math.round(vv.ground(at[0], at[2]) * 100) / 100, onRoad: s0.onRoad };
    if (v !== 'foot') {
      vv.autopilot({ points: ahead });
      await sleep(12000);
      const p = vv.pilot();
      const s1 = vv.state();
      vv.autopilot(null);
      row.after12s = { s: Math.round(p.s), stuck: p.stuck, kmh: s1.speedKmh, yMinusGround: Math.round((s1.pos[1] - vv.ground(s1.pos[0], s1.pos[2])) * 100) / 100 };
    }
    out.movers[v] = row;
  }

  // 4. Clamping
  const t0 = route.points[300];
  const nx = Math.cos(t0[3]);
  const nz = -Math.sin(t0[3]);
  out.clamp = {
    onTrailStrip20m: [[t0[0] + nx * 20, t0[2] + nz * 20], vv.clamp(t0[0] + nx * 20, t0[2] + nz * 20)],
    pastTrailStrip45m: [[t0[0] + nx * 45, t0[2] + nz * 45], vv.clamp(t0[0] + nx * 45, t0[2] + nz * 45)],
    basinEast: [[4800, 0], vv.clamp(4800, 0)],
    basinSouth: [[1000, 3300], vv.clamp(1000, 3300)],
    roadCorridor200m: [[-200, -6000], vv.clamp(-200, -6000)],
    farMountain: [[-4500, -9500], vv.clamp(-4500, -9500)],
  };

  // 5. Aborts: start a run, then end it each way
  const startRun = async (id) => {
    const g = vv.runs().gates.find((x) => x.id === id);
    await vv.apply({ vehicle: 'mtb', pos: [g.x, g.z, (g.h * 180) / Math.PI] });
    for (let i = 0; i < 100 && vv.runs().phase !== 'running'; i++) await sleep(200);
    vv.autopilot({ run: id });
    await sleep(4000);
    vv.autopilot(null);
    return vv.runs().phase;
  };
  out.aborts = {};
  const after = async () => { await wait(800); const r = vv.runs(); return { phase: r.phase, panel: r.panel, finishShown: r.finishShown, guide: r.guideShown, route: r.routeOnMap }; };
  out.aborts.jump = { started: await startRun('szus') };
  await vv.trailJump();
  Object.assign(out.aborts.jump, await after());
  out.aborts.backspace = { started: await startRun('maslo') };
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backspace' }));
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Backspace' }));
  await sleep(4000);
  Object.assign(out.aborts.backspace, await after(), { pos: vv.state().pos });
  out.aborts.leave = { started: await startRun('agrafki') };
  const p = vv.state().pos;
  await vv.apply({ pos: [p[0] + 60, p[2] + 60] });
  await sleep(1500);
  Object.assign(out.aborts.leave, await after());
  out.aborts.getOff = { started: await startRun('listonosz') };
  await vv.apply({ vehicle: 'foot' });
  Object.assign(out.aborts.getOff, await after());

  out.frozen = vv.frozen();
  return out;
})()
