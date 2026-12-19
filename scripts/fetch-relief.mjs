// Downloads the real relief used by scripts/bake-relief.mjs into data-raw/relief/ (gitignored).
//
//   1. fine:    GUGiK NMT (true terrain model, no trees or houses) resampled by the WCS to 25 m,
//               over the streamed terrain tile area (TERRAIN_TILE_BOUNDS plus a margin), in
//               1 km PL-1992 blocks. The service reads its 1 m grid for every block, so one
//               block takes about 2 minutes; blocks run 8 at a time and are skipped when on disk.
//   2. horizon: EU-DEM 25 m sampled every 250 m (api.opentopodata.org, 100 points a request,
//               one request a second) over the mountains seen from the map, out to Skrzyczne,
//               Klimczok, Pilsko and Babia Góra, including the Slovak side the NMT does not cover.
//
//   3. sheets:  the same 25 m blocks as `fine`, taken here from the 1 m sheets of the open data
//               server (gugik-sheets.mjs): much faster when the WCS is busy. Only on request.
//               The mean of the middle 9 m of a cell comes closest to what the WCS gives (on a
//               block had both ways: mean 0.0 m, RMS 0.4 m, which is two surveys apart).
//
// Usage: node scripts/fetch-relief.mjs [sheets] [fine] [horizon] [landcover]   (all when no argument is given)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sheetsFor } from './gugik-sheets.mjs';
import { ROOT, gameToLatLon, gameToPL } from './lidar-common.mjs';
import { overpass } from './osm-common.mjs';

export const RELIEF_DIR = join(ROOT, 'data-raw/relief');
mkdirSync(RELIEF_DIR, { recursive: true });

/** Streamed terrain tiles (src/world/worldBounds.json) plus a 300 m margin, game metres. */
const WB = JSON.parse(readFileSync(join(ROOT, 'src/world/worldBounds.json'), 'utf8')).terrainTile;
export const FINE_RECT = { minX: WB.minX - 300, maxX: WB.maxX + 300, minZ: WB.minZ - 300, maxZ: WB.maxZ + 300 };
/** Fine block size in PL-1992 metres and the cell the WCS resamples to. */
export const FINE_BLOCK = 1000;
export const FINE_CELL = 25;
/** Horizon grid, game metres. */
export const HORIZON = { minX: -22000, maxX: 28000, minZ: -24000, maxZ: 32000, step: 250 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = process.argv.slice(2);
const want = (k) => args.length === 0 || args.includes(k);

async function fetchRetry(url, kind, timeoutMs = 600_000) {
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'relief-bake/1.0' } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return kind === 'json' ? await res.json() : await res.text();
    } catch (err) {
      lastErr = err;
      await sleep(4000 * (attempt + 1));
    }
  }
  throw lastErr;
}

/** Parses the multipart/related WCS answer holding an Arc/Info ASCII grid. */
export function parseAaigrid(text) {
  const start = text.indexOf('ncols');
  if (start < 0) throw new Error(`no ASCII grid in answer: ${text.slice(0, 200)}`);
  const end = text.indexOf('--wcs', start);
  const tokens = text.slice(start, end < 0 ? undefined : end).split(/\s+/).filter(Boolean);
  const hdr = {};
  let i = 0;
  while (i < tokens.length && /^[a-zA-Z_]+$/.test(tokens[i])) {
    hdr[tokens[i].toLowerCase()] = Number(tokens[i + 1]);
    i += 2;
  }
  const n = hdr.ncols * hdr.nrows;
  if (tokens.length - i < n) throw new Error(`short grid: ${tokens.length - i} of ${n}`);
  const data = new Float32Array(n);
  for (let k = 0; k < n; k++) data[k] = Number(tokens[i + k]);
  return {
    header: { ncols: hdr.ncols, nrows: hdr.nrows, xll: hdr.xllcorner, yll: hdr.yllcorner, cell: hdr.cellsize, nodata: hdr.nodata_value ?? null },
    data,
  };
}

