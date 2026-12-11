// Bakes the GUGiK LiDAR terrain (NMT, 1 m) around Zapora w Tresnej into a 5 m height grid the
// game blends over the coarse basin DEM there (src/world/tresnaDam.ts). The 25 m / 155 m DEMs
// cannot hold an earth dam: its 1:2 faces, the 10 m crest, the spillway chute and the benches
// the approach roads are cut into were smeared into one grass hill, up to 26 m off. The NMT has
// the real ground, roads included (their cuttings and embankments are in it).
//
//   node scripts/fetch-lidar.mjs --basin   # the NMT tiles (data-raw/lidar, gitignored)
//   node scripts/bake-tresna-dam.mjs       # writes public/terrain/tresnaDamNmt.json
//
// Heights are stored relative to Jezioro Żywieckie's water surface in the same NMT (the game's
// Y = 0), measured here as the median over open water upstream of the dam, so the NMT's datum
// and the reservoir level on the day of the scan both drop out.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_DIR, ROOT, TILE, fitAffine, packLattice } from './lidar-common.mjs';

/** Grid rectangle (game metres, multiples of CELL so it lines up with the 5 m terrain lattice). */
const MIN_X = 1900;
const MAX_X = 2860;
const MIN_Z = -3620;
const MAX_Z = -2420;
const CELL = 5;
/** Open water of Jezioro Żywieckie upstream of the dam: the reference level. */
const WATER_BOX = [2240, 2400, -3060, -2940];

const aff = fitAffine(MIN_X - 20, MAX_X + 20, MIN_Z - 20, MAX_Z + 20);
if (aff.maxRes > 0.2) throw new Error(`affine game→PL-1992 residual ${aff.maxRes} m`);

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

/** NMT at game (x, z), bilinear on the 1 m grid; NaN where there is no tile or no data. */
function nmt(x, z) {
  const [E, N] = aff.map(x, z);
  const t = tile(Math.floor(E / TILE) * TILE, Math.floor(N / TILE) * TILE);
  if (!t) return NaN;
  const { h, d } = t;
  // ASCII grid: row 0 is the north edge, cell centres at xll + (c + 0.5) * cell
  const gx = (E - h.xll) / h.cell - 0.5;
  const gy = (h.yll + h.nrows * h.cell - N) / h.cell - 0.5;
  const c = Math.max(0, Math.min(h.ncols - 2, Math.floor(gx)));
  const r = Math.max(0, Math.min(h.nrows - 2, Math.floor(gy)));
  const tx = Math.max(0, Math.min(1, gx - c));
  const ty = Math.max(0, Math.min(1, gy - r));
  const v = [d[r * h.ncols + c], d[r * h.ncols + c + 1], d[(r + 1) * h.ncols + c], d[(r + 1) * h.ncols + c + 1]];
  if (v.some((q) => q === h.nodata || !(q > -100))) return NaN;
  return (v[0] * (1 - tx) + v[1] * tx) * (1 - ty) + (v[2] * (1 - tx) + v[3] * tx) * ty;
}

// Reference water level
const water = [];
for (let x = WATER_BOX[0]; x <= WATER_BOX[1]; x += 4) {
  for (let z = WATER_BOX[2]; z <= WATER_BOX[3]; z += 4) {
    const v = nmt(x, z);
    if (Number.isFinite(v)) water.push(v);
  }
}
if (water.length < 100) throw new Error(`no NMT tiles over the dam in ${RAW_DIR}: run node scripts/fetch-lidar.mjs --basin`);
water.sort((a, b) => a - b);
const waterM = water[water.length >> 1];

// 5 m grid, each value the mean of the 1 m NMT over its 5 m cell (no aliasing of kerbs and walls)
const cols = (MAX_X - MIN_X) / CELL + 1;
const rows = (MAX_Z - MIN_Z) / CELL + 1;
const heights = [];
let missing = 0;
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < cols; c++) {
    const x = MIN_X + c * CELL;
    const z = MIN_Z + r * CELL;
    let sum = 0;
    let n = 0;
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const v = nmt(x + i, z + j);
        if (Number.isFinite(v)) {
          sum += v;
          n++;
        }
      }
    }
    if (n < 13) {
      heights.push(null);
      missing++;
    } else heights.push(Math.round(((sum / n) - waterM) * 10) / 10);
  }
}
if (missing > 0) console.warn(`${missing} cells without NMT data (left to the basin DEM)`);

/** Cells without NMT data (left to the basin DEM at run time). */
const MISSING = -9999;
const at = (x, z) => heights[Math.round((z - MIN_Z) / CELL) * cols + Math.round((x - MIN_X) / CELL)];
const out = {
  source: 'GUGiK NMT 1 m (EVRF2007), 5 m cell means; heights in m above Jezioro Żywieckie in the same scan',
  waterM: Math.round(waterM * 100) / 100,
  minX: MIN_X,
  minZ: MIN_Z,
  cell: CELL,
  cols,
  rows,
  quant: 0.1,
  missing: MISSING,
  data: packLattice(heights.map((v) => (v === null ? MISSING : v)), cols, rows, 0.1),
};
writeFileSync(join(ROOT, 'public/terrain/tresnaDamNmt.json'), JSON.stringify(out));
console.log(
  `tresnaDamNmt.json: ${cols}x${rows} cells, reservoir ${waterM.toFixed(2)} m ASL; ` +
    `crest (2300, -3108) ${at(2300, -3110)} m, east junction (2470, -2985) ${at(2470, -2985)} m, ` +
    `tailwater (2300, -3300) ${at(2300, -3300)} m`
);
