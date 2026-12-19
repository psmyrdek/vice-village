// Bakes the downloads of scripts/fetch-relief.mjs (data-raw/relief/) into what the game ships:
//
//   public/terrain/reliefElevation.json   25 m terrain lattice over the streamed terrain tiles
//                                    (GUGiK NMT, true ground), heights relative to Jezioro
//                                    Żywieckie in the same scan (the dam grid's waterM).
//   public/terrain/horizonRelief.json     250 m lattice of the mountains seen from the map (EU-DEM,
//                                    shifted onto the NMT datum) and its forest share, for the
//                                    distant relief (DistantRelief.ts).
//   public/textures/basin-landcover.png  R field, G woodland, B built-up over the relief lattice
//                                    at 12.5 m (OpenStreetMap landuse / natural), like the core's
//                                    zarzecze-landcover.png.
//   src/world/przegibekElevation.json  the Przegibek road profile (every 10 m along the route) and
//                                    the Jezioro Międzybrodzkie level, measured on the new lattice.
//                                    The corridor's own 25 m EU-DEM patch is emptied: the lattice
//                                    is finer and true ground everywhere along the road.
//
// Heights are packed: quantised to QUANT m, predicted from the west, north and north-west
// neighbours (planar), zig-zag varints, base64. elevation.ts / DistantRelief.ts unpack them.
//
// Usage: node scripts/fetch-relief.mjs && node scripts/bake-relief.mjs
// Then re-drive the Odcinki that changed (AGENTS.md, Odcinki routes).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { ROOT, LAT0, LON0, gameToPL } from './lidar-common.mjs';
import { RELIEF_DIR } from './fetch-relief.mjs';
import { sheetsFor } from './gugik-sheets.mjs';

/** Relief lattice (game metres): TERRAIN_TILE_BOUNDS (src/world/worldBounds.json) plus 100 m. */
const WB = JSON.parse(readFileSync(join(ROOT, 'src/world/worldBounds.json'), 'utf8'));
const R = {
  minX: WB.terrainTile.minX - 100,
  minZ: WB.terrainTile.minZ - 100,
  cell: 25,
  cols: Math.round((WB.terrainTile.maxX - WB.terrainTile.minX + 200) / 25) + 1,
  rows: Math.round((WB.terrainTile.maxZ - WB.terrainTile.minZ + 200) / 25) + 1,
};
/** The EU-DEM datum is measured inside this X band, so a wider lattice leaves the horizon's heights alone. */
const DATUM_MIN_X = WB.datumBand.minX;
const DATUM_MAX_X = WB.datumBand.maxX;
const QUANT = 0.2;
const LC_CELL = 12.5;

const damNmt = JSON.parse(readFileSync(join(ROOT, 'public/terrain/tresnaDamNmt.json'), 'utf8'));
/** Jezioro Żywieckie in the NMT (m ASL), measured by bake-tresna-dam.mjs: the game's Y = 0. */
const WATER_M = damNmt.waterM;

// ---------------------------------------------------------------------------------------------
// NMT mosaic: every block's 25 m cells sit on one global lattice (centres at k * 25 + 12.5)
// ---------------------------------------------------------------------------------------------
const cells = new Map(); // `${i},${j}` → height, i = (E - 12.5) / 25, j = (N - 12.5) / 25
let blocks = 0;
for (const f of readdirSync(RELIEF_DIR)) {
  if (!f.startsWith('nmt25_')) continue;
  const b = JSON.parse(readFileSync(join(RELIEF_DIR, f), 'utf8'));
  blocks++;
  for (let r = 0; r < b.nrows; r++) {
    for (let c = 0; c < b.ncols; c++) {
      const v = b.heights[r * b.ncols + c];
      if (b.nodata !== null && Math.abs(v - b.nodata) < 1e-3) continue;
      if (!(v > 100 && v < 2000)) continue;
      const E = b.xll + (c + 0.5) * b.cell;
      const N = b.yll + (b.nrows - r - 0.5) * b.cell;
      cells.set(`${Math.round((E - 12.5) / 25)},${Math.round((N - 12.5) / 25)}`, v);
    }
  }
}
console.log(`NMT: ${blocks} blocks, ${cells.size} cells`);

