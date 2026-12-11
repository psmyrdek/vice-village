// Drives Odcinki with the debug autopilot (real controls and physics) and reports each result.
// Usage: npm run shot -- --state --eval @artifacts/round-4/scripts/drive-runs.js
// window.RUN_IDS (set by a scene "eval") picks the runs; default all five; window.RUN_WEATHER the weather.
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ids = window.RUN_IDS ?? vv.runs().gates.map((g) => g.id);
  const out = [];
  for (const id of ids) {
    const g = vv.runs().gates.find((x) => x.id === id);
    await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, (g.h * 180) / Math.PI], weather: window.RUN_WEATHER ?? 'clear', time: 13 });
    // Brakes on while the gate counts down: on a slope (the Przegibek gate) a bike left alone
    // rolls out of the ring and the run never starts
    vv.autopilot({ hold: true });
    // On a slow CPU the first frames after the jump are long and the bike rolls metres before the
    // hold catches it: once held, put it back in the ring
    await sleep(1500);
    if (Math.hypot(vv.state().pos[0] - g.x, vv.state().pos[2] - g.z) > g.r * 0.5) {
      await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, (g.h * 180) / Math.PI], weather: window.RUN_WEATHER ?? 'clear', time: 13 });
    }
    const t0 = performance.now();
    while (vv.runs().phase !== 'running' && performance.now() - t0 < 20000) await sleep(200);
    if (vv.runs().phase !== 'running') { vv.autopilot(null); out.push({ id, error: 'did not start', runs: vv.runs() }); continue; }
    vv.autopilot({ run: id, ...(window.PILOT_OPTS ?? {}) });
    const limit = g.medals[2] * 2.2;
    let last = null;
    let minProgress = 0;
    const samples = [];
    while (true) {
      const r = vv.runs();
      if (r.phase !== 'running') { last = r; break; }
      const st = vv.state();
      if (samples.length < 400 && performance.now() % 1 >= 0) samples.push([Math.round(r.time), Math.round(r.progress), r.nextCp, Math.round(r.offRoute), st.speedKmh ?? null]);
      minProgress = r.progress;
      if (r.time > limit) { last = r; break; }
      await sleep(500);
    }
    const p = vv.pilot();
    vv.autopilot(null);
    out.push({ id, mover: g.mover, length: g.length, medals: g.medals, best: last.best[id], medal: last.medals[id], phase: last.phase, panel: last.panel, pilot: p, lastProgress: minProgress, track: samples.filter((_, i) => i % 6 === 0) });
    await sleep(1500);
  }
  return out;
})()
