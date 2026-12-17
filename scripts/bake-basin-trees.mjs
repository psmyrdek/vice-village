// Real trees outside the Zarzecze core, from the same GUGiK LiDAR + orthophoto tiles and the same
// crown finder as the core (scripts/bake-lidar.mjs → zarzeczeTrees.json): a crown is a local
// maximum of NMPT − NMT over vegetation-coloured orthophoto pixels, outside building footprints,
// with its measured height and crown radius; conifers read dark in the spring imagery.
//
// The basin tiles on disk are the ones fetch-lidar.mjs --basin downloads: every 500 m tile with a
// streamed building in it, so this covers the villages, gardens, hedgerows and riverbanks of the
// basin and the corridor. Woods away from them come from the forest mask (ForestStreamer.ts).
//
// Writes public/forest/basin-trees.bin (little-endian): u32 tile count, then per tile
//   i16 cx, i16 cz, u32 n, 32 bytes `covered` (1 bit per 50 m cell of the 800 m tile, row-major),
//   n × [u16 x·2, u16 z·2 (metres from the tile's corner), u8 h·2, u8 crown·2, u8 conifer].
// `covered` marks the cells the LiDAR saw, where ForestStreamer uses these crowns and places no
// forest-mask trees of its own.
//
// Also writes data-raw/relief/canopy_<cx>_<cz>.json (canopy share per 12.5 m cell), which
// scripts/bake-relief.mjs folds into the land cover map: run this one first.
//
// Usage: node scripts/fetch-lidar.mjs --basin && node scripts/bake-basin-trees.mjs && node scripts/bake-relief.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { RAW_DIR, ROOT, TILE, fitAffine, tileKey } from './lidar-common.mjs';

const CHUNK = 800;
const CORE_HALF = 1200; // core trees come from zarzeczeTrees.json
const COVER_CELL = 50;
const OUT_DIR = join(ROOT, 'public/forest');
const RELIEF_DIR = join(ROOT, 'data-raw/relief');
mkdirSync(OUT_DIR, { recursive: true });

const ORTO_PX = 1000;
const tiles = new Map();
async function loadTile(E, N) {
  const k = tileKey({ E: Math.floor(E / TILE) * TILE, N: Math.floor(N / TILE) * TILE });
  if (tiles.has(k)) return tiles.get(k);
  const load = (kind) => {
    const bin = join(RAW_DIR, `${kind}_${k}.f32`);
    if (!existsSync(bin)) return null;
    const header = JSON.parse(readFileSync(join(RAW_DIR, `${kind}_${k}.json`), 'utf8'));
    const buf = readFileSync(bin);
    return { header, data: new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4) };
  };
  const dsm = load('dsm');
  const dtm = load('dtm');
  let orto = null;
  const jpg = join(RAW_DIR, `orto_${k}.jpg`);
  if (dsm && dtm && existsSync(jpg)) {
    const { data, info } = await sharp(jpg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width === ORTO_PX && info.height === ORTO_PX) orto = data;
  }
  const [tE, tN] = k.split('_').map(Number);
  const t = dsm && dtm && orto ? { E: tE, N: tN, dsm, dtm, orto } : null;
  tiles.set(k, t);
  if (tiles.size > 200) tiles.delete(tiles.keys().next().value);
  return t;
}
function gridAt(t, kind, E, N) {
  const g = t[kind];
  const { ncols, nrows, xll, yll, cell } = g.header;
  const c = Math.max(0, Math.min(ncols - 1, Math.floor((E - xll) / cell)));
  const r = Math.max(0, Math.min(nrows - 1, Math.floor((yll + nrows * cell - N) / cell)));
  const v = g.data[r * ncols + c];
  return v < -1000 ? NaN : v;
}
function rgbAt(t, E, N, out) {
  const col = Math.min(ORTO_PX - 1, Math.max(0, Math.floor((E - t.E) * 2)));
  const row = Math.min(ORTO_PX - 1, Math.max(0, Math.floor((t.N + TILE - N) * 2)));
  const i = (row * ORTO_PX + col) * 3;
  out[0] = t.orto[i];
  out[1] = t.orto[i + 1];
  out[2] = t.orto[i + 2];
}
function isGreen(r, g, b) {
  const s = r + g + b + 1;
  const exg = (2 * g - r - b) / s;
  if (exg > 0.04) return true;
  return s < 200 && g >= r && g + 4 >= b;
}