function nmtAt(E, N) {
  const gi = (E - 12.5) / 25;
  const gj = (N - 12.5) / 25;
  const i = Math.floor(gi);
  const j = Math.floor(gj);
  const a = cells.get(`${i},${j}`);
  const b = cells.get(`${i + 1},${j}`);
  const c = cells.get(`${i},${j + 1}`);
  const d = cells.get(`${i + 1},${j + 1}`);
  if (a === undefined || b === undefined || c === undefined || d === undefined) return NaN;
  const tx = gi - i;
  const tz = gj - j;
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}

// ---------------------------------------------------------------------------------------------
// Horizon EU-DEM (250 m), shifted onto the NMT datum
// ---------------------------------------------------------------------------------------------
const H = JSON.parse(readFileSync(join(RELIEF_DIR, 'horizon-eudem-250.json'), 'utf8'));
function eudemAt(x, z) {
  const gx = Math.min(H.cols - 1.001, Math.max(0, (x - H.minX) / H.step));
  const gz = Math.min(H.rows - 1.001, Math.max(0, (z - H.minZ) / H.step));
  const c = Math.floor(gx);
  const r = Math.floor(gz);
  const tx = gx - c;
  const tz = gz - r;
  const v = (k) => H.heights[k];
  const i = r * H.cols + c;
  return (v(i) * (1 - tx) + v(i + 1) * tx) * (1 - tz) + (v(i + H.cols) * (1 - tx) + v(i + H.cols + 1) * tx) * tz;
}

// Exact transform per point: over 14 km an affine fit is off by ~7 m (equirectangular game frame)
const aff = { map: (x, z) => { const p = gameToPL(x, z); return [p.E, p.N]; } };

// Datum offset EU-DEM → NMT over land the two share (median, robust to forest canopy in EU-DEM)
const diffs = [];
for (let z = R.minZ; z < R.minZ + R.rows * R.cell; z += 250) {
  for (let x = DATUM_MIN_X; x < DATUM_MAX_X; x += 250) {
    const [E, N] = aff.map(x, z);
    const n = nmtAt(E, N);
    if (Number.isFinite(n)) diffs.push(n - eudemAt(x, z));
  }
}
diffs.sort((a, b) => a - b);
const EU_OFFSET = diffs.length ? diffs[diffs.length >> 1] : 0;
console.log(`EU-DEM → NMT offset ${EU_OFFSET.toFixed(2)} m over ${diffs.length} points (p10 ${diffs[Math.floor(diffs.length * 0.1)]?.toFixed(1)}, p90 ${diffs[Math.floor(diffs.length * 0.9)]?.toFixed(1)})`);

// ---------------------------------------------------------------------------------------------
// 1. Relief lattice
// ---------------------------------------------------------------------------------------------
const rel = new Float32Array(R.cols * R.rows);
let filled = 0;
for (let r = 0; r < R.rows; r++) {
  for (let c = 0; c < R.cols; c++) {
    const x = R.minX + c * R.cell;
    const z = R.minZ + r * R.cell;
    const [E, N] = aff.map(x, z);
    let v = nmtAt(E, N);
    if (!Number.isFinite(v)) {
      v = eudemAt(x, z) + EU_OFFSET;
      filled++;
    }
    rel[r * R.cols + c] = v - WATER_M;
  }
}
console.log(`relief lattice ${R.cols}x${R.rows}: ${filled} cells (${((filled / rel.length) * 100).toFixed(1)} %) from EU-DEM (no NMT block yet)`);

/** Planar-predicted zig-zag varints, base64. */
function pack(values, cols, rows, quant) {
  const q = Int32Array.from(values, (v) => Math.round(v / quant));
  const bytes = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const w = c > 0 ? q[i - 1] : r > 0 ? q[i - cols] : 0;
      const n = r > 0 ? q[i - cols] : w;
      const nw = c > 0 && r > 0 ? q[i - cols - 1] : n;
      const p = c > 0 && r > 0 ? w + n - nw : c > 0 ? w : n;
      let d = q[i] - p;
      d = d >= 0 ? d * 2 : -d * 2 - 1;
      while (d >= 0x80) {
        bytes.push((d & 0x7f) | 0x80);
        d >>>= 7;
      }
      bytes.push(d);
    }
  }
  return Buffer.from(bytes).toString('base64');
}

