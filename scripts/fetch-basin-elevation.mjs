// SUPERSEDED by scripts/fetch-relief.mjs + scripts/bake-relief.mjs (GUGiK NMT at 25 m over every
// streamed terrain tile, the Przegibek profile and the Jezioro Międzybrodzkie level measured on
// it). Kept for reference: running it would put the old EU-DEM corridor patch and profile back.
if (!process.argv.includes('--legacy')) {
  console.error('fetch-basin-elevation.mjs is superseded: run node scripts/fetch-relief.mjs && node scripts/bake-relief.mjs (or pass --legacy).');
  process.exit(1);
}
// Generates real DEM data (EU-DEM 25 m via api.opentopodata.org) for everything outside the
// high-res Zarzecze core:
//   - src/world/basinElevation.json: coarse (~155 m) grid over the Jezioro Żywieckie basin and the
//     Przegibek corridor, X: [-5000, 5200], Z: [-10514, 3600]. The grid keeps the original basin
//     lattice (same spacing and alignment), only extended north and west.
//   - src/world/przegibekElevation.json: 25 m corridor grid around the Dam -> Przełęcz Przegibek
//     route, the smoothed route height profile (every 10 m) and the Jezioro Międzybrodzkie level.
// Heights are metres relative to the Jezioro Żywieckie water level (lakeElevM). They are NOT
// clamped at 0: below Zapora w Tresnej the Soła valley lies lower than the upper lake.
// Requires src/world/lakeBasinMeta.json with `przegibek` (run scripts/fetch-basin-osm.mjs first).
// Usage: node scripts/fetch-basin-elevation.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const osm = JSON.parse(readFileSync(join(root, 'src/world/osmZarzecze.json'), 'utf8'));
const localDem = JSON.parse(readFileSync(join(root, 'src/world/zarzeczeElevation.json'), 'utf8'));
const meta = JSON.parse(readFileSync(join(root, 'src/world/lakeBasinMeta.json'), 'utf8'));

const LAT0 = osm.origin.lat;
const LON0 = osm.origin.lon;
const LAKE_ELEV_M = localDem.lakeElevM; // 336.63 m ASL — exact same datum!
const M_LAT = 111_194.9;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);
const toLatLon = (x, z) => ({ lat: LAT0 - z / M_LAT, lon: LON0 + x / M_LON });

// Original basin lattice: X -1600..5200 in 44 steps, Z -4000..3600 in 49 steps. Extended by
// whole steps to the west (22) and north (42) so the old lattice points keep their positions.
const STEP_X = 6800 / 44;
const STEP_Z = 7600 / 49;
const EXTRA_W = 22;
const EXTRA_N = 42;
const MIN_X = Math.round((-1600 - EXTRA_W * STEP_X) * 1000) / 1000;
const MAX_X = 5200;
const MIN_Z = Math.round((-4000 - EXTRA_N * STEP_Z) * 1000) / 1000;
const MAX_Z = 3600;
const COLS = 45 + EXTRA_W;
const ROWS = 50 + EXTRA_N;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res.json();
      if (attempt === 5) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (attempt === 5) throw e;
    }
    await sleep(1500 * (attempt + 1));
  }
}

/** Elevations (m ASL) for [{x, z}] in batches of 100 (OpenTopoData public limit, 1 req/s). */
async function elevations(points, label) {
  const out = [];
  for (let i = 0; i < points.length; i += 100) {
    const batch = points.slice(i, i + 100).map((p) => toLatLon(p.x, p.z));
    const loc = batch.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join('|');
    const json = await fetchJson(`https://api.opentopodata.org/v1/eudem25m?locations=${loc}&interpolation=bilinear`);
    if (json.status !== 'OK') throw new Error(`OpenTopoData: ${json.error ?? json.status}`);
    const elev = json.results.map((r) => r.elevation);
    if (elev.length !== batch.length || elev.some((e) => typeof e !== 'number')) {
      throw new Error(`incomplete elevation batch (${label})`);
    }
    out.push(...elev);
    if ((i / 100) % 20 === 0) console.log(`  ${label}: ${i + batch.length}/${points.length}`);
    await sleep(1100);
  }
  return out;
}