// Which 800 m game tiles have LiDAR: every raw tile's centre, mapped to the game frame
const have = [];
for (const f of readdirSync(RAW_DIR)) {
  const m = /^dsm_(\d+)_(\d+)\.f32$/.exec(f);
  if (m && existsSync(join(RAW_DIR, `dtm_${m[1]}_${m[2]}.f32`)) && existsSync(join(RAW_DIR, `orto_${m[1]}_${m[2]}.jpg`))) have.push([+m[1], +m[2]]);
}
// Game → PL affine over the whole basin is ~7 m off at its corners; fit one per game tile instead
const wanted = new Set();
{
  const wb = JSON.parse(readFileSync(join(ROOT, 'src/world/worldBounds.json'), 'utf8')).terrainTile;
  const coarse = fitAffine(wb.minX - 100, wb.maxX + 100, wb.minZ - 100, wb.maxZ + 100);
  // Invert the coarse affine to find candidate tiles, then refine per tile below
  const [a, b, c] = coarse.e;
  const [d, e, f] = coarse.n;
  const det = a * e - b * d;
  for (const [E0, N0] of have) {
    const E = E0 + 250 - c, N = N0 + 250 - f;
    const x = (e * E - b * N) / det;
    const z = (-d * E + a * N) / det;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) wanted.add(`${Math.floor(x / CHUNK) + dx}_${Math.floor(z / CHUNK) + dz}`);
  }
}

// Building footprints (core and streamed chunks): no crown inside one
const buildings = [...(JSON.parse(readFileSync(join(ROOT, 'src/world/osmZarzecze.json'), 'utf8')).buildings ?? [])];
for (const f of readdirSync(join(ROOT, 'public/chunks'))) {
  if (/^c_-?\d+_-?\d+\.json$/.test(f)) buildings.push(...(JSON.parse(readFileSync(join(ROOT, 'public/chunks', f), 'utf8')).buildings ?? []));
}