const reliefJson = {
  source: `GUGiK NMT (PZGiK, WCS DigitalTerrainModel, resampled to 25 m by the service); ${((filled / rel.length) * 100).toFixed(1)} % EU-DEM fill`,
  minX: R.minX,
  minZ: R.minZ,
  cell: R.cell,
  cols: R.cols,
  rows: R.rows,
  quant: QUANT,
  waterM: WATER_M,
  data: pack(rel, R.cols, R.rows, QUANT),
};
writeFileSync(join(ROOT, 'public/terrain/reliefElevation.json'), JSON.stringify(reliefJson));
console.log(`reliefElevation.json: ${(JSON.stringify(reliefJson).length / 1024).toFixed(0)} KB`);

const relAt = (x, z) => {
  const gx = Math.min(R.cols - 1.001, Math.max(0, (x - R.minX) / R.cell));
  const gz = Math.min(R.rows - 1.001, Math.max(0, (z - R.minZ) / R.cell));
  const c = Math.floor(gx);
  const r = Math.floor(gz);
  const tx = gx - c;
  const tz = gz - r;
  const i = r * R.cols + c;
  return (rel[i] * (1 - tx) + rel[i + 1] * tx) * (1 - tz) + (rel[i + R.cols] * (1 - tx) + rel[i + R.cols + 1] * tx) * tz;
};

// ---------------------------------------------------------------------------------------------
// 2. Landcover from OpenStreetMap
// ---------------------------------------------------------------------------------------------
const M_LAT = 111_194.9;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const toGame = (lat, lon) => [(lon - LON0) * M_LON, -(lat - LAT0) * M_LAT];

const osm = JSON.parse(readFileSync(join(RELIEF_DIR, 'osm-landcover.json'), 'utf8'));
// East and west of the first extract: only what it does not hold
const haveLc = new Set(osm.elements.map((e) => `${e.type}${e.id}`));
for (const extra of ['osm-landcover-east.json', 'osm-landcover-west.json', 'osm-landcover-skrzyczne.json']) {
  const extraPath = join(RELIEF_DIR, extra);
  if (!existsSync(extraPath)) continue;
  for (const e of JSON.parse(readFileSync(extraPath, 'utf8')).elements) {
    const k = `${e.type}${e.id}`;
    if (!haveLc.has(k)) { haveLc.add(k); osm.elements.push(e); }
  }
}
/** Polygons as segment soups per class (even-odd fill needs no ring assembly). */
const classes = { forest: [], field: [], built: [], scrub: [] };
const classOf = (t) => {
  if (!t) return null;
  if (t.landuse === 'forest' || t.natural === 'wood') return 'forest';
  if (t.natural === 'scrub' || t.natural === 'heath') return 'scrub';
  if (t.landuse === 'farmland' || t.landuse === 'orchard' || t.landuse === 'allotments') return 'field';
  if (['residential', 'commercial', 'industrial', 'retail', 'farmyard'].includes(t.landuse)) return 'built';
  return null; // meadow, grass, grassland: the default ground
};
let polys = 0;
for (const el of osm.elements) {
  const k = classOf(el.tags);
  if (!k) continue;
  const rings = [];
  if (el.type === 'way' && el.geometry) rings.push(el.geometry);
  else if (el.type === 'relation') for (const m of el.members ?? []) if (m.type === 'way' && m.geometry && (m.role === 'outer' || m.role === 'inner')) rings.push(m.geometry);
  const segs = [];
  for (const g of rings) {
    const pts = g.map((p) => toGame(p.lat, p.lon));
    for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]]);
  }
  if (segs.length) {
    classes[k].push(segs);
    polys++;
  }
}
console.log(`OSM landcover: ${polys} polygons (${Object.entries(classes).map(([k, v]) => `${k} ${v.length}`).join(', ')})`);

