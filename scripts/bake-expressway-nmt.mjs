// Bakes the real ground along the S1 expressway (GUGiK NMT, 1 m) into a 5 m residual over the 25 m
// relief lattice: its embankments, cuttings and the streets passing under it. At 25 m they are
// smeared into low mounds, and a viaduct over a street would have no room under it.
//
//   node scripts/fetch-lidar.mjs --corridors   # the 1 m tiles (data-raw/lidar, gitignored)
//   node scripts/bake-expressway-nmt.mjs       # writes public/terrain/expresswayNmt.json
//   node scripts/bake-road-grading.mjs         # the beds stand on it
//
// It also measures every flyover's driving surface on the 1 m surface model (NMPT): `decks`, a
// height about every 4 m along each bridge's line (lakeBasinMeta.json, `fly`).
//
// Each value is the mean of the 1 m NMT over its 5 m cell less the relief there (elevation.ts adds
// it back), full within FULL m of an expressway way and gone at FADE m, in blocks of BLOCK x BLOCK
// cells (shared edges); a block nothing reaches is left out.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { RAW_DIR, ROOT, TILE, gameToPL, packLattice } from './lidar-common.mjs';

const CELL = 5;
const BLOCK = 32;
const FULL = 60;
const FADE = 110;
const QUANT = 0.1;

const bundled = await build({
  stdin: { contents: "import './scripts/terrain-data-node.mjs'; export { sampleReliefHeight, LAKE_ELEVATION_M } from './src/world/elevation.ts'", resolveDir: ROOT, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
globalThis.__VV_ROOT = ROOT;
const { sampleReliefHeight, LAKE_ELEVATION_M } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

const segs = JSON.parse(readFileSync(join(ROOT, 'src/world/basinRoadIndex.json'), 'utf8'))
  .filter((r) => (r[3] ?? 0) & 8)
  .flatMap((r) => r[2].slice(1).map((b, i) => [...r[2][i], ...b]));
const distance = (x, z) => {
  let best = Infinity;
  for (const [ax, az, bx, bz] of segs) {
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
};

const tiles = new Map();
function tile(kind, E, N) {
  const key = `${kind}_${E}_${N}`;
  if (!tiles.has(key)) {
    const f = join(RAW_DIR, key);
    let t = null;
    if (existsSync(`${f}.f32`)) {
      const b = readFileSync(`${f}.f32`);
      t = { h: JSON.parse(readFileSync(`${f}.json`, 'utf8')), d: new Float32Array(b.buffer, b.byteOffset, b.length / 4) };
    }
    tiles.set(key, t);
  }
  return tiles.get(key);
}
function height(kind, E, N) {
  const t = tile(kind, Math.floor(E / TILE) * TILE, Math.floor(N / TILE) * TILE);
  if (!t) return NaN;
  const c = Math.floor((E - t.h.xll) / t.h.cell);
  const r = Math.floor((t.h.yll + t.h.nrows * t.h.cell - N) / t.h.cell);
  if (c < 0 || r < 0 || c >= t.h.ncols || r >= t.h.nrows) return NaN;
  const v = t.d[r * t.h.ncols + c];
  return v === t.h.nodata || !(v > -100) ? NaN : v;
}
function cellMean(x, z) {
  const p = gameToPL(x, z);
  let sum = 0, n = 0;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    const v = height('dtm', p.E + i + 0.5, p.N + j + 0.5);
    if (Number.isFinite(v)) { sum += v; n++; }
  }
  return n >= 13 ? sum / n : NaN;
}

const size = BLOCK * CELL;
const keys = new Set();
for (const [ax, az, bx, bz] of segs) {
  for (let cx = Math.floor((Math.min(ax, bx) - FADE) / size); cx <= Math.floor((Math.max(ax, bx) + FADE) / size); cx++) {
    for (let cz = Math.floor((Math.min(az, bz) - FADE) / size); cz <= Math.floor((Math.max(az, bz) + FADE) / size); cz++) keys.add(`${cx},${cz}`);
  }
}
const at = [], values = [];
let missing = 0, worst = 0;
for (const [cx, cz] of [...keys].map((k) => k.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
  const block = [];
  for (let r = 0; r <= BLOCK; r++) for (let c = 0; c <= BLOCK; c++) {
    const x = cx * size + c * CELL, z = cz * size + r * CELL;
    const d = distance(x, z);
    let v = 0;
    if (d < FADE) {
      const m = cellMean(x, z);
      if (Number.isFinite(m)) {
        const t = d <= FULL ? 1 : 1 - (d - FULL) / (FADE - FULL);
        v = (m - LAKE_ELEVATION_M - sampleReliefHeight(x, z)) * t * t * (3 - 2 * t);
      } else missing++;
    }
    worst = Math.max(worst, Math.abs(v));
    block.push(v);
  }
  if (block.every((v) => Math.abs(v) < QUANT / 2)) continue;
  at.push([cx, cz]);
  values.push(...block);
}
// --- the flyovers' decks ---------------------------------------------------------------------
const decks = {};
for (const b of JSON.parse(readFileSync(join(ROOT, 'src/world/lakeBasinMeta.json'), 'utf8')).bridges.filter((b) => b.fly)) {
  const cum = [0];
  for (let i = 1; i < b.points.length; i++) cum.push(cum[i - 1] + Math.hypot(b.points[i][0] - b.points[i - 1][0], b.points[i][1] - b.points[i - 1][1]));
  const len = cum[cum.length - 1];
  const n = Math.max(4, Math.ceil(len / 4));
  const ys = [];
  for (let k = 0; k <= n; k++) {
    const s = (len * k) / n;
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const l = cum[i + 1] - cum[i] || 1;
    const ux = (b.points[i + 1][0] - b.points[i][0]) / l, uz = (b.points[i + 1][1] - b.points[i][1]) / l;
    const v = [];
    for (let u = -2; u <= 2; u++) for (let o = -2; o <= 2; o++) {
      const across = o * b.width * 0.16;
      const p = gameToPL(b.points[i][0] + ux * (s - cum[i] + u) - uz * across, b.points[i][1] + uz * (s - cum[i] + u) + ux * across);
      const y = height('dsm', p.E, p.N);
      if (Number.isFinite(y)) v.push(y);
    }
    v.sort((a, c) => a - c);
    // Below the middle: a car or lorry on the deck when it was scanned is above it
    ys.push(v.length >= 13 ? v[Math.floor(v.length * 0.35)] - LAKE_ELEVATION_M : NaN);
  }
  if (ys.some((y) => !Number.isFinite(y))) {
    console.log(`  ${b.id}: no surface model, its deck is interpolated`);
    continue;
  }
  decks[b.id] = ys.map((y, k) => {
    const near = ys.slice(Math.max(0, k - 1), k + 2);
    return Math.round((near.reduce((a, c) => a + c, 0) / near.length) * 100) / 100;
  });
}

const cols = BLOCK + 1, rows = cols * at.length;
const out = {
  source: 'GUGiK NMT 1 m (EVRF2007), 5 m cell means along the S1 less the 25 m relief lattice',
  minX: 0, minZ: 0, cell: CELL, cols, rows, quant: QUANT, block: BLOCK, at, decks,
  data: packLattice(Float32Array.from(values), cols, rows, QUANT),
};
writeFileSync(join(ROOT, 'public/terrain/expresswayNmt.json'), JSON.stringify(out));
console.log(`expresswayNmt.json: ${at.length} blocks, ${Object.keys(decks).length} decks, ${missing} cells without a tile (left at the relief), largest residual ${worst.toFixed(1)} m, ${(out.data.length / 1024).toFixed(0)} KB`);
