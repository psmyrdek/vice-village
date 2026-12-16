// Rides the road up to Przełęcz Przegibek at a held speed, at night: tyre contacts against the
// drawn ground every few ticks, frames for a film.
//   node artifacts/przegibek-night/scripts/ride.mjs <out-dir> [--from 5500] [--to 12170] [--kmh 60]
//        [--vehicle roadbike] [--frames <dir>] [--every 3] [--time 23] [--offset 1.6] [--mobile] [--limit <metres>] [--run <id>: a timed run's route instead, e.g. zywiec (basin)]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openShot } from '../../../scripts/shot.mjs';

const [out, ...rest] = process.argv.slice(2);
const o = { from: 5500, to: 12170, kmh: 60, vehicle: 'roadbike', every: 3, time: 23, offset: 1.6, name: 'ride' };
for (let i = 0; i < rest.length; i++) {
  const k = rest[i].slice(2);
  if (k === 'mobile') o.mobile = true;
  else o[k] = ['vehicle', 'frames', 'points', 'name', 'run'].includes(k) ? rest[++i] : Number(rest[++i]);
}
mkdirSync(out, { recursive: true });
if (o.frames) mkdirSync(o.frames, { recursive: true });
const s = await openShot({ mobile: o.mobile, viewport: o.mobile ? undefined : '1280x720', uncapped: true });
const { page } = s;
try {
  await page.evaluate(async (o) => {
    const v = window.__vv;
    const pts = o.run ? v.runRoute(o.run, 2).points.map((p) => [p[0], p[2], (p[3] * 180) / Math.PI]) : o.points ? o.points.split(';').map((p) => p.split(',').map(Number)) : v.przegibek(o.from, o.to);
    const h = o.points ? (Math.atan2(-(pts[1][0] - pts[0][0]), -(pts[1][1] - pts[0][1])) * 180) / Math.PI : pts[0][2];
    v.prepareVehicle(o.vehicle);
    await v.prepareDrive({ vehicle: o.vehicle, pos: [pts[0][0], pts[0][1], h], time: o.time, weather: 'clear', ui: false, features: 'traffic=0,villagers=0,skyTraffic=0,audio=0' });
    v.pause(true);
    v.autopilot({ points: pts, cruise: true, maxKmh: o.kmh, offset: o.offset });
  }, o);
  const rows = [];
  let n = 0;
  const t0 = Date.now();
  for (;;) {
    const r = await page.evaluate(async (o) => {
      const v = window.__vv;
      const image = v.advance(o.every, 30, !!o.frames);
      // Let streaming keep up the way it does at the real pace
      await new Promise((r) => setTimeout(r, 0));
      for (let i = 0; i < 200 && v.state().streaming; i++) { await new Promise((r) => setTimeout(r, 4)); if (i > 3) v.advance(0 + 1, 1e6); }
      return { image, p: v.pilot(), ride: v.ride(), c: v.contacts() };
    }, o);
    if (r.image) writeFileSync(join(o.frames, `${String(n).padStart(5, '0')}.jpg`), Buffer.from(r.image.split(',')[1], 'base64'));
    rows.push({ n, s: (o.run ? 0 : o.from) + r.p.s, kmh: Math.round(r.ride.speed * 3.6), road: r.ride.road, c: r.c });
    n++;
    if (n % 200 === 0) console.error(n, r.p.s, Math.round((Date.now() - t0) / 1000) + ' s');
    if (r.p.done || n > 9000 || r.p.s > (o.limit ?? Infinity)) break;
  }
  writeFileSync(join(out, `${o.name}.json`), JSON.stringify(rows));
  const g = rows.flatMap((r) => r.c.filter((c) => c.gap !== null && (r.road || o.vehicle === 'foot')).map((c) => ({ s: Math.round(r.s), on: c.on, gap: c.gap, x: Math.round(c.x), z: Math.round(c.z) })));
  g.sort((a, b) => a.gap - b.gap);
  const mean = g.reduce((a, b) => a + b.gap, 0) / g.length;
  const summary = { contacts: g.length, mean: +mean.toFixed(3), deepest: +g[0].gap.toFixed(3), p05: +g[Math.floor(g.length * 0.05)].gap.toFixed(3), highest: +g.at(-1).gap.toFixed(3), sunk3cm: g.filter((c) => c.gap < -0.03).length, sunk10cm: g.filter((c) => c.gap < -0.1).length, worst: g.slice(0, 12), surfaces: g.reduce((m, c) => ((m[c.on] = (m[c.on] ?? 0) + 1), m), {}) };
  writeFileSync(join(out, `${o.name}-summary.json`), JSON.stringify(summary, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  if (s.problems.length) console.error([...new Set(s.problems)]);
} finally {
  // The dev server's close can wait for ever on an open connection
  await Promise.race([s.close(), new Promise((r) => setTimeout(r, 5000))]);
}
process.exit(0);