/** Rasterises a class into a coverage grid (0..1) with ss×ss supersampling, scanline even-odd per polygon. */
function rasterise(list, minX, minZ, cell, cols, rows, ss) {
  const out = new Float32Array(cols * rows);
  const sub = cell / ss;
  const hit = new Uint8Array(cols * ss);
  for (const segs of list) {
    let pminX = Infinity, pmaxX = -Infinity, pminZ = Infinity, pmaxZ = -Infinity;
    for (const s of segs) {
      pminX = Math.min(pminX, s[0], s[2]); pmaxX = Math.max(pmaxX, s[0], s[2]);
      pminZ = Math.min(pminZ, s[1], s[3]); pmaxZ = Math.max(pmaxZ, s[1], s[3]);
    }
    const r0 = Math.max(0, Math.floor((pminZ - minZ) / sub));
    const r1 = Math.min(rows * ss - 1, Math.ceil((pmaxZ - minZ) / sub));
    for (let sr = r0; sr <= r1; sr++) {
      const z = minZ + (sr + 0.5) * sub;
      const xs = [];
      for (const s of segs) {
        if ((s[1] > z) !== (s[3] > z)) xs.push(s[0] + ((z - s[1]) * (s[2] - s[0])) / (s[3] - s[1]));
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      hit.fill(0);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k] - minX) / sub - 0.5));
        const c1 = Math.min(cols * ss - 1, Math.floor((xs[k + 1] - minX) / sub - 0.5));
        for (let sc = c0; sc <= c1; sc++) hit[sc] = 1;
      }
      const row = Math.floor(sr / ss);
      for (let sc = 0; sc < cols * ss; sc++) if (hit[sc]) out[row * cols + Math.floor(sc / ss)] += 1 / (ss * ss);
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i]);
  return out;
}

const LC = { minX: R.minX, minZ: R.minZ, cell: LC_CELL, cols: Math.round(((R.cols - 1) * R.cell) / LC_CELL), rows: Math.round(((R.rows - 1) * R.cell) / LC_CELL) };
const forest = rasterise(classes.forest, LC.minX, LC.minZ, LC.cell, LC.cols, LC.rows, 3);
const scrub = rasterise(classes.scrub, LC.minX, LC.minZ, LC.cell, LC.cols, LC.rows, 3);
const field = rasterise(classes.field, LC.minX, LC.minZ, LC.cell, LC.cols, LC.rows, 3);
const built = rasterise(classes.built, LC.minX, LC.minZ, LC.cell, LC.cols, LC.rows, 3);

// No woods on buildings: every footprint (core and streamed chunks) clears its cell and a margin
const footprints = [];
for (const b of JSON.parse(readFileSync(join(ROOT, 'src/world/osmZarzecze.json'), 'utf8')).buildings ?? []) footprints.push(b);
for (const f of readdirSync(join(ROOT, 'public/chunks'))) {
  if (!/^c_-?\d+_-?\d+\.json$/.test(f)) continue;
  for (const b of JSON.parse(readFileSync(join(ROOT, 'public/chunks', f), 'utf8')).buildings ?? []) footprints.push(b);
}
for (const b of footprints) {
  const rad = Math.hypot(b.w ?? 10, b.d ?? 10) / 2 + 5;
  const c0 = Math.floor((b.x - rad - LC.minX) / LC.cell), c1 = Math.floor((b.x + rad - LC.minX) / LC.cell);
  const r0 = Math.floor((b.z - rad - LC.minZ) / LC.cell), r1 = Math.floor((b.z + rad - LC.minZ) / LC.cell);
  for (let r = Math.max(0, r0); r <= Math.min(LC.rows - 1, r1); r++) {
    for (let c = Math.max(0, c0); c <= Math.min(LC.cols - 1, c1); c++) {
      const i = r * LC.cols + c;
      forest[i] = 0;
      scrub[i] = 0;
      built[i] = Math.max(built[i], 0.8);
    }
  }
}
// Where 1 m LiDAR exists (scripts/bake-basin-trees.mjs → canopy_*.json), woodland is what the
// LiDAR sees (NMPT − NMT ≥ 3 m over green orthophoto), as in the core's map; OSM elsewhere
let lidarCells = 0;
for (const f of readdirSync(RELIEF_DIR)) {
  if (!f.startsWith('canopy_')) continue;
  const cj = JSON.parse(readFileSync(join(RELIEF_DIR, f), 'utf8'));
  const canopy = Buffer.from(cj.canopy, 'base64');
  const seen = Buffer.from(cj.seen, 'base64');
  const c0 = Math.round((cj.x0 - LC.minX) / LC.cell);
  const r0 = Math.round((cj.z0 - LC.minZ) / LC.cell);
  for (let r = 0; r < cj.n; r++) {
    for (let c = 0; c < cj.n; c++) {
      const s = seen[r * cj.n + c] / 255;
      if (s < 0.5) continue;
      const gc = c0 + c, gr = r0 + r;
      if (gc < 0 || gr < 0 || gc >= LC.cols || gr >= LC.rows) continue;
      const i = gr * LC.cols + gc;
      // Closed canopy reads as wood; scattered crowns (gardens, hedgerows) do not
      const wood = Math.min(1, Math.max(0, (canopy[r * cj.n + c] / 255 - 0.25) / 0.45));
      const w = Math.min(1, (s - 0.5) / 0.4);
      forest[i] = forest[i] * (1 - w) + wood * w;
      scrub[i] *= 1 - w;
      lidarCells++;
    }
  }
}
console.log(`land cover: ${lidarCells} cells from LiDAR canopy`);
const lcRgb = Buffer.alloc(LC.cols * LC.rows * 3);
let woodShare = 0;
for (let i = 0; i < LC.cols * LC.rows; i++) {
  const g = Math.min(1, forest[i] + scrub[i] * 0.45);
  woodShare += forest[i];
  lcRgb[i * 3] = Math.round(Math.min(1, field[i]) * (1 - g) * 255);
  lcRgb[i * 3 + 1] = Math.round(g * 255);
  lcRgb[i * 3 + 2] = Math.round(Math.min(1, built[i]) * (1 - g) * 255);
}
await sharp(lcRgb, { raw: { width: LC.cols, height: LC.rows, channels: 3 } })
  .png({ compressionLevel: 9, palette: false })
  .toFile(join(ROOT, 'public/textures/basin-landcover.png'));
