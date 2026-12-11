// Drives the Żywiec and Przegibek Odcinki with the autopilot and reports the streaming
// scheduler's finished jobs by kind (worst slice and worst whole job), counted from the moment
// the run starts (after the scene's own jump), so only play-time streaming is in the numbers.
// Usage: node scripts/shot.mjs out/ --pos -418,700 --vehicle car --time 13 --weather clear --mobile --cpu 4 \
//          --hitches --eval @artifacts/streets-furniture/scripts/drive-slices.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  for (const id of window.RUN_IDS ?? ['zywiec', 'przegibek']) {
    const g = vv.runs().gates.find((x) => x.id === id);
    await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, (g.h * 180) / Math.PI], weather: 'clear', time: 13 });
    const t0 = performance.now();
    while (vv.runs().phase !== 'running' && performance.now() - t0 < 20000) await sleep(200);
    vv.stream({ reset: true });
    vv.autopilot({ run: id });
    while (vv.runs().phase === 'running' && vv.runs().time < g.medals[2] * 2.2) await sleep(500);
    vv.autopilot(null);
    const s = vv.stream();
    out[id] = { time: vv.runs().best[id], medal: vv.runs().medals[id], done: s.done, usedMs: s.usedMs, overruns: s.overruns, forced: s.forced };
    await sleep(1000);
  }
  return out;
})()
