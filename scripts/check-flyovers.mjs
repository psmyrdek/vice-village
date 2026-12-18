#!/usr/bin/env node
// Every place where a road passes over or under the S1 or a flyover (FLYOVER_DECKS in mapData.ts):
// the height of the deck, of the road under it and the room between that road and the underside of
// the girder. Fails when two roads cross at one level without a shared junction, when a deck is too
// low over a road, when a deck does not meet its road where it lands, or is steeper than a road.
//   npm run test:flyovers [-- --list]
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundled = await build({
  stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
globalThis.__VV_ROOT = root;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const list = process.argv.includes('--list');
/** Room for the tallest vehicle on the roads (the bus, 3.2 m) and a margin; ul. Grabecznik really has 4.7 m under the deck. */
const MIN_ROOM = 3.6;
const MAX_GRADE = 0.09;
const roads = JSON.parse(readFileSync(join(root, 'src/world/basinRoadIndex.json'), 'utf8')).map(([name, w, pts, flags = 0]) => ({
  name: name || '(unnamed)', w, pts, bridge: !!(flags & 2), exp: !!(flags & 8),
  box: [Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[1]))],
}));
const bad = [];
const r2 = (v) => Math.round(v * 100) / 100;
const cross = (a, b, c, d) => {
  const q = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
  if (Math.abs(q) < 1e-9) return null;
  const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / q;
  const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / q;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] : null;
};
const near = (p, pts) => Math.min(...pts.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
const dir = (s, t) => {
  const d = Math.hypot(t[0] - s[0], t[1] - s[1]) || 1;
  return [(t[0] - s[0]) / d, (t[1] - s[1]) / d];
};
const onLine = (p, pts) => pts.some((q, i) => i > 0 && M.pointToSegmentDistance(p[0], p[1], pts[i - 1][0], pts[i - 1][1], q[0], q[1]) < 0.6);
for (const r of roads) r.fly = r.bridge && M.FLYOVERS.some((f) => r.pts.every((p) => onLine(p, f.pts)));

let n = 0;
let least = Infinity;
for (let i = 0; i < roads.length; i++) {
  const A = roads[i];
  if (!A.exp && !A.fly) continue;
  for (let j = 0; j < roads.length; j++) {
    const B = roads[j];
    if (j === i || ((B.exp || B.fly) && j < i)) continue;
    if (A.box[1] < B.box[0] || B.box[1] < A.box[0] || A.box[3] < B.box[2] || B.box[3] < A.box[2]) continue;
    for (let k = 1; k < A.pts.length; k++) {
      for (let l = 1; l < B.pts.length; l++) {
        const p = cross(A.pts[k - 1], A.pts[k], B.pts[l - 1], B.pts[l]);
        if (!p) continue;
        if (near(p, A.pts) < 1.5 && near(p, B.pts) < 1.5) continue; // a junction
        n++;
        const da = dir(A.pts[k - 1], A.pts[k]);
        const db = dir(B.pts[l - 1], B.pts[l]);
        const angle = Math.round((Math.acos(Math.min(1, Math.abs(da[0] * db[0] + da[1] * db[1]))) * 180) / Math.PI);
        const label = `${A.name}${A.fly ? ' [deck]' : ''} x ${B.name}${B.fly ? ' [deck]' : ''} at (${Math.round(p[0])}, ${Math.round(p[1])}), ${angle} deg`;
        if (A.fly === B.fly) {
          bad.push(`${label}: ${A.fly ? 'both on decks' : 'at one level'}, no junction`);
          continue;
        }
        const [d, e, low] = A.fly ? [da, db, B] : [db, da, A];
        const deck = M.getBridgeDeckAlong(p[0], p[1], d[0], d[1]);
        if (deck === null) {
          bad.push(`${label}: no deck there`);
          continue;
        }
        // The highest point of the lower carriageway under the deck
        let under = -Infinity;
        for (const u of [-6, -3, 0, 3, 6]) {
          for (const o of [-1, 0, 1]) {
            const x = p[0] + e[0] * u - (e[1] * o * M.widenForDrift(low.w)) / 2;
            const z = p[1] + e[1] * u + (e[0] * o * M.widenForDrift(low.w)) / 2;
            if (M.getBridgeDeckAlong(x, z, d[0], d[1]) !== null) under = Math.max(under, M.getTerrainHeight(x, z) + M.ROAD_SURFACE_LIFT.main);
          }
        }
        const room = deck - M.FLY_GIRDER - under;
        least = Math.min(least, room);
        if (list) console.log(`  ${label}: deck ${r2(deck)}, road ${r2(under)}, deck to road ${r2(deck - under)}, room ${r2(room)}`);
        if (room < MIN_ROOM) bad.push(`${label}: only ${r2(room)} m of room`);
      }
    }
  }
}

// Along every deck: its grade, and level with the road where it lands
let steep = 0;
for (const f of M.FLYOVERS) {
  const { secs, lands } = M.flyoverSections(f.id, 2);
  let worst = 0;
  for (let k = 5; k < secs.length; k++) worst = Math.max(worst, Math.abs(secs[k].y - secs[k - 5].y) / (secs[k].s - secs[k - 5].s));
  steep = Math.max(steep, worst);
  if (worst > MAX_GRADE) bad.push(`${f.id}: grade ${r2(worst * 100)} %`);
  for (const [on, p, q] of [[lands[0], secs[0], secs[1]], [lands[1], secs[secs.length - 1], secs[secs.length - 2]]]) {
    if (!on) continue;
    const [ux, uz] = dir([q.x, q.z], [p.x, p.z]);
    const step = M.getTerrainHeight(p.x + ux * 2, p.z + uz * 2) + M.ROAD_SURFACE_LIFT.main - p.y;
    if (Math.abs(step) > 0.25) bad.push(`${f.id}: ${r2(step)} m step where it lands at (${Math.round(p.x)}, ${Math.round(p.z)})`);
  }
}
console.log(`flyovers: ${M.FLYOVERS.length} decks, ${n} crossings, least room ${r2(least)} m, steepest deck ${r2(steep * 100)} %`);
for (const b of bad) console.log(`  FAIL ${b}`);
process.exit(bad.length ? 1 : 0);
