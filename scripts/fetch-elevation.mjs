// Regenerates src/world/zarzeczeElevation.json from real DEM data (EU-DEM 25 m via OpenTopoData,
// falling back to the Open-Meteo Elevation API).  Usage: node scripts/fetch-elevation.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const osm = JSON.parse(readFileSync(join(root, 'src/world/osmZarzecze.json'), 'utf8'));

const LAT0 = osm.origin.lat;
const LON0 = osm.origin.lon;
const SIZE = 57;
const MIN = -1200;
const MAX = 1200;
const M_PER_DEG_LAT = 111_194.9;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180);

const step = (MAX - MIN) / (SIZE - 1);
const points = [];
for (let row = 0; row < SIZE; row++) {
  for (let col = 0; col < SIZE; col++) {
    const x = MIN + col * step; // +X east
    const z = MIN + row * step; // +Z south
    points.push({ x, z, lat: LAT0 - z / M_PER_DEG_LAT, lon: LON0 + x / M_PER_DEG_LON });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    if (attempt === 3) throw new Error(`HTTP ${res.status} for ${url.slice(0, 80)}…`);
    await sleep(1500 * (attempt + 1));
  }
}

async function fromOpenTopoData(batch) {
  const loc = batch.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join('|');
  const json = await fetchJson(`https://api.opentopodata.org/v1/eudem25m?locations=${loc}&interpolation=bilinear`);
  if (json.status !== 'OK') throw new Error(`OpenTopoData: ${json.error ?? json.status}`);
  return json.results.map((r) => r.elevation);
}

async function fromOpenMeteo(batch) {
  const lat = batch.map((p) => p.lat.toFixed(6)).join(',');
  const lon = batch.map((p) => p.lon.toFixed(6)).join(',');
  const json = await fetchJson(`https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`);
  return json.elevation;
}

async function fetchAll(source, delayMs) {
  const out = [];
  for (let i = 0; i < points.length; i += 100) {
    const elev = await source(points.slice(i, i + 100));
    if (elev.length !== Math.min(100, points.length - i) || elev.some((e) => typeof e !== 'number')) {
      throw new Error('incomplete elevation batch');
    }
    out.push(...elev);
    await sleep(delayMs);
  }
  return out;
}

let raw;
let source = 'EU-DEM 25 m (api.opentopodata.org/v1/eudem25m)';
try {
  raw = await fetchAll(fromOpenTopoData, 1100);
} catch (err) {
  console.warn(`OpenTopoData failed (${err.message}); falling back to Open-Meteo`);
  source = 'Copernicus GLO-90 (api.open-meteo.com/v1/elevation)';
  raw = await fetchAll(fromOpenMeteo, 300);
}

// Lake surface = median of samples well inside Jezioro Żywieckie (x >= 460 and east of the shoreline).
const shoreline = [...osm.shoreline].sort((a, b) => a[1] - b[1]);
function shoreXAtZ(z) {
  if (z <= shoreline[0][1]) return shoreline[0][0];
  const last = shoreline[shoreline.length - 1];
  if (z >= last[1]) return last[0];
  for (let i = 0; i < shoreline.length - 1; i++) {
    const [x0, z0] = shoreline[i];
    const [x1, z1] = shoreline[i + 1];
    if (z >= z0 && z <= z1) return z1 - z0 < 1e-5 ? x0 : x0 + ((x1 - x0) * (z - z0)) / (z1 - z0);
  }
  return last[0];
}
const lakeSamples = points
  .map((p, i) => ({ ...p, e: raw[i] }))
  .filter((p) => p.x >= 460 && p.x > shoreXAtZ(p.z) + 40)
  .map((p) => p.e)
  .sort((a, b) => a - b);
const lakeElevM = lakeSamples[Math.floor(lakeSamples.length / 2)];

// One pass of a 3x3 Gaussian (1-2-1 kernel, edge-clamped) to remove 1-pixel DEM steps.
const rel = raw.map((e) => e - lakeElevM);
const at = (r, c) => rel[Math.min(SIZE - 1, Math.max(0, r)) * SIZE + Math.min(SIZE - 1, Math.max(0, c))];
const K = [1, 2, 1];
const heights = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    let sum = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) sum += at(r + dr, c + dc) * K[dr + 1] * K[dc + 1];
    heights.push(Math.round((sum / 16) * 100) / 100);
  }
}

const result = {
  source,
  origin: { lat: LAT0, lon: LON0 },
  size: SIZE,
  minX: MIN,
  maxX: MAX,
  minZ: MIN,
  maxZ: MAX,
  lakeElevM: Math.round(lakeElevM * 100) / 100,
  heights, // row-major: index = row * size + col, row 0 = minZ (north), col 0 = minX (west)
};
const body = JSON.stringify(result).replace('"heights":[', '"heights":[\n').replace(new RegExp(`((?:-?[\\d.]+,){${SIZE}})`, 'g'), '$1\n');
writeFileSync(join(root, 'src/world/zarzeczeElevation.json'), body + '\n');

const rawMin = Math.min(...raw), rawMax = Math.max(...raw);
console.log(`source: ${source}`);
console.log(`raw range ${rawMin.toFixed(1)}..${rawMax.toFixed(1)} m, lake samples ${lakeSamples.length}, lakeElevM ${lakeElevM.toFixed(2)}`);
console.log(`relative range ${Math.min(...heights)}..${Math.max(...heights)} m`);
