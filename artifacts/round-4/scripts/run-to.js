// Scene helper for captures: window.runTo(id, s) starts run `id` at its gate (stand still 5 s)
// and steps the mover along the route (debug pos jumps, 12 m apart, passing the checkpoints) to
// arc length s, facing along the route. Load in a scene "eval":
//   fetch('/artifacts/round-4/scripts/run-to.js').then((r) => r.text()).then((t) => (0, eval)(t))
window.runTo = async (id, s, settle = 30) => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const deg = (h) => (h * 180) / Math.PI;
  const g = vv.runs().gates.find((x) => x.id === id);
  if (vv.runs().phase !== 'running' || vv.runs().id !== id) {
    await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, deg(g.h)] });
    const t0 = performance.now();
    while (vv.runs().phase !== 'running' && performance.now() - t0 < 20000) await sleep(150);
  }
  const route = vv.runRoute(id, 4);
  const from = vv.runs().progress;
  let last = null;
  for (let i = 0; i < route.points.length; i++) {
    const ps = i * 4;
    if (ps <= from) continue;
    if (ps > s) break;
    last = route.points[i];
    if (i % 3) continue;
    await vv.apply({ pos: [last[0], last[2], deg(last[3])], settleFrames: 1 });
  }
  if (last) await vv.apply({ pos: [last[0], last[2], deg(last[3])], settleFrames: settle });
  return vv.runs();
};
'ok'
