// Downloads GUGiK open LiDAR (NMT terrain + NMPT surface, 1 m) and the RGB orthophoto (0.5 m)
// for the Zarzecze core, and with --basin also for every 500 m tile of the lake basin that has
// streamed buildings, into data-raw/lidar/ (gitignored). bake-lidar.mjs turns them into the
// compact data the game ships. Re-running skips tiles already on disk. --basin also takes every
// tile within CORRIDOR_REACH of the added corridors' routes (lakeBasinMeta.json), houses or not.
//
//   node scripts/fetch-lidar.mjs            # Zarzecze core (TERRAIN_SIZE area)
//   node scripts/fetch-lidar.mjs --basin    # + tiles with basin buildings (public/chunks)
//   node scripts/fetch-lidar.mjs --corridors  # + only the added corridors and their buildings
//   ... --sheets   # heights cut from whole open data sheets (gugik-sheets.mjs): a few GB, but
//                  # much faster than the WCS when that is busy
//
// Endpoints: see lidar-common.mjs. The WCS is slow (~20–40 s per 500 m tile), so requests run
// four at a time (LIDAR_CONCURRENCY) with retries.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sheetsFor } from './gugik-sheets.mjs';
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
      const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'lidar-bake/1.0' } });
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

function basinTiles(addedOnly) {
  const seen = new Map();
  const dir = join(ROOT, 'public/chunks');
  for (const f of readdirSync(dir)) {
    if (!/^c_-?\d+_-?\d+\.json$/.test(f)) continue;
    const c = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const b of c.buildings ?? []) {
      if (addedOnly && !b.c) continue;
      for (const t of tilesForRect(b.x - 15, b.x + 15, b.z - 15, b.z + 15)) seen.set(tileKey(t), t);
    }
  }
  for (const t of corridorTiles()) seen.set(tileKey(t), t);
  return [...seen.values()];
}

/** Tiles along the roads to Góra Żar and Przełęcz Kocierska: the playable strip (150 m) and a margin. */
const CORRIDOR_REACH = 200;
function corridorTiles() {
  const seen = new Map();
  const meta = JSON.parse(readFileSync(join(ROOT, 'src/world/lakeBasinMeta.json'), 'utf8'));
  for (const c of meta.corridors ?? []) {
    for (const [x, z] of c.route) {
      for (const t of tilesForRect(x - CORRIDOR_REACH, x + CORRIDOR_REACH, z - CORRIDOR_REACH, z + CORRIDOR_REACH)) seen.set(tileKey(t), t);
    }
  }
  return [...seen.values()];
}

const tiles = new Map(tilesForRect(...CORE_RECT).map((t) => [tileKey(t), t]));
const corridorsOnly = process.argv.includes('--corridors');
if (process.argv.includes('--basin') || corridorsOnly) for (const t of basinTiles(corridorsOnly)) tiles.set(tileKey(t), t);

async function cutFromSheets(kind, model) {
  const todo = [...tiles.values()].filter((t) => !existsSync(join(RAW_DIR, `${kind}_${tileKey(t)}.f32`)));
  if (!todo.length) return;
  const touches = (s) => todo.some((t) => s.maxE > t.E && s.minE < t.E + TILE && s.maxN > t.N && s.minN < t.N + TILE);
  const lo = (k) => Math.min(...todo.map((t) => t[k]));
  const hi = (k) => Math.max(...todo.map((t) => t[k])) + TILE;
  const sheets = await sheetsFor(model, lo('E'), hi('E'), lo('N'), hi('N'), { only: touches });
  for (const t of todo) {
    const data = new Float32Array(TILE * TILE);
    let empty = 0;
    for (let r = 0; r < TILE; r++) {
      for (let c = 0; c < TILE; c++) {
        const v = sheets.mean(t.E + c, t.N + TILE - 1 - r, 1);
        if (!Number.isFinite(v)) empty++;
        data[r * TILE + c] = Number.isFinite(v) ? Math.round(v * 100) / 100 : -9999;
      }
    }
    writeFileSync(join(RAW_DIR, `${kind}_${tileKey(t)}.json`), JSON.stringify({ ncols: TILE, nrows: TILE, xll: t.E, yll: t.N, cell: 1, nodata: -9999, source: 'sheets' }));
    writeFileSync(join(RAW_DIR, `${kind}_${tileKey(t)}.f32`), Buffer.from(data.buffer));
    console.log(`${kind} ${tileKey(t)} from sheets${empty ? `, ${empty} cells without data` : ''}`);
  }
}

const jobs = [];
const fromSheets = process.argv.includes('--sheets');
for (const t of tiles.values()) {
  jobs.push(['orto', t]);
  if (!fromSheets) jobs.push(['dtm', t], ['dsm', t]);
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
const sheetJob = fromSheets ? cutFromSheets('dsm', 'NMPT').then(() => cutFromSheets('dtm', 'NMT')) : null;
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
await sheetJob;
console.log(`done: ${done} ok, ${failed} failed`);
if (failed) process.exitCode = 1;
