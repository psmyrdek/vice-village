// On the turbo trainer up to Przegibek at 480 W: the guide takes the rider past slower cyclists.
import { openShot } from '../../../scripts/shot.mjs';
const s = await openShot({ viewport: '1440x810' });
const r = await s.page.evaluate(async () => {
  const v = window.__vv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await v.apply({ vehicle: 'roadbike', pos: [-1115, -7419, 60], snap: true, time: 13, weather: 'clear' });
  v.trainer({ watts: 480, cadence: 92 });
  const out = { passed: 0, nearest: 1e9, slowest: 1e9, way: 0 }, was = [];
  let last = v.ride();
  for (let t = 0; t < 900; t++) {
    await wait(200);
    const p = v.ride(), f = [-Math.sin(p.heading), -Math.cos(p.heading)];
    out.way += Math.hypot(p.x - last.x, p.z - last.z); last = p;
    if (t > 40) out.slowest = Math.min(out.slowest, p.speed * 3.6);
    v.traffic().filter((c) => c.model === 'cyclist').forEach((c, i) => {
      const dx = c.pos[0] - p.x, dz = c.pos[2] - p.z, a = dx * f[0] + dz * f[1], d = Math.hypot(dx, dz), h = c.headingDeg * Math.PI / 180;
      if (d < out.nearest) out.nearest = d;
      const same = Math.cos(h - p.heading) > 0.7;
      if (same && d < 12 && was[i] > 0 && a < 0) out.passed++;
      was[i] = same && d < 12 ? a : undefined;
    });
  }
  return out;
});
console.log(JSON.stringify(r));
process.exit(r.slowest < 2 || r.nearest < 0.6 ? 1 : 0);