console.log(`basin-landcover.png ${LC.cols}x${LC.rows} at ${LC.cell} m, woods ${((woodShare / forest.length) * 100).toFixed(0)} %`);

// ---------------------------------------------------------------------------------------------
// 3. Horizon lattice + forest share
// ---------------------------------------------------------------------------------------------
const hForest = rasterise(classes.forest, H.minX - H.step / 2, H.minZ - H.step / 2, H.step, H.cols, H.rows, 5);
const hRel = new Float32Array(H.cols * H.rows);
const rMaxX = R.minX + (R.cols - 1) * R.cell;
const rMaxZ = R.minZ + (R.rows - 1) * R.cell;
for (let r = 0; r < H.rows; r++) {
  for (let c = 0; c < H.cols; c++) {
    const x = H.minX + c * H.step;
    const z = H.minZ + r * H.step;
    const inside = x >= R.minX && x <= rMaxX && z >= R.minZ && z <= rMaxZ;
    const v = H.heights[r * H.cols + c];
    hRel[r * H.cols + c] = inside ? relAt(x, z) : (v < -1000 ? 0 : v + EU_OFFSET - WATER_M);
  }
}
const horizonJson = {
  source: 'EU-DEM 25 m sampled every 250 m (api.opentopodata.org), shifted onto the NMT datum; relief lattice inside its rectangle; forest share from OpenStreetMap',
  minX: H.minX,
  minZ: H.minZ,
  cell: H.step,
  cols: H.cols,
  rows: H.rows,
  quant: 1,
  data: pack(hRel, H.cols, H.rows, 1),
  forest: Buffer.from(Array.from(hForest, (v) => Math.round(v * 15))).toString('base64'),
};
writeFileSync(join(ROOT, 'public/terrain/horizonRelief.json'), JSON.stringify(horizonJson));
console.log(`horizonRelief.json ${H.cols}x${H.rows}: ${(JSON.stringify(horizonJson).length / 1024).toFixed(0)} KB`);