const round1 = (v) => Math.round(v * 10) / 10;

// ---- 1. Coarse basin grid -------------------------------------------------------------------
const gridPts = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) gridPts.push({ x: MIN_X + c * STEP_X, z: MIN_Z + r * STEP_Z });
}
const raw = await elevations(gridPts, 'basin grid');

// One 3x3 Gaussian pass relative to LAKE_ELEV_M (no clamp, see header)
const rel = raw.map((e) => e - LAKE_ELEV_M);
const at = (r, c) => rel[Math.min(ROWS - 1, Math.max(0, r)) * COLS + Math.min(COLS - 1, Math.max(0, c))];
const K = [1, 2, 1];
const heights = [];
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    let sum = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) sum += at(r + dr, c + dc) * K[dr + 1] * K[dc + 1];
    }
    heights.push(round1(sum / 16));
  }
}
writeFileSync(
  join(root, 'src/world/basinElevation.json'),
  JSON.stringify({
    source: 'EU-DEM 25 m (api.opentopodata.org/v1/eudem25m)',
    origin: { lat: LAT0, lon: LON0 },
    cols: COLS,
    rows: ROWS,
    minX: MIN_X,
    maxX: MAX_X,
    minZ: MIN_Z,
    maxZ: MAX_Z,
    lakeElevM: LAKE_ELEV_M,
    heights,
  })
);
console.log(`Wrote basinElevation.json (${COLS}x${ROWS}, X:${MIN_X}..${MAX_X}, Z:${MIN_Z}..${MAX_Z})`);

// ---- 2. Przegibek corridor -------------------------------------------------------------------
const route = meta.przegibek.route;
const segDist = (px, pz, a, b) => {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / l2));
  return Math.hypot(px - a[0] - t * dx, pz - a[1] - t * dz);
};
const routeDist = (x, z) => {
  let best = Infinity;
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1];
    if (Math.abs(x - a[0]) > best + 900 && Math.abs(x - b[0]) > best + 900) continue;
    const d = segDist(x, z, a, b);
    if (d < best) best = d;
  }
  return best;
};

// 2a. 25 m grid within CORRIDOR_OUTER of the route; full weight within CORRIDOR_INNER
const CELL = 25;
const CORRIDOR_INNER = 260;
const CORRIDOR_OUTER = 360;
const xs = route.map((p) => p[0]), zs = route.map((p) => p[1]);
const cMinX = Math.floor((Math.min(...xs) - CORRIDOR_OUTER) / CELL) * CELL;
const cMinZ = Math.floor((Math.min(...zs) - CORRIDOR_OUTER) / CELL) * CELL;
const cCols = Math.ceil((Math.max(...xs) + CORRIDOR_OUTER - cMinX) / CELL) + 1;
const cRows = Math.ceil((Math.max(...zs) + CORRIDOR_OUTER - cMinZ) / CELL) + 1;
const cPts = [];
for (let r = 0; r < cRows; r++) {
  for (let c = 0; c < cCols; c++) {
    const x = cMinX + c * CELL, z = cMinZ + r * CELL;
    const d = routeDist(x, z);
    if (d <= CORRIDOR_OUTER) cPts.push({ x, z, r, c, d });
  }
}
console.log(`Corridor grid ${cCols}x${cRows}, ${cPts.length} points`);
const cRaw = await elevations(cPts, 'corridor');
const cH = new Map(cPts.map((p, i) => [p.r * cCols + p.c, cRaw[i] - LAKE_ELEV_M]));
// Light 3x3 smoothing among available neighbours (EU-DEM speckle on steep, forested slopes)
const runsByRow = new Map();
for (const p of cPts) {
  let sum = 0, wsum = 0;
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const v = cH.get((p.r + dr) * cCols + p.c + dc);
      if (v === undefined) continue;
      const k = K[dr + 1] * K[dc + 1];
      sum += v * k;
      wsum += k;
    }
  }
  const t = Math.min(1, Math.max(0, (CORRIDOR_OUTER - p.d) / (CORRIDOR_OUTER - CORRIDOR_INNER)));
  const w = Math.round(t * t * (3 - 2 * t) * 100) / 100;
  if (!runsByRow.has(p.r)) runsByRow.set(p.r, []);
  runsByRow.get(p.r).push({ c: p.c, h: round1(sum / wsum), w });
}
// Compact storage: per row, runs of consecutive columns [row, col0, heights[], weights[]]
const runs = [];
for (const [r, cells] of [...runsByRow.entries()].sort((a, b) => a[0] - b[0])) {
  cells.sort((a, b) => a.c - b.c);
  let cur = null;
  for (const cell of cells) {
    if (cur && cell.c === cur[1] + cur[2].length) {
      cur[2].push(cell.h);
      cur[3].push(cell.w);
    } else {
      cur = [r, cell.c, [cell.h], [cell.w]];
      runs.push(cur);
    }
  }
}

