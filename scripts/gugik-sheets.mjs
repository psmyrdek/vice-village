// GUGiK height models as ready-made sheets (1:5000, about 2.3 km, Arc/Info ASCII grids of 0.5 or
// 1 m) from the open data server. The WCS that fetch-relief.mjs and fetch-lidar.mjs cut their
// blocks from can take minutes a block when it is busy; the same model downloads as whole sheets
// in about a minute each. Sheets are kept in data-raw/sheets/ (gitignored, ~37 MB each at 1 m).
//
//   const s = await sheetsFor('NMT', minE, maxE, minN, maxN)  finds and downloads them
//   s.mean(E, N, size)  mean height of the size × size metre cell whose south-west corner is (E, N)
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lidar-common.mjs';

const DIR = join(ROOT, 'data-raw/sheets');
const WSS = 'https://mapy.geoportal.gov.pl/wss/service/PZGIK';
const KINDS = {
  NMT: { wfs: `${WSS}/NumerycznyModelTerenuEVRF2007/WFS/Skorowidze`, years: [2020, 2021, 2022, 2023, 2024, 2025] },
  NMPT: { wfs: `${WSS}/NumerycznyModelPokryciaTerenuEVRF2007/WFS/Skorowidze`, years: [2020, 2021, 2022, 2023, 2024, 2025] },
};
const UA = { 'User-Agent': 'lidar-bake/1.0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, timeoutMs) {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      last = err;
      await sleep(4000 * (attempt + 1));
    }
  }
  throw new Error(`${url}: ${last.message}`);
}

/** Every 0.5 or 1 m sheet touching the rectangle: the finest accuracy first, then the newest. */
async function index(kind, minE, maxE, minN, maxN) {
  const out = [];
  for (const year of KINDS[kind].years) {
    const url = `${KINDS[kind].wfs}?SERVICE=WFS&REQUEST=GetFeature&VERSION=2.0.0&TYPENAMES=gugik:Skorowidz${kind}${year}` +
      `&SRSNAME=urn:ogc:def:crs:EPSG::2180&BBOX=${minN},${minE},${maxN},${maxE},urn:ogc:def:crs:EPSG::2180`;
    for (const m of (await get(url, 120_000)).split('<wfs:member>').slice(1)) {
      const tag = (k) => new RegExp(`<gugik:${k}>([^<]*)<`).exec(m)?.[1] ?? '';
      const pos = /<gml:posList[^>]*>([^<]*)</.exec(m)?.[1].trim().split(/\s+/).map(Number);
      if (!pos || !/ARC\/INFO/.test(tag('format')) || tag('uklad_xy') !== 'PL-1992' || !(parseFloat(tag('char_przestrz')) <= 1)) continue;
      const N = pos.filter((_, i) => i % 2 === 0), E = pos.filter((_, i) => i % 2 === 1);
      const s = { url: tag('url_do_pobrania'), sheet: tag('godlo'), year, err: parseFloat(tag('blad_sr_wys')) || 1, minE: Math.min(...E), maxE: Math.max(...E), minN: Math.min(...N), maxN: Math.max(...N) };
      if (s.maxE > minE && s.minE < maxE && s.maxN > minN && s.minN < maxN) out.push(s);
    }
  }
  // Sheets accurate to 20 cm or better are equals: the newest of them shows the ground of today
  return out.sort((a, b) => Math.max(0.2, a.err) - Math.max(0.2, b.err) || b.year - a.year);
}

function parse(file) {
  const buf = readFileSync(file);
  let p = 0;
  const token = () => {
    while (buf[p] <= 32) p++;
    const a = p;
    while (buf[p] > 32) p++;
    return buf.toString('latin1', a, p);
  };
  const h = {};
  for (;;) {
    while (buf[p] <= 32) p++;
    if (buf[p] < 65) break;
    const k = token().toLowerCase();
    h[k] = Number(token());
  }
  const n = h.ncols * h.nrows;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = Number(token());
  const cell = h.cellsize;
  return { ncols: h.ncols, nrows: h.nrows, cell, nodata: h.nodata_value ?? -9999, data,
    // Centre of the south-west cell
    E0: h.xllcenter ?? h.xllcorner + cell / 2, N0: h.yllcenter ?? h.yllcorner + cell / 2 };
}

export async function sheetsFor(kind, minE, maxE, minN, maxN, { only } = {}) {
  mkdirSync(DIR, { recursive: true });
  const seen = new Set();
  // One file a sheet: the best of those issued for it
  const list = (await index(kind, minE, maxE, minN, maxN)).filter((s) => !seen.has(s.sheet) && seen.add(s.sheet) && (!only || only(s)));
  const fileOf = (s) => join(DIR, `${kind}_${s.sheet}_${s.year}.asc`);
  const todo = list.filter((s) => !existsSync(fileOf(s)));
  console.log(`${kind}: ${list.length} sheets, ${todo.length} to download`);
  await Promise.all(Array.from({ length: Number(process.env.SHEET_CONCURRENCY ?? 4) }, async () => {
    for (let s; (s = todo.shift()); ) {
      const t0 = Date.now();
      const text = await get(s.url, 900_000);
      writeFileSync(`${fileOf(s)}.part`, text);
      renameSync(`${fileOf(s)}.part`, fileOf(s));
      console.log(`  ${kind} ${s.sheet} (${s.year}, ±${s.err} m): ${(text.length / 1e6).toFixed(0)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
  }));
  const loaded = new Map();
  const load = (s) => {
    if (!loaded.has(s)) {
      if (loaded.size >= 12) loaded.delete(loaded.keys().next().value);
      loaded.set(s, parse(fileOf(s)));
    }
    return loaded.get(s);
  };
  /** Height at a point, bilinear between cell centres; NaN outside every sheet. */
  const at = (E, N) => {
    for (const s of list) {
      if (E < s.minE - 5 || E > s.maxE + 5 || N < s.minN - 5 || N > s.maxN + 5) continue;
      const g = load(s);
      const x = (E - g.E0) / g.cell, y = g.nrows - 1 - (N - g.N0) / g.cell;
      const c = Math.min(g.ncols - 2, Math.floor(x)), r = Math.min(g.nrows - 2, Math.floor(y));
      if (c < 0 || r < 0 || x > g.ncols - 1 || y > g.nrows - 1) continue;
      const i = r * g.ncols + c;
      const [a, b, d, e] = [g.data[i], g.data[i + 1], g.data[i + g.ncols], g.data[i + g.ncols + 1]];
      if (a <= -1000 || b <= -1000 || d <= -1000 || e <= -1000) continue;
      const tx = x - c, ty = y - r;
      return (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
    }
    return NaN;
  };
  const mean = (E, N, size) => {
    // Samples a metre apart at the middle of each metre; half a metre apart under 2 m
    const step = size >= 2 ? 1 : 0.5;
    let sum = 0, n = 0;
    for (let y = step / 2; y < size; y += step) for (let x = step / 2; x < size; x += step) {
      const v = at(E + x, N + y);
      if (Number.isFinite(v)) { sum += v; n++; }
    }
    return n >= 0.5 * (size / step) ** 2 ? sum / n : NaN;
  };
  return { list, at, mean };
}
