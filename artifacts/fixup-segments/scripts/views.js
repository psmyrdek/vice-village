// Scene helpers for the fixup-segments captures, framed relative to each run's own gate and
// route so the same scenes.json frames the same thing before and after the routes moved.
// Load in a scene "eval":
//   fetch('/artifacts/fixup-segments/scripts/views.js').then((r) => r.text()).then((t) => (0, eval)(t))
// and also loads round-4's runTo().
window.gateView = async (id, time, weather, dist = 200) => {
  const vv = window.__vv;
  const g = vv.runs().gates.find((x) => x.id === id);
  // 200 m back along the line the route leaves the gate on, eye height over the ground there
  const bx = g.x + dist * Math.sin(g.h);
  const bz = g.z + dist * Math.cos(g.h);
  const gy = vv.ground(g.x, g.z);
  const by = Math.max(vv.ground(bx, bz), g.mover === 'boat' ? 0 : -50);
  await vv.apply({ vehicle: 'foot', pos: [bx, bz, (g.h * 180) / Math.PI], time, weather, cam: [bx, by + 3, bz], look: [g.x, gy + 6, g.z], fov: 55, settleFrames: 30 });
  return { id, gate: [g.x, g.z], from: [Math.round(bx), Math.round(bz)] };
};
/** Arc length on run `id` nearest (x, z). */
window.routeSAt = (id, x, z) => {
  const r = window.__vv.runRoute(id, 2);
  let best = 0;
  let bd = Infinity;
  r.points.forEach((p, i) => {
    const d = Math.hypot(p[0] - x, p[2] - z);
    if (d < bd) { bd = d; best = i * 2; }
  });
  return best;
};
