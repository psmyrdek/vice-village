// RMS of the game's ground against the real terrain (GUGiK NMT, 25 m blocks in data-raw/relief/)
// along the cross-sections sampled by sections.js. Heights on both sides are relative to their own
// Jezioro Żywieckie surface (game Y = 0; NMT − waterM of the dam grid).
// Usage: node artifacts/real-relief/scripts/rms.mjs artifacts/real-relief/sections-before.json [sections-after.json]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, gameToPL } from '../../../scripts/lidar-common.mjs';

const DIR = join(ROOT, 'data-raw/relief');
const waterM = JSON.parse(readFileSync(join(ROOT, 'public/terrain/tresnaDamNmt.json'), 'utf8')).waterM;
const cells = new Map();
for (const f of readdirSync(DIR)) {
  if (!f.startsWith('nmt25_')) continue;
  const b = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  for (let r = 0; r < b.nrows; r++) {
    for (let c = 0; c < b.ncols; c++) {
      const v = b.heights[r * b.ncols + c];
      if (!(v > 100 && v < 2000)) continue;
      const E = b.xll + (c + 0.5) * b.cell;
      const N = b.yll + (b.nrows - r - 0.5) * b.cell;
      cells.set(`${Math.round((E - 12.5) / 25)},${Math.round((N - 12.5) / 25)}`, v);
    }
  }
}
function nmt(x, z) {
  const { E, N } = gameToPL(x, z);
  const gi = (E - 12.5) / 25, gj = (N - 12.5) / 25;
  const i = Math.floor(gi), j = Math.floor(gj);
  const v = [cells.get(`${i},${j}`), cells.get(`${i + 1},${j}`), cells.get(`${i},${j + 1}`), cells.get(`${i + 1},${j + 1}`)];
  if (v.some((a) => a === undefined)) return NaN;
  const tx = gi - i, tz = gj - j;
  return (v[0] * (1 - tx) + v[1] * tx) * (1 - tz) + (v[2] * (1 - tx) + v[3] * tx) * tz - waterM;
}

const files = process.argv.slice(2);
const sets = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
const rows = [];
for (const name of Object.keys(sets[0])) {
  const row = { section: name };
  sets.forEach((set, k) => {
    let n = 0, sum = 0, max = 0;
    for (const [x, z, y] of set[name]) {
      const ref = nmt(x, z);
      if (!Number.isFinite(ref)) continue;
      const d = y - ref;
      n++;
      sum += d * d;
      if (Math.abs(d) > Math.abs(max)) max = d;
    }
    row[`rms${k}`] = n ? Math.sqrt(sum / n).toFixed(1) : '-';
    row[`max${k}`] = n ? max.toFixed(1) : '-';
    row.n = n;
  });
  rows.push(row);
}
console.table(rows);
