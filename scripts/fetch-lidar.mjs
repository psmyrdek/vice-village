// Downloads GUGiK open LiDAR (NMT terrain + NMPT surface, 1 m) and the RGB orthophoto (0.5 m)
// for the Zarzecze core, and with --basin also for every 500 m tile of the lake basin that has
// streamed buildings, into data-raw/lidar/ (gitignored). bake-lidar.mjs turns them into the
// compact data the game ships. Re-running skips tiles already on disk.
//
//   node scripts/fetch-lidar.mjs            # Zarzecze core (TERRAIN_SIZE area)
//   node scripts/fetch-lidar.mjs --basin    # + tiles with basin buildings (public/chunks)
//
// Endpoints: see lidar-common.mjs. The WCS is slow (~20–40 s per 500 m tile), so requests run
// four at a time (LIDAR_CONCURRENCY) with retries.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_DIR, ROOT, TILE, tileKey, tilesForRect } from './lidar-common.mjs';

const WSS = 'https://mapy.geoportal.gov.pl/wss/service/PZGIK';
const DSM_URL = `${WSS}/NMPT/GRID1/WCS/DigitalSurfaceModel`;
const DTM_URL = `${WSS}/NMT/GRID1/WCS/DigitalTerrainModel`;
const ORTO_URL = `${WSS}/ORTO/WMS/HighResolution`;

/** Core: TERRAIN_SIZE (2400 m) plus a margin for footprints and crowns on its edge. */
export const CORE_RECT = [-1260, 1260, -1260, 1260];

mkdirSync(RAW_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wcsUrl(base, coverage, t, scale) {
  const q = new URLSearchParams({
    SERVICE: 'WCS',
    VERSION: '2.0.1',
    REQUEST: 'GetCoverage',
    COVERAGEID: coverage,
    FORMAT: 'image/x-aaigrid',
  });
  let url = `${base}?${q}&SUBSET=x(${t.E},${t.E + TILE})&SUBSET=y(${t.N},${t.N + TILE})`;
  if (scale) url += `&SCALEFACTOR=${scale}`;
  return url;
}

/** Parses the multipart/related WCS answer holding an Arc/Info ASCII grid. */
function parseAaigrid(text) {
  const start = text.indexOf('ncols');
  if (start < 0) throw new Error(`no ASCII grid in answer: ${text.slice(0, 200)}`);
  const end = text.indexOf('--wcs', start);
  const body = text.slice(start, end < 0 ? undefined : end);
  const tokens = body.split(/\s+/).filter(Boolean);
  const hdr = {};
  let i = 0;
  while (i < tokens.length && /^[a-zA-Z_]+$/.test(tokens[i])) {
    hdr[tokens[i].toLowerCase()] = Number(tokens[i + 1]);
    i += 2;
  }
  const n = hdr.ncols * hdr.nrows;
  const data = new Float32Array(n);
  for (let k = 0; k < n; k++) data[k] = Number(tokens[i + k]);
  if (tokens.length - i < n) throw new Error(`short grid: ${tokens.length - i} of ${n}`);
  return {
    header: {
      ncols: hdr.ncols,
      nrows: hdr.nrows,
      xll: hdr.xllcorner,
      yll: hdr.yllcorner,
      cell: hdr.cellsize,
      nodata: hdr.nodata_value ?? null,
    },
    data,
  };
}

async function fetchRetry(url, kind) {
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 240_000);
      const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'vice-village-bake/1.0' } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return kind === 'text' ? await res.text() : Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastErr = err;
      await sleep(3000 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function fetchGrid(kind, t) {
  const bin = join(RAW_DIR, `${kind}_${tileKey(t)}.f32`);
  if (existsSync(bin)) return 'cached';
  const url =
    kind === 'dsm'
      ? wcsUrl(DSM_URL, 'DSM_PL-EVRF2007-NH', t, 0.5) // native 0.5 m → 1 m
      : wcsUrl(DTM_URL, 'DTM_PL-EVRF2007-NH', t, 0);
  const { header, data } = parseAaigrid(await fetchRetry(url, 'text'));
  writeFileSync(join(RAW_DIR, `${kind}_${tileKey(t)}.json`), JSON.stringify(header));
  writeFileSync(bin, Buffer.from(data.buffer));
  return `${header.ncols}x${header.nrows}`;
}

async function fetchOrto(t) {
  const file = join(RAW_DIR, `orto_${tileKey(t)}.jpg`);
  if (existsSync(file)) return 'cached';
  const q = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetMap',
    LAYERS: 'Raster',
    STYLES: '',
    CRS: 'EPSG:2180',
    BBOX: `${t.N},${t.E},${t.N + TILE},${t.E + TILE}`, // EPSG:2180 axis order: N, E
    WIDTH: '1000',
    HEIGHT: '1000',
    FORMAT: 'image/jpeg',
  });
  const buf = await fetchRetry(`${ORTO_URL}?${q}`, 'bin');
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error(`not a JPEG: ${buf.subarray(0, 120).toString()}`);
  writeFileSync(file, buf);
  return `${(buf.length / 1024).toFixed(0)} KB`;
}

function basinTiles() {
  const seen = new Map();
  const dir = join(ROOT, 'public/chunks');
  for (const f of readdirSync(dir)) {
    if (!/^c_-?\d+_-?\d+\.json$/.test(f)) continue;
    const c = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const b of c.buildings ?? []) {
      for (const t of tilesForRect(b.x - 15, b.x + 15, b.z - 15, b.z + 15)) seen.set(tileKey(t), t);
    }
  }
  return [...seen.values()];
}

const tiles = new Map(tilesForRect(...CORE_RECT).map((t) => [tileKey(t), t]));
if (process.argv.includes('--basin')) for (const t of basinTiles()) tiles.set(tileKey(t), t);

const jobs = [];
for (const t of tiles.values()) {
  jobs.push(['orto', t], ['dtm', t], ['dsm', t]);
}
if (process.env.LIDAR_REVERSE) jobs.reverse(); // a second process can work from the other end
console.log(`${tiles.size} tiles of ${TILE} m, ${jobs.length} requests → ${RAW_DIR}`);

let done = 0;
let failed = 0;
async function worker() {
  while (jobs.length) {
    const [kind, t] = jobs.shift();
    try {
      const r = kind === 'orto' ? await fetchOrto(t) : await fetchGrid(kind, t);
      done++;
      if (r !== 'cached') console.log(`[${done}/${done + jobs.length}] ${kind} ${tileKey(t)} ${r}`);
    } catch (err) {
      failed++;
      console.error(`FAILED ${kind} ${tileKey(t)}: ${err.message}`);
    }
  }
}
const CONCURRENCY = Number(process.env.LIDAR_CONCURRENCY ?? 4);
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(`done: ${done} ok, ${failed} failed`);
if (failed) process.exitCode = 1;
