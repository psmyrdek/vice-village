// Drives every vehicle over asphalt, across verges and kerbs and over grass, in and outside the
// core, and compares each tyre with the highest drawn ground under it every third tick.
//   node artifacts/wheels-on-ground/scripts/contacts.mjs <out.json> [vehicle ...]
import { writeFileSync } from 'node:fs';
import { openShot } from '../../../scripts/shot.mjs';

const [out, ...only] = process.argv.slice(2);
const s = await openShot({ viewport: '640x360', uncapped: true });
const { page } = s;
page.on('console', (m) => { if (m.text().startsWith('[contacts]')) console.error(m.text()); });
const result = await page.evaluate(async (vehicles) => {
  const v = window.__vv;
  const weave = (pts, amp, len) => pts.map(([x, z, h], i) => {
    const a = (h * Math.PI) / 180;
    const o = amp * Math.sin((i * 2 * Math.PI * 2) / len);
    return [x + Math.cos(a) * o, z - Math.sin(a) * o];
  });
  const line = (x, z, h, n) => Array.from({ length: n }, (_, i) => [x - Math.sin((h * Math.PI) / 180) * i * 2, z - Math.cos((h * Math.PI) / 180) * i * 2]);
  const climb = v.przegibek(8500, 8900);
  const routes = {
    'road, climb': { pts: climb, kmh: 60, offset: 1.6 },
    'on and off the verge': { pts: weave(v.przegibek(8500, 8700), 4.5, 40), kmh: 35 },
    'kerb, core': { pts: line(167, 2, -40, 14), kmh: 25 },
    'meadow, core': { pts: line(-418, 700, 60, 60), kmh: 35 },
  };
  const rows = [];
  for (const vehicle of vehicles) for (const [name, r] of Object.entries(routes)) {
    if (vehicle === 'foot' && name === 'road, climb') r.kmh = 12;
    const [a, b] = r.pts;
    const h = (Math.atan2(-(b[0] - a[0]), -(b[1] - a[1])) * 180) / Math.PI;
    console.log('[contacts]', vehicle, name, 'prepare');
    v.pause(false);
    if (vehicle !== 'foot') v.prepareVehicle(vehicle);
    await v.prepareDrive({ vehicle, pos: [a[0], a[1], h], time: 13, weather: 'clear', ui: false, features: 'traffic=0,villagers=0,skyTraffic=0,audio=0' });
    v.pause(true);
    v.autopilot({ points: r.pts, cruise: true, maxKmh: r.kmh, offset: r.offset ?? 0 });
    console.log('[contacts] drive');
    const gaps = [];
    const t0 = performance.now();
    let still = 0;
    for (let n = 0; n < 700 && still < 60 && performance.now() - t0 < 40000; n++) {
      v.advance(3, 60, false);
      for (let i = 0; i < 10 && v.state().streaming; i++) await new Promise((q) => setTimeout(q, 4));
      const st = v.ride();
      still = st.speed < 0.3 ? still + 1 : 0;
      for (const c of v.contacts()) if (c.gap !== null && !st.airborne && !st.water) gaps.push([c.gap, c.on, Math.round(c.x * 10) / 10, Math.round(c.z * 10) / 10, Math.round(st.speed * 3.6)]);
      const p = v.pilot();
      if (p.done || p.stuck) break;
    }
    console.log('[contacts] done', gaps.length, Math.round(performance.now() - t0), JSON.stringify(v.pilot()));
    v.autopilot(null);
    gaps.sort((x, y) => x[0] - y[0]);
    const at = (q) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))][0] * 1000) / 10;
    if (gaps.length === 0) { rows.push({ vehicle, name, n: 0, worst: [] }); continue; }
    rows.push({ vehicle, name, n: gaps.length, deepestCm: at(0), p1: at(0.01), median: at(0.5), p99: at(0.99), highestCm: at(1), sunk1cm: gaps.filter((g) => g[0] < -0.01).length, sunk3cm: gaps.filter((g) => g[0] < -0.03).length, worst: gaps.slice(0, 3) });
  }
  return rows;
}, only.length ? only : ['car', 'roadbike', 'mtb', 'foot']);
writeFileSync(out, JSON.stringify(result, null, 1));
for (const r of result) console.log(`${r.vehicle} | ${r.name} | n ${r.n} | deepest ${r.deepestCm} cm | p1 ${r.p1} | median ${r.median} | p99 ${r.p99} | highest ${r.highestCm} | >1 cm in: ${r.sunk1cm}, >3 cm: ${r.sunk3cm} | ${JSON.stringify(r.worst[0])}`);
if (s.problems.length) console.error([...new Set(s.problems)]);
await Promise.race([s.close(), new Promise((r) => setTimeout(r, 5000))]);
process.exit(0);
