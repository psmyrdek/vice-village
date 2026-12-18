// Writes the page script that drives over and under the S1's crossings (drive.js with its routes):
//   node artifacts/s1-viaducts/scripts/make-drives.mjs [--drives | --places] > <dir>/drive-eval.js
//   npm run shot -- <dir>/drive.png --state --eval @<dir>/drive-eval.js   (--features traffic=0 for --drives)
//   node artifacts/s1-viaducts/scripts/analyze.mjs <dir>/drive.json
import { readFileSync } from 'node:fs';
const roads = JSON.parse(readFileSync('src/world/basinRoadIndex.json', 'utf8'));
const bridges = JSON.parse(readFileSync('src/world/lakeBasinMeta.json', 'utf8')).bridges;
const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1;
const len = (p) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
/** The bridge's line with up to `reach` m of the road it continues as at each end (not another deck). */
function over(id, reach = 110) {
  let pts = bridges.find((b) => b.id === `bridge-${id}`).points.map((p) => [...p]);
  for (const end of [0, 1]) {
    let got = 0;
    for (let n = 0; n < 6 && got < reach; n++) {
      const tip = end ? pts[pts.length - 1] : pts[0];
      const prev = end ? pts[pts.length - 2] : pts[1];
      // The way that goes straight on
      let best = null;
      for (const r of roads) {
        for (const p of [r[2], [...r[2]].reverse()]) {
          if (!same(p[0], tip) || same(p[1], prev)) continue;
          const d = ((tip[0] - prev[0]) * (p[1][0] - tip[0]) + (tip[1] - prev[1]) * (p[1][1] - tip[1])) / (Math.hypot(tip[0] - prev[0], tip[1] - prev[1]) * Math.hypot(p[1][0] - tip[0], p[1][1] - tip[1]));
          if (!best || d > best.d) best = { d, p };
        }
      }
      if (!best || best.d < 0.5) break;
      const add = best.p.slice(1);
      got += len(best.p);
      pts = end ? [...pts, ...add] : [...add.reverse(), ...pts];
    }
  }
  // ... cut to `reach` m before and after the deck
  const deck = bridges.find((b) => b.id === `bridge-${id}`).points;
  const i0 = pts.findIndex((p) => same(p, deck[0]));
  const i1 = pts.findIndex((p) => same(p, deck[deck.length - 1]));
  let a = i0, b = i1;
  for (let s = 0; a > 0 && s < reach; a--) s += Math.hypot(pts[a][0] - pts[a - 1][0], pts[a][1] - pts[a - 1][1]);
  for (let s = 0; b < pts.length - 1 && s < reach; b++) s += Math.hypot(pts[b][0] - pts[b + 1][0], pts[b][1] - pts[b + 1][1]);
  return pts.slice(a, b + 1);
}
/** The named street through (x, z), `reach` m either side. */
function under(name, x, z, reach = 90) {
  let best = null;
  for (const r of roads) {
    if (r[0] !== name) continue;
    r[2].forEach((p, i) => {
      const d = Math.hypot(p[0] - x, p[1] - z);
      if (!best || d < best.d) best = { d, r, i };
    });
  }
  const p = best.r[2];
  let a = best.i, b = best.i;
  for (let s = 0; a > 0 && s < reach; a--) s += Math.hypot(p[a][0] - p[a - 1][0], p[a][1] - p[a - 1][1]);
  for (let s = 0; b < p.length - 1 && s < reach; b++) s += Math.hypot(p[b][0] - p[b + 1][0], p[b][1] - p[b + 1][1]);
  return p.slice(a, b + 1);
}
const out = [
  { name: 'rybarzowice: loop ramp over the S1', level: 'over', points: over(290897561) },
  { name: 'rybarzowice: S1 under the loop ramps', level: 'under', points: under('Droga ekspresowa S1', -4920, -2243, 140) },
  { name: 'zywiecka: S1 over', level: 'over', points: over(311837417) },
  { name: 'zywiecka: street under', level: 'under', points: under('ul. Żywiecka', -5320, -2416) },
  { name: 'wyzwolenia: S1 over', level: 'over', points: over(136199376) },
  { name: 'wyzwolenia: street under', level: 'under', points: under('ul. Wyzwolenia', -6637, -4884) },
  { name: 'zdrojowa and grabecznik: S1 over', level: 'over', points: over(236029938) },
  { name: 'zdrojowa: street under', level: 'under', points: under('ul. Zdrojowa', -6773, -5626) },
  { name: 'wilkowska: street over the S1', level: 'over', points: over(270738757, 70) },
];
const places = [
  { name: 'rybarzowice', x: -4915, z: -2255 },
  { name: 'zywiecka', x: -5320, z: -2416 },
  { name: 'wyzwolenia', x: -6637, z: -4888 },
  { name: 'zdrojowa', x: -6773, z: -5626 },
  { name: 'mikuszowice', x: -7700, z: -7440 },
];
const body = readFileSync(new URL('./drive.js', import.meta.url), 'utf8');
// --drives: only the drives (run them with --features traffic=0: the autopilot does not give way);
// --places: only the samples of NPC cars and villagers
const only = process.argv[2];
console.log(`(async () => {\nconst DRIVES = ${JSON.stringify(only === '--places' ? [] : out)};\nconst PLACES = ${JSON.stringify(only === '--drives' ? [] : places)};\n${body}\n})()`);