const G = CHUNK;
const outTiles = {};
const outCovered = {};
let total = 0;
for (const key of [...wanted].sort()) {
  const [cx, cz] = key.split('_').map(Number);
  const x0 = cx * CHUNK;
  const z0 = cz * CHUNK;
  const aff = fitAffine(x0, x0 + CHUNK, z0, z0 + CHUNK);
  const ndsm = new Float32Array(G * G);
  const rgb = new Uint8Array(G * G * 3);
  const has = new Uint8Array(G * G);
  const px = [0, 0, 0];
  let any = 0;
  for (let row = 0; row < G; row++) {
    for (let col = 0; col < G; col++) {
      const [E, N] = aff.map(x0 + col + 0.5, z0 + row + 0.5);
      const t = await loadTile(E, N);
      if (!t) continue;
      const s = gridAt(t, 'dsm', E, N);
      const d = gridAt(t, 'dtm', E, N);
      if (!Number.isFinite(s) || !Number.isFinite(d)) continue;
      const i = row * G + col;
      ndsm[i] = Math.max(0, s - d);
      rgbAt(t, E, N, px);
      rgb[i * 3] = px[0];
      rgb[i * 3 + 1] = px[1];
      rgb[i * 3 + 2] = px[2];
      has[i] = 1;
      any++;
    }
  }
  if (any < G * G * 0.02) continue;

  // Footprints
  const foot = new Uint8Array(G * G);
  for (const b of buildings) {
    if (b.x < x0 - 60 || b.x > x0 + CHUNK + 60 || b.z < z0 - 60 || b.z > z0 + CHUNK + 60) continue;
    const cos = Math.cos(b.rot), sin = Math.sin(b.rot);
    const hu = b.w / 2 + 1, hv = b.d / 2 + 1;
    const R = Math.hypot(hu, hv);
    for (let row = Math.max(0, Math.floor(b.z - R - z0)); row <= Math.min(G - 1, Math.ceil(b.z + R - z0)); row++) {
      for (let col = Math.max(0, Math.floor(b.x - R - x0)); col <= Math.min(G - 1, Math.ceil(b.x + R - x0)); col++) {
        const dx = x0 + col + 0.5 - b.x;
        const dz = z0 + row + 0.5 - b.z;
        if (Math.abs(dx * cos + dz * sin) <= hu && Math.abs(-dx * sin + dz * cos) <= hv) foot[row * G + col] = 1;
      }
    }
  }

  // Canopy share per 12.5 m cell (64 × 64 per tile) for the land cover map (bake-relief.mjs):
  // woodland where the LiDAR sees it, like the core's map, not only where OSM draws a forest
  {
    const LC = 12.5;
    const m = CHUNK / LC;
    const canopy = new Uint8Array(m * m);
    const seen = new Uint8Array(m * m);
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) {
        let n = 0, v = 0;
        for (let rr = Math.floor(r * LC); rr < Math.floor((r + 1) * LC); rr++) {
          for (let cc = Math.floor(c * LC); cc < Math.floor((c + 1) * LC); cc++) {
            const i = rr * G + cc;
            if (!has[i]) continue;
            n++;
            if (!foot[i] && ndsm[i] >= 3 && isGreen(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])) v++;
          }
        }
        seen[r * m + c] = Math.round((n / (LC * LC)) * 255);
        canopy[r * m + c] = n ? Math.round((v / n) * 255) : 0;
      }
    }
    writeFileSync(join(RELIEF_DIR, `canopy_${key}.json`), JSON.stringify({ x0, z0, cell: LC, n: m, canopy: Buffer.from(canopy).toString('base64'), seen: Buffer.from(seen).toString('base64') }));
  }

  // Crown finder (as bake-lidar.mjs bakeTrees)
  const veg = new Uint8Array(G * G);
  for (let i = 0; i < G * G; i++) {
    if (!has[i] || foot[i] || ndsm[i] < 2.5) continue;
    if (isGreen(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])) veg[i] = 1;
  }
  const sm = new Float32Array(G * G);
  for (let row = 1; row < G - 1; row++) {
    for (let col = 1; col < G - 1; col++) {
      const i = row * G + col;
      if (!veg[i]) continue;
      let acc = 0, w = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const j = i + dr * G + dc;
          const k = dr === 0 && dc === 0 ? 4 : dr === 0 || dc === 0 ? 2 : 1;
          if (veg[j]) { acc += ndsm[j] * k; w += k; }
        }
      }
      sm[i] = acc / w;
    }
  }
  const found = [];
  for (let row = 5; row < G - 5; row++) {
    for (let col = 5; col < G - 5; col++) {
      const i = row * G + col;
      const h = sm[i];
      if (!veg[i] || h < 5) continue;
      const win = Math.max(2, Math.min(5, Math.round(1.5 + 0.11 * h)));
      let isMax = true;
      for (let dr = -win; dr <= win && isMax; dr++) {
        for (let dc = -win; dc <= win; dc++) {
          if (dr * dr + dc * dc > win * win || (dr === 0 && dc === 0)) continue;
          const j = i + dr * G + dc;
          if (sm[j] > h || (sm[j] === h && j < i)) { isMax = false; break; }
        }
      }
      if (!isMax) continue;
      let sumR = 0;
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        const dx = Math.cos(a), dz = Math.sin(a);
        let d = 0.5;
        for (; d < 9; d += 0.5) {
          const c = Math.round(col + dx * d), rr = Math.round(row + dz * d);
          if (c < 0 || rr < 0 || c >= G || rr >= G) break;
          const j = rr * G + c;
          if (!veg[j] || sm[j] < h * 0.55 || sm[j] > h + 0.3) break;
        }
        sumR += d;
      }
      const crown = Math.max(1.0, sumR / 8);
      let lum = 0, n = 0;
      const cr = Math.max(1, Math.round(crown * 0.5));
      for (let dr = -cr; dr <= cr; dr++) {
        for (let dc = -cr; dc <= cr; dc++) {
          const j = (row + dr) * G + col + dc;
          lum += rgb[j * 3] * 0.3 + rgb[j * 3 + 1] * 0.59 + rgb[j * 3 + 2] * 0.11;
          n++;
        }
      }
      const x = x0 + col + 0.5;
      const z = z0 + row + 0.5;
      if (Math.abs(x) < CORE_HALF && Math.abs(z) < CORE_HALF) continue;
      found.push({ x, z, h, crown, lum: lum / n });
    }
  }
  // Thin like the core: crowns not overlapping a taller one
  const kept = [];
  const grid = new Map();
  for (const t of found.sort((a, b) => b.h - a.h)) {
    const gx = Math.floor(t.x / 10), gz = Math.floor(t.z / 10);
    let clash = false;
    for (let dx = -1; dx <= 1 && !clash; dx++) {
      for (let dz = -1; dz <= 1 && !clash; dz++) {
        for (const o of grid.get(`${gx + dx},${gz + dz}`) ?? []) {
          if (Math.hypot(t.x - o.x, t.z - o.z) < 0.9 * (Math.max(2.5, t.crown) + Math.max(2.5, o.crown))) { clash = true; break; }
        }
      }
    }
    if (clash) continue;
    kept.push(t);
    const k = `${gx},${gz}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(t);
  }
  // Coverage bitmap: a 50 m cell counts when the LiDAR saw at least 90 % of it
  const n = CHUNK / COVER_CELL;
  const bits = new Uint8Array(Math.ceil((n * n) / 8));
  let covered = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let seen = 0;
      for (let rr = r * COVER_CELL; rr < (r + 1) * COVER_CELL; rr += 5) for (let cc = c * COVER_CELL; cc < (c + 1) * COVER_CELL; cc += 5) seen += has[rr * G + cc];
      if (seen >= 0.9 * (COVER_CELL / 5) ** 2) {
        bits[(r * n + c) >> 3] |= 1 << ((r * n + c) & 7);
        covered++;
      }
    }
  }
  if (!covered) continue;
  outTiles[key] = kept.map((t) => [Math.round(t.x * 2) / 2, Math.round(t.z * 2) / 2, t.lum < 62 && t.h > 6 ? 1 : 0, Math.round(t.h * 2) / 2, Math.round(t.crown * 2) / 2]);
  outCovered[key] = Buffer.from(bits).toString('base64');
  total += kept.length;
  console.log(`  ${key}: ${kept.length} crowns, ${covered}/${n * n} cells covered`);
}
const parts = [];
const head = Buffer.alloc(4);
head.writeUInt32LE(Object.keys(outTiles).length);
parts.push(head);
for (const [key, list] of Object.entries(outTiles)) {
  const [cx, cz] = key.split('_').map(Number);
  const h = Buffer.alloc(8);
  h.writeInt16LE(cx, 0);
  h.writeInt16LE(cz, 2);
  h.writeUInt32LE(list.length, 4);
  parts.push(h, Buffer.from(outCovered[key], 'base64'));
  const b = Buffer.alloc(list.length * 7);
  list.forEach(([x, z, conifer, th, crown], i) => {
    b.writeUInt16LE(Math.round((x - cx * CHUNK) * 2), i * 7);
    b.writeUInt16LE(Math.round((z - cz * CHUNK) * 2), i * 7 + 2);
    b.writeUInt8(Math.min(255, Math.round(th * 2)), i * 7 + 4);
    b.writeUInt8(Math.min(255, Math.round(crown * 2)), i * 7 + 5);
    b.writeUInt8(conifer, i * 7 + 6);
  });
  parts.push(b);
}
const bin = Buffer.concat(parts);
writeFileSync(join(OUT_DIR, 'basin-trees.bin'), bin);
console.log(`basin-trees.bin: ${total} trees in ${Object.keys(outTiles).length} tiles, ${(bin.length / 1024).toFixed(0)} KB`);
