// Drives the corridor roads with the debug autopilot (real controls and physics), up and down.
// Usage: npm run shot -- --state --eval @artifacts/zar-kocierz/scripts/drive-roads.js
// window.DRIVES (set by a scene "eval") picks them: [{ road, vehicle, reverse, from, to }].
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const drives = window.DRIVES ?? ['zar', 'kocierz'].flatMap((road) =>
    ['car', 'roadbike'].flatMap((vehicle) => [false, true].map((reverse) => ({ road, vehicle, reverse }))));
  const out = [];
  for (const d of drives) {
    const pts = vv.corridor(d.road, d.from ?? 0, d.to ?? Infinity);
    const line = d.reverse ? pts.slice().reverse() : pts;
    const [a, b] = [line[2], line[6]];
    vv.autopilot(null);
    vv.brakeHold(true);
    await vv.apply({ vehicle: d.vehicle, pos: [a[0], a[1], (Math.atan2(-(b[0] - a[0]), -(b[1] - a[1])) * 180) / Math.PI], weather: 'clear', time: 13 });
    const opts = { road: d.road, reverse: d.reverse, from: d.from, to: d.to, ...(window.PILOT_OPTS ?? {}) };
    vv.autopilot(opts);
    const t0 = performance.now();
    let last = null;
    let jumpMax = 0;
    let jumpAt = null;
    let off = 0;
    let n = 0;
    let calls = 0;
    let tris = 0;
    let callsMax = 0;
    let trisMax = 0;
    let traffic = 0;
    let riders = 0;
    let vmax = 0;
    let prevV = null;
    const stops = [];
    let p = vv.pilot();
    while (!p.done && performance.now() - t0 < 1500000) {
      await sleep(250);
      p = vv.pilot();
      const s = vv.state();
      const [x, y, z] = s.pos;
      const q = [x, y, z];
      if (last) {
        const run = Math.hypot(q[0] - last[0], q[2] - last[2]);
        // A step: the climb per metre changes by more than the road allows between two samples
        if (run > 1.5) {
          const g = (y - last[1]) / run;
          if (prevV !== null && Math.abs(g - prevV) > jumpMax) {
            jumpMax = Math.abs(g - prevV);
            jumpAt = q.map((v) => Math.round(v));
          }
          prevV = g;
        }
      }
      last = q;
      vmax = Math.max(vmax, s.speedKmh);
      if (!s.onRoad) off++;
      if (s.speedKmh < 2 && performance.now() - t0 > 8000) {
        // What stands there: the nearest NPC vehicles and people, distance and their speed
        const near = vv.traffic().map((c) => [c.model, +Math.hypot(c.pos[0] - x, c.pos[2] - z).toFixed(1), c.speedKmh, c.waiting]).filter((c) => c[1] < 15).sort((m, k) => m[1] - k[1]).slice(0, 3);
        const people = vv.villagers(x, z, 6).near.map((v) => [v.kind, v.mode, v.d]).slice(0, 3);
        stops.push({ t: Math.round((performance.now() - t0) / 100) / 10, at: [+x.toFixed(1), +z.toFixed(1)], near, people });
      }
      calls += s.render.calls;
      tris += s.render.triangles;
      callsMax = Math.max(callsMax, s.render.calls);
      trisMax = Math.max(trisMax, s.render.triangles);
      const t = vv.trafficStats();
      traffic = Math.max(traffic, t.count);
      riders = Math.max(riders, vv.traffic().filter((c) => c.model === 'cyclist').length);
      n++;
    }
    const s = vv.state();
    out.push({
      ...d, done: p.done, s: Math.round(p.s), length: Math.round(p.length), unsticks: p.unsticks ?? null,
      sec: Math.round((performance.now() - t0) / 1000), vmax: Math.round(vmax), endY: +s.pos[1].toFixed(1), location: s.location,
      offRoadSamples: off, samples: n, gradeJump: +jumpMax.toFixed(3), jumpAt, stopped: stops.length, stopAt: stops.filter((_, i) => i % 4 === 0).slice(0, 12),
      calls: Math.round(calls / n), callsMax, tris: Math.round(tris / n), trisMax, trafficMax: traffic, ridersMax: riders,
      nan: vv.nanCheck(), drift: vv.frozen().drift.length,
    });
    vv.autopilot(null);
  }
  return out;
})()