// ---------------------------------------------------------------------------------------------
// 4. Przegibek profile + Jezioro Międzybrodzkie on the new lattice
// ---------------------------------------------------------------------------------------------
const meta = JSON.parse(readFileSync(join(ROOT, 'src/world/lakeBasinMeta.json'), 'utf8'));
const route = meta.przegibek.route;
const pzPath = join(ROOT, 'src/world/przegibekElevation.json');
const pz = JSON.parse(readFileSync(pzPath, 'utf8'));
const STEP = pz.profile.step;
const cum = [0];
for (let i = 1; i < route.length; i++) cum.push(cum[i - 1] + Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]));
const total = cum[cum.length - 1];
const raw = [];
for (let s = 0, i = 0; s <= total + 1e-6; s += STEP) {
  while (i < route.length - 2 && cum[i + 1] < s) i++;
  const t = (s - cum[i]) / (cum[i + 1] - cum[i] || 1);
  const x = route[i][0] + (route[i + 1][0] - route[i][0]) * t;
  const z = route[i][1] + (route[i + 1][1] - route[i][1]) * t;
  // The NMT is the ground under the carriageway itself (cuttings and embankments included):
  // sample along the centreline, unaveraged across it
  raw.push(relAt(x, z));
}
// Same smoothing as fetch-basin-elevation.mjs: running median (90 m), then a Gaussian (σ 40 m)
const median = raw.map((_, i) => {
  const win = raw.slice(Math.max(0, i - 4), i + 5).sort((a, b) => a - b);
  return win[win.length >> 1];
});
const SIGMA = 4;
const profile = median.map((_, i) => {
  let sum = 0, wsum = 0;
  for (let k = -3 * SIGMA; k <= 3 * SIGMA; k++) {
    const j = Math.min(median.length - 1, Math.max(0, i + k));
    const w = Math.exp(-(k * k) / (2 * SIGMA * SIGMA));
    sum += median[j] * w;
    wsum += w;
  }
  return Math.round((sum / wsum) * 10) / 10;
});
const poly = meta.przegibek.lowerLakePolygon;
const insidePoly = (x, z) => {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
};
const lake = [];
const pxs = poly.map((p) => p[0]), pzs = poly.map((p) => p[1]);
for (let z = Math.min(...pzs); z <= Math.max(...pzs); z += 25) {
  for (let x = Math.min(...pxs); x <= Math.max(...pxs); x += 25) {
    if (insidePoly(x, z) && insidePoly(x + 50, z) && insidePoly(x - 50, z) && insidePoly(x, z + 50) && insidePoly(x, z - 50)) lake.push(relAt(x, z));
  }
}
lake.sort((a, b) => a - b);
const lowerLakeLevel = Math.round(lake[lake.length >> 1] * 10) / 10;
const oldProfile = pz.profile.heights;
let dmax = 0, dsum = 0;
for (let i = 0; i < Math.min(oldProfile.length, profile.length); i++) {
  const d = profile[i] - oldProfile[i];
  dsum += d * d;
  if (Math.abs(d) > Math.abs(dmax)) dmax = d;
}
console.log(
  `Przegibek profile: ${profile.length} samples ${Math.min(...profile)}..${Math.max(...profile)} m; vs old RMS ${Math.sqrt(dsum / profile.length).toFixed(1)} m, max ${dmax.toFixed(1)} m. ` +
    `Jezioro Międzybrodzkie ${lowerLakeLevel} m (was ${pz.lowerLakeLevel}, ${lake.length} cells)`
);
writeFileSync(
  pzPath,
  JSON.stringify({
    source: 'GUGiK NMT 25 m (scripts/bake-relief.mjs); corridor patch superseded by reliefElevation.json',
    lakeElevM: WATER_M,
    lowerLakeLevel,
    corridor: { minX: 0, minZ: 0, cell: 25, cols: 0, rows: 0, runs: [] },
    profile: { step: STEP, length: Math.round(total * 10) / 10, heights: profile },
  })
);

// ---------------------------------------------------------------------------------------------
// 5. The upper reservoir on Żar: the water level that fits its outline
// ---------------------------------------------------------------------------------------------
// The station moves the water up and down every day. The 1 m NMT was flown with it at 750 m, some
// 17 m inside the OSM outline; the outline was drawn at a fuller reservoir, so the level is the
// height of the paved slope under the outline (the crest is at 761.1 m, 7 m outside it).
if (meta.upperReservoir) {
  const ring = meta.upperReservoir.polygon.map(([x, z], i, all) => [[x, z], all[(i + 1) % all.length]]);
  const pts = [];
  for (const [[ax, az], [bx, bz]] of ring) {
    const l = Math.hypot(bx - ax, bz - az);
    for (let s = 0; s < l; s += 2) pts.push(gameToPL(ax + ((bx - ax) * s) / l, az + ((bz - az) * s) / l));
  }
  const E = pts.map((p) => p.E), N = pts.map((p) => p.N);
  const nmt = await sheetsFor('NMT', Math.min(...E), Math.max(...E), Math.min(...N), Math.max(...N));
  const edge = pts.map((p) => nmt.at(p.E, p.N) - WATER_M).filter(Number.isFinite).sort((a, b) => a - b);
  const level = Math.round(edge[edge.length >> 1] * 10) / 10;
  console.log(`Upper reservoir on Żar: ${level} m (${(level + WATER_M).toFixed(1)} m ASL), was ${meta.upperReservoir.level}`);
  if (level !== meta.upperReservoir.level) {
    meta.upperReservoir.level = level;
    writeFileSync(join(ROOT, 'src/world/lakeBasinMeta.json'), JSON.stringify(meta));
  }
}
