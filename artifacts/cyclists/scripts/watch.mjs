// Cyclists in the traffic, watched for a while in five places: how many, how fast, how near the
// cars get, wheels on the ground. node artifacts/cyclists/scripts/watch.mjs <out-dir> [seconds]
import { openShot } from '../../../scripts/shot.mjs';
const dir = process.argv[2], secs = +(process.argv[3] ?? 60);
const PLACES = [['przegibek', [-1669, -7836]], ['przegibek-low', [-1115, -7419]], ['dam', [460, -5360]], ['core', [-60, -20]], ['zywiec', [2100, 4200]]];
let bad = 0;
const s = await openShot({ viewport: '1440x810', mobile: process.argv.includes('--mobile') });
for (const [name, pos] of PLACES) {
  const r = await s.page.evaluate(async (pos, secs) => {
    const v = window.__vv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await v.apply({ cam: null, vehicle: 'foot', pos, snap: true, time: 13, weather: 'clear', ui: false });
    const out = { most: 0, speeds: [1e9, 0], nearest: 1e9, gap: 0, passed: 0, n: 0, stood: 0, hits: [] };
    const side = new Map();
    for (let t = 0; t < secs * 5; t++) {
      await wait(200);
      const all = v.traffic(), bikes = all.filter((c) => c.model === 'cyclist'), cars = all.filter((c) => c.model !== 'cyclist');
      out.most = Math.max(out.most, bikes.length);
      bikes.forEach((b) => {
        out.n++;
        if (b.speedKmh < 1) out.stood++;
        else { out.speeds[0] = Math.min(out.speeds[0], b.speedKmh); out.speeds[1] = Math.max(out.speeds[1], b.speedKmh); }
        out.gap = Math.max(out.gap, Math.abs(b.wheelGap));
        const h = b.headingDeg * Math.PI / 180, fx = -Math.sin(h), fz = -Math.cos(h);
        for (const c of cars) {
          const dx = c.pos[0] - b.pos[0], dz = c.pos[2] - b.pos[2], a = dx * fx + dz * fz, q = dx * -fz + dz * fx;
          const same = Math.cos(c.headingDeg * Math.PI / 180 - h) > 0.8;
          if (Math.abs(a) < 2.6 && same && Math.abs(c.pos[1] - b.pos[1]) < 2) { const air = Math.abs(q) - 0.85 - 0.3; if (air < out.nearest) out.nearest = air; if (air < 0) out.hits.push([Math.round(b.pos[0]), Math.round(b.pos[2]), +a.toFixed(1), +q.toFixed(1), Math.round(c.speedKmh)]); }
          const key = [bikes.indexOf(b), cars.indexOf(c)].join(), was = side.get(key);
          if (same && Math.abs(q) < 5 && Math.abs(a) < 12) { if (was < 0 && a > 0) out.passed++; side.set(key, a); } else side.delete(key);
        }
      });
    }
    // The nearest rider, from close by
    const at = v.traffic().filter((c) => c.model === 'cyclist').sort((a, b) => Math.hypot(a.pos[0] - pos[0], a.pos[2] - pos[1]) - Math.hypot(b.pos[0] - pos[0], b.pos[2] - pos[1]))[0];
    out.stats = v.trafficStats().cyclists; out.hits = out.hits.slice(0, 5);
    if (at) {
      await v.apply({ pos: [at.pos[0], at.pos[2]], snap: true });
      let b = null;
      for (let k = 0; k < 60 && !b; k++) { await wait(250); b = v.traffic().filter((c) => c.model === 'cyclist' && c.drawn)[0]; }
      if (b) {
        const h = b.headingDeg * Math.PI / 180, f = [-Math.sin(h), -Math.cos(h)], go = b.speedKmh / 3.6 * 0.25;
        const c = (a, q, y) => [b.pos[0] + f[0] * (a + go) - f[1] * q, b.pos[1] + y, b.pos[2] + f[1] * (a + go) + f[0] * q];
        v.apply({ cam: c(3.2, -2.6, 1.5), look: c(0, 0, 0.9) });
        await wait(250); v.pause(true);
      }
      out.shot = !!b;
    }
    return out;
  }, pos, secs);
  console.log(name, JSON.stringify(r));
  if (r.most === 0 || r.hits.length || r.gap > 0.05) bad++;
  await Promise.race([s.page.screenshot({ path: `${dir}/${name}.png` }), new Promise((r) => setTimeout(r, 20000))]);
  await s.page.evaluate(() => window.__vv.pause(false));
}
process.exit(bad ? 1 : 0);