// 2b. Route height profile every 10 m along the route polyline (smoothed; the game adds the dam
// crest, lake-level and grade limits at load time, see przegibekCorridor.ts)
const PROFILE_STEP = 10;
const cum = [0];
for (let i = 1; i < route.length; i++) {
  cum.push(cum[i - 1] + Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]));
}
const total = cum[cum.length - 1];
const profPts = [];
for (let s = 0, i = 0; s <= total + 1e-6; s += PROFILE_STEP) {
  while (i < route.length - 2 && cum[i + 1] < s) i++;
  const t = (s - cum[i]) / (cum[i + 1] - cum[i] || 1);
  profPts.push({ x: route[i][0] + (route[i + 1][0] - route[i][0]) * t, z: route[i][1] + (route[i + 1][1] - route[i][1]) * t });
}
const profRaw = (await elevations(profPts, 'route profile')).map((e) => e - LAKE_ELEV_M);
// Running median (90 m) kills DEM spikes from cuttings, embankments and the lake next to the road,
// then a Gaussian (sigma 40 m) gives a drivable, continuous grade.
const median = profRaw.map((_, i) => {
  const win = profRaw.slice(Math.max(0, i - 4), i + 5).sort((a, b) => a - b);
  return win[win.length >> 1];
});
const SIGMA = 4; // samples
const profile = median.map((_, i) => {
  let sum = 0, wsum = 0;
  for (let k = -3 * SIGMA; k <= 3 * SIGMA; k++) {
    const j = Math.min(median.length - 1, Math.max(0, i + k));
    const w = Math.exp(-(k * k) / (2 * SIGMA * SIGMA));
    sum += median[j] * w;
    wsum += w;
  }
  return round1(sum / wsum);
});

// 2c. Jezioro Międzybrodzkie water level: median DEM height well inside its polygon
const poly = meta.przegibek.lowerLakePolygon;
const inside = (x, z) => {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
};
const polyDist = (x, z) => {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, segDist(x, z, poly[i], poly[(i + 1) % poly.length]));
  return best;
};
const lakePts = [];
const pxs = poly.map((p) => p[0]), pzs = poly.map((p) => p[1]);
for (let z = Math.min(...pzs); z <= Math.max(...pzs) && lakePts.length < 100; z += 60) {
  for (let x = Math.min(...pxs); x <= Math.max(...pxs) && lakePts.length < 100; x += 60) {
    if (inside(x, z) && polyDist(x, z) > 60) lakePts.push({ x, z });
  }
}
const lakeElev = (await elevations(lakePts, 'Jezioro Międzybrodzkie')).sort((a, b) => a - b);
const lowerLakeLevel = round1(lakeElev[lakeElev.length >> 1] - LAKE_ELEV_M);

writeFileSync(
  join(root, 'src/world/przegibekElevation.json'),
  JSON.stringify({
    source: 'EU-DEM 25 m (api.opentopodata.org/v1/eudem25m)',
    lakeElevM: LAKE_ELEV_M,
    lowerLakeLevel,
    corridor: { minX: cMinX, minZ: cMinZ, cell: CELL, cols: cCols, rows: cRows, runs },
    profile: { step: PROFILE_STEP, length: round1(total), heights: profile },
  })
);
console.log(
  `Wrote przegibekElevation.json: ${cPts.length} corridor points, profile ${profile.length} samples ` +
    `(${Math.min(...profile)}..${Math.max(...profile)} m), Jezioro Międzybrodzkie at ${lowerLakeLevel} m`
);
