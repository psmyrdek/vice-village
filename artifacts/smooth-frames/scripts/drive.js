// Two fixed drives through streamed terrain; long frames are counted from the first metre of each.
(async () => {
  const vv = __vv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const r = vv.runRoute('zywiec', 5).points.map((p) => [p[0], p[2]]);
  const at = (p, q) => [p[0], p[1], (Math.atan2(-(q[0] - p[0]), -(q[1] - p[1])) * 180) / Math.PI];
  const drives = [
    { name: 'town', pos: at(r[0], r[2]), go: { points: r, maxKmh: 90 } },
    { name: 'forest', pos: at([3225.5, -5500], [3336.6, -5567.6]), go: { road: 'zar', from: 1200, maxKmh: 90 } },
  ];
  const out = {};
  for (const d of drives) {
    await vv.apply({ vehicle: 'car', pos: d.pos, weather: 'clear', time: 13 });
    vv.autopilot(d.go);
    await wait(500);
    vv.stream({ reset: true });
    vv.hitches({ reset: true });
    const s0 = vv.stream(), late0 = s0.forest.late, risen0 = s0.appear.risen;
    await wait(22000);
    const s = vv.state();
    out[d.name] = { hitches: vv.hitches(), stream: vv.stream(), pilot: vv.pilot(), draw: s.render, lateTrees: vv.stream().forest.late - late0, risen: vv.stream().appear.risen - risen0 };
    vv.autopilot(null);
  }
  return out;
})()
