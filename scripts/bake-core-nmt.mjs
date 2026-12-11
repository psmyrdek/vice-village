// Bakes the GUGiK LiDAR terrain (NMT, 1 m) over the Zarzecze core (TERRAIN_SIZE, [-1200, 1200])
// into a 5 m height lattice, the same ground the rest of the map stands on (the 25 m relief
// lattice and the dam's 5 m grid are the same NMT). It replaces the core's old 40 m EU-DEM
// (zarzeczeElevation.json), which was about 5 m RMS off the real ground.
//
//   node scripts/fetch-lidar.mjs            # the core's 1 m tiles (data-raw/lidar, gitignored)
//   node scripts/bake-core-nmt.mjs          # writes public/terrain/coreNmt.json
//
// Each value is the mean of the 1 m NMT over its 5 m cell (no aliasing of kerbs, walls and
// ditches), so the 5 m terrain lattice holds exactly the data. Heights are metres above Jezioro
// Żywieckie with the relief lattice's reference (reliefElevation.json `waterM`, the reservoir in
// the dam's scan), so the core meets the relief lattice without a step. Cells without a tile are
// filled from the relief lattice. Packed like the relief lattice (reliefLattice.ts).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_DIR, ROOT, TILE, gameToPL, packLattice } from './lidar-common.mjs';

const HALF = 1200;
const CELL = 5;
const QUANT = 0.1;
/** Open water of Jezioro Żywieckie off Zarzecze: the core scan's lake level (reported only). */
const WATER_BOX = [700, 1100, -700, -300];

const relief = JSON.parse(readFileSync(join(ROOT, 'public/terrain/reliefElevation.json'), 'utf8'));
const WATER_M = relief.waterM;

// --- relief lattice (fill for cells without a tile) ---------------------------------------
function unpack(p) {
  const bytes = Buffer.from(p.data, 'base64');
  const n = p.cols * p.rows;
  const q = new Int32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    let v = 0, shift = 0, b;
    do {
      b = bytes[k++];
      v += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    const d = v & 1 ? -(v + 1) / 2 : v / 2;
    const r = (i / p.cols) | 0;
    const c = i - r * p.cols;
    const w = c > 0 ? q[i - 1] : r > 0 ? q[i - p.cols] : 0;
    const nn = r > 0 ? q[i - p.cols] : w;
    const nw = c > 0 && r > 0 ? q[i - p.cols - 1] : nn;
    q[i] = (c > 0 && r > 0 ? w + nn - nw : c > 0 ? w : nn) + d;
  }
  return Float32Array.from(q, (v) => v * p.quant);
}
const RH = unpack(relief);
function reliefAt(x, z) {
  const gx = Math.max(0, Math.min(relief.cols - 1.001, (x - relief.minX) / relief.cell));
  const gz = Math.max(0, Math.min(relief.rows - 1.001, (z - relief.minZ) / relief.cell));
  const c = gx | 0, r = gz | 0, tx = gx - c, tz = gz - r;
  const i = r * relief.cols + c, j = i + relief.cols;
  return (RH[i] * (1 - tx) + RH[i + 1] * tx) * (1 - tz) + (RH[j] * (1 - tx) + RH[j + 1] * tx) * tz;
}

// --- 1 m NMT tiles ---------------------------------------------------------------------------
const tiles = new Map();
function tile(E, N) {
  const key = `${E}_${N}`;
  if (tiles.has(key)) return tiles.get(key);
  const f = join(RAW_DIR, `dtm_${key}`);
  let t = null;
  if (existsSync(`${f}.f32`)) {
    const h = JSON.parse(readFileSync(`${f}.json`, 'utf8'));
    const b = readFileSync(`${f}.f32`);
    t = { h, d: new Float32Array(b.buffer, b.byteOffset, b.length / 4) };
  }
  tiles.set(key, t);
  return t;
}
/** NMT at PL-1992 (E, N), nearest 1 m cell; NaN without a tile or data. */
function nmtPL(E, N) {
  const t = tile(Math.floor(E / TILE) * TILE, Math.floor(N / TILE) * TILE);
  if (!t) return NaN;
  const { h, d } = t;
  const c = Math.floor((E - h.xll) / h.cell);
  const r = Math.floor((h.yll + h.nrows * h.cell - N) / h.cell);
  if (c < 0 || r < 0 || c >= h.ncols || r >= h.nrows) return NaN;
  const v = d[r * h.ncols + c];
  return v === h.nodata || !(v > -100) ? NaN : v;
}

// Game axes are within a degree of the PL-1992 axes here: the 5 m box is taken in PL metres
// around the exact projection of each cell centre (gameToPL, no affine drift over 2.4 km).
function cellMean(x, z) {
  const p = gameToPL(x, z);
  let sum = 0, n = 0;
  for (let i = -2; i <= 2; i++) {
    for (let j = -2; j <= 2; j++) {
      const v = nmtPL(p.E + i + 0.5, p.N + j + 0.5);
      if (Number.isFinite(v)) {
        sum += v;
        n++;
      }
    }
  }
  return n >= 13 ? sum / n : NaN;
}

const water = [];
for (let x = WATER_BOX[0]; x <= WATER_BOX[1]; x += 10) {
  for (let z = WATER_BOX[2]; z <= WATER_BOX[3]; z += 10) {
    const v = cellMean(x, z);
    if (Number.isFinite(v)) water.push(v);
  }
}
water.sort((a, b) => a - b);
const coreWater = water.length ? water[water.length >> 1] : NaN;

const cols = (2 * HALF) / CELL + 1;
const rows = cols;
const rel = new Float32Array(cols * rows);
let missing = 0;
let sq = 0, nDiff = 0, maxDiff = 0;
for (let r = 0; r < rows; r++) {
  const z = -HALF + r * CELL;
  for (let c = 0; c < cols; c++) {
    const x = -HALF + c * CELL;
    const v = cellMean(x, z);
    const rv = reliefAt(x, z);
    if (Number.isFinite(v)) {
      rel[r * cols + c] = v - WATER_M;
      const d = v - WATER_M - rv;
      sq += d * d;
      nDiff++;
      maxDiff = Math.max(maxDiff, Math.abs(d));
    } else {
      rel[r * cols + c] = rv;
      missing++;
    }
  }
}

const out = {
  source: `GUGiK NMT 1 m (EVRF2007), 5 m cell means over the Zarzecze core; ${missing} cells from the relief lattice`,
  minX: -HALF,
  minZ: -HALF,
  cell: CELL,
  cols,
  rows,
  quant: QUANT,
  waterM: WATER_M,
  data: packLattice(rel, cols, rows, QUANT),
};
writeFileSync(join(ROOT, 'public/terrain/coreNmt.json'), JSON.stringify(out));
console.log(
  `coreNmt.json: ${cols}x${rows} cells, ${missing} filled from the relief lattice, ${(out.data.length / 1024).toFixed(0)} KB; ` +
    `core lake ${coreWater.toFixed(2)} m ASL (reference ${WATER_M}); vs 25 m relief RMS ${Math.sqrt(sq / Math.max(1, nDiff)).toFixed(2)} m, max ${maxDiff.toFixed(1)} m`
);
