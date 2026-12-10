// Rides the MTB trail runs with the debug autopilot (real controls and physics) and reports each.
// Usage: npm run shot -- --state --eval @artifacts/przegibek-trails/scripts/drive-trails.js
// window.RUN_IDS picks the runs (default: the four trails), window.RUN_WEATHER the weather,
// window.PILOT_OPTS options for the autopilot.
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ids = window.RUN_IDS ?? ['maslo', 'szus', 'agrafki', 'listonosz'];
  const out = [];
  for (const id of ids) {
    const g = vv.runs().gates.find((x) => x.id === id);
    await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, (g.h * 180) / Math.PI], weather: window.RUN_WEATHER ?? 'clear', time: 13 });
    const t0 = performance.now();
    while (vv.runs().phase !== 'running' && performance.now() - t0 < 20000) await sleep(200);
    if (vv.runs().phase !== 'running') { out.push({ id, error: 'did not start', runs: vv.runs() }); continue; }
    vv.autopilot({ run: id, ...(window.PILOT_OPTS ?? {}) });
    const limit = g.medals[2] * 2.2;
    let last = null;
    let maxKmh = 0;
    const samples = [];
    while (true) {
      const r = vv.runs();
      if (r.phase !== 'running') { last = r; break; }
      const st = vv.state();
      maxKmh = Math.max(maxKmh, st.speedKmh ?? 0);
      if (samples.length < 400) samples.push([Math.round(r.time), Math.round(r.progress), r.nextCp, Math.round(r.offRoute), st.speedKmh ?? null]);
      if (r.time > limit) { last = r; break; }
      await sleep(500);
    }
    const p = vv.pilot();
    vv.autopilot(null);
    out.push({ id, length: g.length, medals: g.medals, best: last.best[id], medal: last.medals[id], phase: last.phase, panel: last.panel, maxKmh, pilot: p, track: samples.filter((_, i) => i % 8 === 0) });
    await sleep(1500);
  }
  return out;
})()