export function fineBlocks() {
  let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
  const { minX, maxX, minZ, maxZ } = FINE_RECT;
  for (const [x, z] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ]]) {
    const p = gameToPL(x, z);
    minE = Math.min(minE, p.E); maxE = Math.max(maxE, p.E);
    minN = Math.min(minN, p.N); maxN = Math.max(maxN, p.N);
  }
  const out = [];
  for (let E = Math.floor(minE / FINE_BLOCK) * FINE_BLOCK; E < maxE; E += FINE_BLOCK) {
    for (let N = Math.floor(minN / FINE_BLOCK) * FINE_BLOCK; N < maxN; N += FINE_BLOCK) out.push({ E, N });
  }
  return out;
}

async function fetchFine() {
  const blocks = fineBlocks();
  const todo = blocks.filter((b) => !existsSync(join(RELIEF_DIR, `nmt25_${b.E}_${b.N}.json`)));
  console.log(`fine: ${blocks.length} blocks of ${FINE_BLOCK} m, ${todo.length} to download`);
  const base = 'https://mapy.geoportal.gov.pl/wss/service/PZGIK/NMT/GRID1/WCS/DigitalTerrainModel';
  let done = 0;
  const worker = async () => {
    for (;;) {
      const b = todo.shift();
      if (!b) return;
      const t0 = Date.now();
      // The 1 m grid's cells are centred on whole metres + 0.5; with SCALEFACTOR the service
      // averages each 25 m cell (checked against the 1 m tiles in data-raw/lidar, see bake-relief).
      const url =
        `${base}?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=DTM_PL-EVRF2007-NH&FORMAT=image/x-aaigrid` +
        `&SUBSET=x(${b.E},${b.E + FINE_BLOCK})&SUBSET=y(${b.N},${b.N + FINE_BLOCK})&SCALEFACTOR=${1 / FINE_CELL}`;
      const { header, data } = parseAaigrid(await fetchRetry(url, 'text'));
      writeFileSync(join(RELIEF_DIR, `nmt25_${b.E}_${b.N}.json`), JSON.stringify({ ...header, heights: Array.from(data, (v) => Math.round(v * 100) / 100) }));
      done++;
      console.log(`  ${b.E}_${b.N}: ${header.ncols}x${header.nrows} cell ${header.cell} in ${((Date.now() - t0) / 1000).toFixed(0)} s (${done}/${blocks.length})`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

async function fetchSheets() {
  const todo = fineBlocks().filter((b) => !existsSync(join(RELIEF_DIR, `nmt25_${b.E}_${b.N}.json`)));
  console.log(`sheets: ${todo.length} blocks to make`);
  if (!todo.length) return;
  const span = (k) => [Math.min(...todo.map((b) => b[k])), Math.max(...todo.map((b) => b[k])) + FINE_BLOCK];
  const touches = (s) => todo.some((b) => s.maxE > b.E && s.minE < b.E + FINE_BLOCK && s.maxN > b.N && s.minN < b.N + FINE_BLOCK);
  const sheets = await sheetsFor('NMT', ...span('E'), ...span('N'), { only: touches });
  const n = FINE_BLOCK / FINE_CELL;
  for (const b of todo) {
    const heights = [];
    let empty = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const v = sheets.mean(b.E + c * FINE_CELL + 8, b.N + FINE_BLOCK - (r + 1) * FINE_CELL + 8, 9);
        if (!Number.isFinite(v)) empty++;
        heights.push(Number.isFinite(v) ? Math.round(v * 100) / 100 : -9999);
      }
    }
    writeFileSync(join(RELIEF_DIR, `nmt25_${b.E}_${b.N}.json`), JSON.stringify({ ncols: n, nrows: n, xll: b.E, yll: b.N, cell: FINE_CELL, nodata: -9999, source: 'sheets', heights }));
    if (empty) console.log(`  ${b.E}_${b.N}: ${empty} of ${n * n} cells without data`);
  }
}

async function fetchHorizon() {
  const file = join(RELIEF_DIR, 'horizon-eudem-250.json');
  const { minX, maxX, minZ, maxZ, step } = HORIZON;
  const cols = Math.round((maxX - minX) / step) + 1;
  const rows = Math.round((maxZ - minZ) / step) + 1;
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const heights = prev && prev.cols === cols && prev.rows === rows ? prev.heights : new Array(cols * rows).fill(null);
  const missing = [];
  for (let i = 0; i < heights.length; i++) if (heights[i] === null) missing.push(i);
  console.log(`horizon: ${cols}x${rows} at ${step} m, ${missing.length} points to fetch`);
  for (let k = 0; k < missing.length; k += 100) {
    const batch = missing.slice(k, k + 100);
    const loc = batch
      .map((i) => {
        const [lat, lon] = gameToLatLon(minX + (i % cols) * step, minZ + Math.floor(i / cols) * step);
        return `${lat.toFixed(6)},${lon.toFixed(6)}`;
      })
      .join('|');
    const json = await fetchRetry(`https://api.opentopodata.org/v1/eudem25m?locations=${loc}&interpolation=bilinear`, 'json', 60_000);
    if (json.status !== 'OK') throw new Error(`OpenTopoData: ${json.error ?? json.status}`);
    json.results.forEach((r, j) => (heights[batch[j]] = r.elevation ?? -9999));
    if ((k / 100) % 25 === 0 || k + 100 >= missing.length) {
      writeFileSync(file, JSON.stringify({ ...HORIZON, cols, rows, heights }));
      console.log(`  ${Math.min(k + 100, missing.length)}/${missing.length}`);
    }
    await sleep(1050);
  }
  writeFileSync(file, JSON.stringify({ ...HORIZON, cols, rows, heights }));
}

async function fetchLandcover() {
  // The first extract covered -5300..5450; what lies east or west of it is in its own file, so
  // the earlier extracts (and the land cover of the map they made) stay as they were. bake-relief.mjs reads all.
  await fetchLandcoverRect('osm-landcover.json', { ...FINE_RECT, minX: -5300, maxX: 5450 }, true);
  await fetchLandcoverRect('osm-landcover-east.json', { ...FINE_RECT, minX: 5000 }, false);
  await fetchLandcoverRect('osm-landcover-west.json', { ...FINE_RECT, maxX: -5000 }, false);
  // Extend the cached central/western extracts south and west along the Zimnik valley.
  await fetchLandcoverRect('osm-landcover-skrzyczne.json', { ...FINE_RECT, minZ: 200, maxX: 0 }, false);
}

async function fetchLandcoverRect(name, rect, woods) {
  const file = join(RELIEF_DIR, name);
  if (existsSync(file)) return console.log(`${name}: on disk`);
  const bbox = (r) => {
    const [lat0, lon0] = gameToLatLon(r.minX, r.maxZ);
    const [lat1, lon1] = gameToLatLon(r.maxX, r.minZ);
    return `${lat0.toFixed(5)},${lon0.toFixed(5)},${lat1.toFixed(5)},${lon1.toFixed(5)}`;
  };
  const wide = bbox(HORIZON);
  const fine = bbox(rect);
  const query = `[out:json][timeout:600][maxsize:1073741824];
(
  ${woods ? `way["landuse"="forest"](${wide}); relation["landuse"="forest"](${wide});
  way["natural"="wood"](${wide}); relation["natural"="wood"](${wide});` : ''}
  way["landuse"~"^(farmland|meadow|grass|orchard|allotments|farmyard)$"](${fine});
  relation["landuse"~"^(farmland|meadow|grass|orchard)$"](${fine});
  way["natural"~"^(grassland|heath|scrub)$"](${fine});
  way["landuse"~"^(residential|commercial|industrial|retail)$"](${fine});
);
out geom;`;
  const text = JSON.stringify(await overpass(query));
  writeFileSync(file, text);
  console.log(`${name}: ${(text.length / 1e6).toFixed(1)} MB`);
}

if (process.argv[1] && process.argv[1].endsWith('fetch-relief.mjs')) {
  const jobs = [];
  if (want('horizon')) jobs.push(fetchHorizon());
  if (args.includes('sheets')) await fetchSheets();
  if (want('fine')) jobs.push(fetchFine());
  if (want('landcover')) jobs.push(fetchLandcover());
  await Promise.all(jobs);
  console.log('fetch-relief: done');
}
