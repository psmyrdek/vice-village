// Route checks for every Odcinek, through the debug API (npm run shot -- --state --eval @this-file):
//  1. surface under every route point (5 m apart) matches the mover; no gap between points;
//  2. stepping the mover along the polyline (debug pos jumps, 12 m apart) passes every checkpoint
//     in order and finishes;
//  3. the same run with one checkpoint passed wide (outside its radius, inside the off-route
//     limit) does not finish; a jump straight to the finish does not finish either.
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const deg = (h) => (h * 180) / Math.PI;
  const ids = window.RUN_IDS ?? vv.runs().gates.map((g) => g.id);
  const out = {};
  const start = async (g) => {
    await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, deg(g.h)], time: 13, weather: 'clear' });
    const t0 = performance.now();
    while (vv.runs().phase !== 'running' && performance.now() - t0 < 20000) await sleep(150);
    return vv.runs().phase === 'running';
  };
  /** Steps along the route; `shift(s)` gives a sideways offset (m, + right). Returns the end state. */
  const step = async (g, route, shift) => {
    const cps = [];
    const blocked = [];
    let last = -1;
    for (const [x, , z, h] of route.points.filter((_, i) => i % 3 === 0).concat([route.points[route.points.length - 1]])) {
      const s = route.points.findIndex((p) => p[0] === x && p[2] === z) * 4;
      const o = shift ? shift(s) : 0;
      await vv.apply({ pos: [x + Math.cos(h) * o, z - Math.sin(h) * o, deg(h)], settleFrames: 1 });
      const r = vv.runs();
      // Nothing solid on the route itself (posts, walls, the clubhouse)
      if (!shift && g.mover !== 'boat') for (const c of vv.colliders(x, z, 0.4)) blocked.push([Math.round(s), c.label]);
      if (r.nextCp !== last) { cps.push(r.nextCp); last = r.nextCp; }
      if (r.phase !== 'running') return { phase: r.phase, panel: r.panel, best: r.best[g.id], cps, at: Math.round(s), blocked };
    }
    await vv.frames(4);
    const r = vv.runs();
    return { phase: r.phase, panel: r.panel, best: r.best[g.id], cps, at: 'end', progress: r.progress, offRoute: r.offRoute, blocked };
  };
  for (const id of ids) {
    const g = vv.runs().gates.find((x) => x.id === id);
    const route = vv.runRoute(id, 4);
    const res = { mover: g.mover, length: Math.round(route.length), checkpoints: route.checkpoints.length, turns: route.turns };
    // 1. surface and continuity
    const counts = {};
    let maxGap = 0;
    let maxStepY = 0;
    route.surface.forEach((s, i) => {
      const k = s.startsWith('off:') ? 'off' : s;
      counts[k] = (counts[k] ?? 0) + 1;
      if (i) {
        const a = route.points[i - 1];
        const b = route.points[i];
        maxGap = Math.max(maxGap, Math.hypot(b[0] - a[0], b[2] - a[2]));
        maxStepY = Math.max(maxStepY, Math.abs(b[1] - a[1]));
      }
    });
    const offs = route.surface.map((s, i) => [s, i * 4]).filter(([s]) => s.startsWith('off:'));
    res.surface = counts;
    res.offRoadAt = offs.slice(0, 6);
    res.maxGap = +maxGap.toFixed(2);
    res.maxStepY = +maxStepY.toFixed(2);
    // 2. along the polyline
    vv.runs('reset');
    res.started = await start(g);
    res.clean = await step(g, route, null);
    // 3a. one checkpoint passed wide
    const mid = route.checkpoints[Math.floor(route.checkpoints.length / 2)];
    const wide = route.cpRadius + (g.mover === 'boat' ? 12 : 7);
    vv.runs('reset');
    await start(g);
    res.wide = { cpS: Math.round(mid[2]), offset: wide, ...(await step(g, route, (s) => (Math.abs(s - mid[2]) < route.cpRadius + 12 ? wide : 0))) };
    // 3b. straight to the finish
    vv.runs('reset');
    await start(g);
    const f = route.points[route.points.length - 1];
    await vv.apply({ pos: [f[0], f[2], deg(f[3])], settleFrames: 4 });
    await vv.frames(6);
    const r = vv.runs();
    res.jump = { phase: r.phase, panel: r.panel, best: r.best[id] };
    await sleep(800);
    res.jump.guideAfter = vv.runs().guideShown;
    out[id] = res;
  }
  vv.runs('reset');
  return out;
})()
