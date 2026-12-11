// Bakes the raw GUGiK LiDAR + orthophoto tiles from fetch-lidar.mjs (data-raw/lidar/) into the
// compact data the game ships:
//
//   1. Buildings: every OSM footprint (Zarzecze core in src/world/osmZarzecze.json and the basin
//      buildings in public/chunks/c_*.json) gets `l: [eaveH, roofH, form, ridgeAxis, roofRGB]`
//      measured from the normalised surface model (NMPT − NMT) inside the footprint, and the roof
//      colour from the orthophoto. form: 0 flat, 1 gable, 2 hip; ridgeAxis: 0 along the footprint's
//      `w` side, 1 along `d`. Footprints LiDAR does not confirm (no raised surface there) get no `l`
//      and keep the procedural fallback.
//   2. Trees: src/world/zarzeczeTrees.json = [x, z, conifer, height, crownRadius] for every crown
//      found as a local maximum of NMPT − NMT outside building footprints, where the orthophoto is
//      vegetation-coloured (Zarzecze core).
//   3. Ground: public/textures/zarzecze-landcover.png (R field, G woodland, B built-up) and
//      zarzecze-tint.png (meadow colour, 128 = neutral) over the TERRAIN_SIZE area.
//
// Usage: node scripts/fetch-lidar.mjs [--basin] && node scripts/bake-lidar.mjs
// Re-run after scripts/fetch-osm.mjs or fetch-basin-osm.mjs (they rewrite the footprints).
// Needs `sharp` (installed with @gltf-transform/functions) to decode the orthophoto JPEGs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { RAW_DIR, ROOT, TILE, fitAffine, gameToPL, tileKey } from './lidar-common.mjs';

const OSM_PATH = join(ROOT, 'src/world/osmZarzecze.json');
const CHUNK_DIR = join(ROOT, 'public/chunks');
const TREES_PATH = join(ROOT, 'src/world/zarzeczeTrees.json');
const LC_PATH = join(ROOT, 'public/textures/zarzecze-landcover.png');
const TINT_PATH = join(ROOT, 'public/textures/zarzecze-tint.png');

const TERRAIN_HALF = 1200; // TERRAIN_SIZE / 2 in mapData.ts
const LC_RES = 1024;
const TINT_RES = 256; // the tint is blurred over ~18 m: finer texels would only add PNG bytes

// ---------------------------------------------------------------------------
// Tile store (lazy, LRU) over the raw downloads
// ---------------------------------------------------------------------------

const ORTO_PX = 1000; // 0.5 m per pixel over a 500 m tile

class TileStore {
  constructor(maxTiles = 60) {
    this.max = maxTiles;
    this.cache = new Map();
  }

  async prefetch(E, N) {
    const k = tileKey({ E: Math.floor(E / TILE) * TILE, N: Math.floor(N / TILE) * TILE });
    if (this.cache.has(k)) return;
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
    if (existsSync(jpg)) {
      const { data, info } = await sharp(jpg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.width === ORTO_PX && info.height === ORTO_PX) orto = data;
    }
    const [tE, tN] = k.split('_').map(Number);
    this.cache.set(k, { E: tE, N: tN, dsm, dtm, orto });
    if (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value);
  }

  tile(E, N) {
    return this.cache.get(`${Math.floor(E / TILE) * TILE}_${Math.floor(N / TILE) * TILE}`);
  }

  /** Bilinear sample of a 1 m grid; NaN where there is no data. */
  grid(kind, E, N) {
    const t = this.tile(E, N);
    const g = t?.[kind];
    if (!g) return NaN;
    const { ncols, nrows, xll, yll, cell } = g.header;
    const c = (E - xll) / cell - 0.5;
    const r = (yll + nrows * cell - N) / cell - 0.5;
    const c0 = Math.max(0, Math.min(ncols - 2, Math.floor(c)));
    const r0 = Math.max(0, Math.min(nrows - 2, Math.floor(r)));
    const fc = Math.max(0, Math.min(1, c - c0));
    const fr = Math.max(0, Math.min(1, r - r0));
    const i = r0 * ncols + c0;
    const d = g.data;
    const a = d[i], b = d[i + 1], cc = d[i + ncols], dd = d[i + ncols + 1];
    if (a < -1000 || b < -1000 || cc < -1000 || dd < -1000) return NaN;
    return (a * (1 - fc) + b * fc) * (1 - fr) + (cc * (1 - fc) + dd * fc) * fr;
  }

  ndsm(E, N) {
    return this.grid('dsm', E, N) - this.grid('dtm', E, N);
  }

  /** Nearest orthophoto pixel → [r, g, b] or null. */
  rgb(E, N, out) {
    const t = this.tile(E, N);
    if (!t?.orto) return null;
    const col = Math.min(ORTO_PX - 1, Math.max(0, Math.floor((E - t.E) * 2)));
    const row = Math.min(ORTO_PX - 1, Math.max(0, Math.floor((t.N + TILE - N) * 2)));
    const i = (row * ORTO_PX + col) * 3;
    out[0] = t.orto[i];
    out[1] = t.orto[i + 1];
    out[2] = t.orto[i + 2];
    return out;
  }
}

const store = new TileStore(80);

function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i];
}

/** Vegetation-coloured orthophoto pixel (spring imagery: leaves out, conifers dark green). */
function isGreen(r, g, b) {
  const s = r + g + b + 1;
  const exg = (2 * g - r - b) / s;
  if (exg > 0.04) return true;
  return s < 200 && g >= r && g + 4 >= b; // deep shade / dark conifer crowns
}

// ---------------------------------------------------------------------------
// 1. Buildings
// ---------------------------------------------------------------------------

/** Least-squares h = a − s·f over roof cells; returns slope and RMS residual. */
function fitRoof(cells, feature) {
  let n = 0, sf = 0, sh = 0, sff = 0, sfh = 0;
  for (const c of cells) {
    const f = feature(c);
    n++; sf += f; sh += c.h; sff += f * f; sfh += f * c.h;
  }
  const den = n * sff - sf * sf;
  if (n < 6 || Math.abs(den) < 1e-6) return { slope: 0, rms: Infinity };
  const slopeNeg = (n * sfh - sf * sh) / den; // dh/df
  const a = (sh - slopeNeg * sf) / n;
  let e = 0;
  for (const c of cells) {
    const r = c.h - (a + slopeNeg * feature(c));
    e += r * r;
  }
  return { slope: -slopeNeg, rms: Math.sqrt(e / n) };
}

const rgbTmp = [0, 0, 0];

/**
 * Measures one footprint. Frame: u along (cos rot, sin rot) — the longest polygon edge, as fitted
 * by fetch-osm.mjs / fetch-basin-osm.mjs — and v perpendicular, sizes w (along u) × d (along v).
 */
async function measureBuilding(b, rotSign = 1) {
  const rot = b.rot * rotSign;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const p0 = gameToPL(b.x, b.z);
  await store.prefetch(p0.E, p0.N);
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const p = gameToPL(b.x + dx * 30, b.z + dz * 30);
    await store.prefetch(p.E, p.N);
  }
  const step = 0.5;
  const hu = b.w / 2 - 0.5, hv = b.d / 2 - 0.5;
  if (hu < 1 || hv < 1) return null;
  const cells = [];
  let total = 0;
  const roofRgb = [[], [], []];
  let greenCount = 0;
  for (let u = -hu; u <= hu + 1e-6; u += step) {
    for (let v = -hv; v <= hv + 1e-6; v += step) {
      const x = b.x + u * cos - v * sin;
      const z = b.z + u * sin + v * cos;
      const p = gameToPL(x, z);
      const h = store.ndsm(p.E, p.N);
      if (!Number.isFinite(h)) continue;
      total++;
      if (h < 2.0) continue;
      const px = store.rgb(p.E, p.N, rgbTmp);
      const green = px ? isGreen(px[0], px[1], px[2]) && px[1] > px[0] + 6 : false;
      if (green) greenCount++;
      cells.push({ u, v, h, green });
      if (px && !green && Math.abs(u) < hu - 0.6 && Math.abs(v) < hv - 0.6) {
        roofRgb[0].push(px[0]); roofRgb[1].push(px[1]); roofRgb[2].push(px[2]);
      }
    }
  }
  if (total < 8) return { coverage: 0, l: null };
  const coverage = cells.length / total;
  // Not confirmed by the surface model (demolished, not built yet, or a mis-mapped outline)
  if (coverage < 0.45) return { coverage, l: null };
  // Mostly vegetation on top: a tree canopy over a small outline, not a roof we can measure
  if (greenCount > cells.length * 0.6) return { coverage, l: null };

  const roof = cells.filter((c) => !c.green);
  const hs = roof.map((c) => c.h).sort((a, b2) => a - b2);
  const top = percentile(hs, 0.95);
  const eave = percentile(hs, 0.1);
  const med = percentile(hs, 0.5);

  const long = b.w >= b.d;
  const hipInset = Math.abs(b.w - b.d) / 2;
  // The footprint centre is the outline's vertex centroid, so the real ridge may sit off-centre:
  // search the ridge offset too
  const bestOver = (offsets, mk) => {
    let best = { slope: 0, rms: Infinity };
    for (const o of offsets) {
      const f = fitRoof(roof, mk(o));
      if (f.rms < best.rms) best = f;
    }
    return best;
  };
  const range = (half) => {
    const out = [];
    for (let o = -half * 0.45; o <= half * 0.45 + 1e-6; o += 0.5) out.push(o);
    return out.length ? out : [0];
  };
  const offU = range(hu), offV = range(hv);
  const fits = {
    gableU: bestOver(offV, (o) => (c) => Math.abs(c.v - o)),
    gableV: bestOver(offU, (o) => (c) => Math.abs(c.u - o)),
    hip: bestOver(long ? offV : offU, (o) => long
      ? (c) => Math.max(Math.abs(c.v - o), Math.abs(c.u) - hipInset)
      : (c) => Math.max(Math.abs(c.u - o), Math.abs(c.v) - hipInset)),
  };
  let flatRms = 0;
  for (const h of hs) flatRms += (h - med) * (h - med);
  flatRms = Math.sqrt(flatRms / hs.length);

  let form = 0; // flat
  let ridgeAxis = 0;
  const spread = top - eave;
  const best = Math.min(fits.gableU.rms, fits.gableV.rms);
  const pitched = spread >= 0.9 && Math.min(best, fits.hip.rms) < flatRms * 0.85;
  if (pitched) {
    if (fits.hip.rms < best * 0.9 && fits.hip.slope > 0.15) {
      form = 2;
      ridgeAxis = long ? 0 : 1;
    } else if (fits.gableU.rms <= fits.gableV.rms && fits.gableU.slope > 0.15) {
      form = 1;
      ridgeAxis = 0;
    } else if (fits.gableV.slope > 0.15) {
      form = 1;
      ridgeAxis = 1;
    }
  }
  let eaveH, roofH;
  if (form === 0) {
    eaveH = med;
    roofH = 0;
  } else {
    eaveH = eave;
    roofH = Math.max(1.0, Math.min(9, spread));
  }
  eaveH = Math.max(2.2, Math.min(40, eaveH));

  let rgb = -1;
  if (roofRgb[0].length >= 4) {
    const m = roofRgb.map((a) => percentile(a.sort((x, y) => x - y), 0.5));
    rgb = (m[0] << 16) | (m[1] << 8) | m[2];
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  return { coverage, l: [r1(eaveH), r1(roofH), form, ridgeAxis, rgb] };
}

async function bakeBuildings(list, label, rotSign) {
  let measured = 0;
  const forms = [0, 0, 0];
  let mirrorWins = 0, mirrorTests = 0;
  for (const b of list) {
    delete b.l;
    const res = await measureBuilding(b, rotSign);
    if (res?.l) {
      b.l = res.l;
      measured++;
      forms[res.l[2]]++;
    }
    // Orientation check: does the mirrored rotation fit the raised surface better?
    if (res && res.coverage > 0.2 && Math.abs(b.w - b.d) > 3 && mirrorTests < 400) {
      const alt = await measureBuilding(b, -rotSign);
      mirrorTests++;
      if (alt && alt.coverage > res.coverage + 0.1) mirrorWins++;
    }
  }
  console.log(
    `${label}: ${measured}/${list.length} footprints confirmed by LiDAR ` +
      `(flat ${forms[0]}, gable ${forms[1]}, hip ${forms[2]}); mirrored rotation fits better in ` +
      `${mirrorWins}/${mirrorTests} elongated footprints`
  );
  return measured;
}

// ---------------------------------------------------------------------------
// Game-space rasters over the core (1 m)
// ---------------------------------------------------------------------------

const G = 2 * TERRAIN_HALF; // cells per side at 1 m
const affine = fitAffine(-TERRAIN_HALF, TERRAIN_HALF, -TERRAIN_HALF, TERRAIN_HALF);

async function buildCoreRasters() {
  console.log(`core affine fit residual: ${(affine.maxRes * 100).toFixed(1)} cm`);
  // Make sure every tile is in memory
  const big = new TileStore(400);
  for (let z = -TERRAIN_HALF - 20; z <= TERRAIN_HALF + 20; z += 250) {
    for (let x = -TERRAIN_HALF - 20; x <= TERRAIN_HALF + 20; x += 250) {
      const [E, N] = affine.map(x, z);
      await big.prefetch(E, N);
    }
  }
  const ndsm = new Float32Array(G * G);
  const dtm = new Float32Array(G * G);
  const rgb = new Uint8Array(G * G * 3);
  const px = [0, 0, 0];
  let missing = 0;
  for (let row = 0; row < G; row++) {
    const z = -TERRAIN_HALF + row + 0.5;
    for (let col = 0; col < G; col++) {
      const x = -TERRAIN_HALF + col + 0.5;
      const [E, N] = affine.map(x, z);
      const i = row * G + col;
      const t = big.grid('dtm', E, N);
      const s = big.grid('dsm', E, N);
      if (!Number.isFinite(t) || !Number.isFinite(s)) missing++;
      dtm[i] = t;
      ndsm[i] = Number.isFinite(s - t) ? Math.max(0, s - t) : 0;
      if (big.rgb(E, N, px)) {
        rgb[i * 3] = px[0]; rgb[i * 3 + 1] = px[1]; rgb[i * 3 + 2] = px[2];
      }
    }
  }
  console.log(`core rasters ${G}×${G} @1 m, ${missing} cells without LiDAR`);
  return { ndsm, dtm, rgb };
}

/** Box blur of a Float32 grid (n × n), radius r cells, separable. */
function boxBlur(src, n, r) {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    let acc = 0;
    const o = y * n;
    for (let x = -r; x <= r; x++) acc += src[o + Math.min(n - 1, Math.max(0, x))];
    for (let x = 0; x < n; x++) {
      tmp[o + x] = acc / (2 * r + 1);
      acc += src[o + Math.min(n - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < n; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(n - 1, Math.max(0, y)) * n + x];
    for (let y = 0; y < n; y++) {
      out[y * n + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(n - 1, y + r + 1) * n + x] - tmp[Math.max(0, y - r) * n + x];
    }
  }
  return out;
}

/** Footprint mask (1 inside any OSM building outline grown by `grow` metres). */
function footprintMask(buildings, grow) {
  const mask = new Uint8Array(G * G);
  for (const b of buildings) {
    const cos = Math.cos(b.rot), sin = Math.sin(b.rot);
    const hu = b.w / 2 + grow, hv = b.d / 2 + grow;
    const R = Math.hypot(hu, hv);
    const c0 = Math.max(0, Math.floor(b.x - R + TERRAIN_HALF));
    const c1 = Math.min(G - 1, Math.ceil(b.x + R + TERRAIN_HALF));
    const r0 = Math.max(0, Math.floor(b.z - R + TERRAIN_HALF));
    const r1 = Math.min(G - 1, Math.ceil(b.z + R + TERRAIN_HALF));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const dx = col + 0.5 - TERRAIN_HALF - b.x;
        const dz = row + 0.5 - TERRAIN_HALF - b.z;
        const u = dx * cos + dz * sin;
        const v = -dx * sin + dz * cos;
        if (Math.abs(u) <= hu && Math.abs(v) <= hv) mask[row * G + col] = 1;
      }
    }
  }
  return mask;
}

// ---------------------------------------------------------------------------
// 2. Trees
// ---------------------------------------------------------------------------

function bakeTrees(r, footprints) {
  const { ndsm, rgb } = r;
  const veg = new Uint8Array(G * G);
  for (let i = 0; i < G * G; i++) {
    if (footprints[i] || ndsm[i] < 2.5) continue;
    if (isGreen(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])) veg[i] = 1;
  }
  // Light 3×3 smoothing of the canopy height so one crown gives one maximum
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
  const trees = [];
  for (let row = 5; row < G - 5; row++) {
    for (let col = 5; col < G - 5; col++) {
      const i = row * G + col;
      const h = sm[i];
      if (!veg[i] || h < 3.0) continue;
      // Variable window: taller trees have wider crowns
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
      // Crown radius: mean of 8 rays to where the canopy drops below 55 % of the top (or rises into a neighbour)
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
      // Colour of the crown's centre: conifers read dark and blue-green in the spring imagery,
      // broadleaves bright yellow-green
      let lum = 0, n = 0, gb = 0;
      const cr = Math.max(1, Math.round(crown * 0.5));
      for (let dr = -cr; dr <= cr; dr++) {
        for (let dc = -cr; dc <= cr; dc++) {
          const j = (row + dr) * G + col + dc;
          lum += rgb[j * 3] * 0.3 + rgb[j * 3 + 1] * 0.59 + rgb[j * 3 + 2] * 0.11;
          gb += rgb[j * 3 + 1] - rgb[j * 3 + 2];
          n++;
        }
      }
      lum /= n;
      gb /= n;
      trees.push({
        x: col + 0.5 - TERRAIN_HALF,
        z: row + 0.5 - TERRAIN_HALF,
        h,
        crown,
        lum,
        gb,
      });
    }
  }
  return trees;
}

// ---------------------------------------------------------------------------
// 3. Ground: land cover + meadow tint
// ---------------------------------------------------------------------------

async function bakeGround(r, footprints) {
  const { ndsm, rgb } = r;
  const n = G * G;
  const canopy = new Float32Array(n);
  const soil = new Float32Array(n);
  const built = new Float32Array(n);
  const meadowW = new Float32Array(n);
  const meadowR = new Float32Array(n);
  const meadowG = new Float32Array(n);
  const meadowB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const R = rgb[i * 3], Gc = rgb[i * 3 + 1], B = rgb[i * 3 + 2];
    const h = ndsm[i];
    const green = isGreen(R, Gc, B);
    if (h > 3 && green) canopy[i] = 1;
    if (footprints[i]) { built[i] = 1; continue; }
    if (h > 2 && !green) { built[i] = 1; continue; } // sheds, garages, walls not in OSM
    const lum = R * 0.3 + Gc * 0.59 + B * 0.11;
    const grey = Math.abs(R - Gc) < 14 && Math.abs(Gc - B) < 16 && lum > 85;
    if (h < 0.8 && grey) built[i] = 0.6; // paved yards, car parks
    // Bare or ploughed soil and stubble: warm, unsaturated in green
    if (h < 0.8 && !green && R - B > 22 && R >= Gc - 4 && lum > 60) soil[i] = 1;
    // Meadow colour: clearly green low vegetation only (not shade, water or shadowed roofs)
    if (h < 0.8 && (2 * Gc - R - B) / (R + Gc + B + 1) > 0.06) {
      meadowW[i] = 1;
      meadowR[i] = R; meadowG[i] = Gc; meadowB[i] = B;
    }
  }
  // Woodland: canopy that is part of a stand (≥ ~55 % cover over a 15 m window)
  const cover = boxBlur(canopy, G, 7);
  // Field: soil that forms parcels, not a path or a flower bed
  const soilCover = boxBlur(soil, G, 6);
  const builtCover = boxBlur(built, G, 8);

  const lc = Buffer.alloc(LC_RES * LC_RES * 3);
  const s = G / LC_RES;
  const sample = (arr, row, col) => {
    // mean over the texel footprint (s × s cells)
    let acc = 0, k = 0;
    const r0 = Math.floor(row * s), c0 = Math.floor(col * s);
    for (let dr = 0; dr < Math.ceil(s); dr++) {
      for (let dc = 0; dc < Math.ceil(s); dc++) {
        const rr = Math.min(G - 1, r0 + dr), cc = Math.min(G - 1, c0 + dc);
        acc += arr[rr * G + cc]; k++;
      }
    }
    return acc / k;
  };
  const ramp = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));
  for (let row = 0; row < LC_RES; row++) {
    for (let col = 0; col < LC_RES; col++) {
      const o = (row * LC_RES + col) * 3;
      const wood = ramp(sample(cover, row, col), 0.4, 0.7);
      const field = ramp(sample(soilCover, row, col), 0.45, 0.75) * (1 - wood);
      const bu = ramp(sample(builtCover, row, col), 0.08, 0.35);
      lc[o] = Math.round(field * 255);
      lc[o + 1] = Math.round(wood * 255);
      lc[o + 2] = Math.round(bu * 255);
    }
  }
  await sharp(lc, { raw: { width: LC_RES, height: LC_RES, channels: 3 } }).png({ compressionLevel: 9 }).toFile(LC_PATH);

  // Meadow tint: local ground-vegetation colour against its mean over the core, normalised
  // convolution so gaps (houses, woods) take their surroundings' colour
  let mR = 0, mG = 0, mB = 0, mW = 0;
  for (let i = 0; i < n; i++) {
    if (!meadowW[i]) continue;
    mR += meadowR[i]; mG += meadowG[i]; mB += meadowB[i]; mW++;
  }
  mR /= mW; mG /= mW; mB /= mW;
  const radius = 18;
  const bw = boxBlur(meadowW, G, radius);
  const br = boxBlur(meadowR, G, radius);
  const bg = boxBlur(meadowG, G, radius);
  const bb = boxBlur(meadowB, G, radius);
  const tint = Buffer.alloc(TINT_RES * TINT_RES * 3);
  const ts = G / TINT_RES;
  const AMP = 0.55; // keep the procedural meadow's own variation; the photo only shifts it
  for (let row = 0; row < TINT_RES; row++) {
    for (let col = 0; col < TINT_RES; col++) {
      const i = Math.min(G - 1, Math.floor((row + 0.5) * ts)) * G + Math.min(G - 1, Math.floor((col + 0.5) * ts));
      const w = bw[i];
      const o = (row * TINT_RES + col) * 3;
      const conf = Math.min(1, w / 0.15);
      const ch = [br[i] / Math.max(w, 1e-4) / mR, bg[i] / Math.max(w, 1e-4) / mG, bb[i] / Math.max(w, 1e-4) / mB];
      for (let c = 0; c < 3; c++) {
        const f = w > 1e-4 ? 1 + (ch[c] - 1) * AMP * conf : 1;
        tint[o + c] = Math.round(128 * Math.max(0.72, Math.min(1.3, f)));
      }
    }
  }
  await sharp(tint, { raw: { width: TINT_RES, height: TINT_RES, channels: 3 } }).png({ compressionLevel: 9 }).toFile(TINT_PATH);
  console.log(`meadow mean colour (orthophoto) rgb(${mR.toFixed(0)}, ${mG.toFixed(0)}, ${mB.toFixed(0)})`);
}

// ---------------------------------------------------------------------------
// Elevation check: LiDAR NMT against the shipped EU-DEM lattice (report only)
// ---------------------------------------------------------------------------

function compareElevation(r) {
  const dem = JSON.parse(readFileSync(join(ROOT, 'src/world/zarzeczeElevation.json'), 'utf8'));
  const step = (dem.maxX - dem.minX) / (dem.size - 1);
  const diffs = [];
  for (let row = 1; row < dem.size - 1; row++) {
    for (let col = 1; col < dem.size - 1; col++) {
      const x = dem.minX + col * step, z = dem.minZ + row * step;
      const gc = Math.floor(x + TERRAIN_HALF), gr = Math.floor(z + TERRAIN_HALF);
      const t = r.dtm[gr * G + gc];
      if (!Number.isFinite(t)) continue;
      const lidar = t - dem.lakeElevM;
      if (dem.heights[row * dem.size + col] <= 0.01 && lidar < 1) continue; // lake
      diffs.push(lidar - dem.heights[row * dem.size + col]);
    }
  }
  diffs.sort((a, b) => a - b);
  const abs = diffs.map(Math.abs).sort((a, b) => a - b);
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  console.log(
    `NMT − EU-DEM at ${diffs.length} lattice points: mean ${mean.toFixed(2)} m, ` +
      `|Δ| median ${percentile(abs, 0.5).toFixed(2)} m, p90 ${percentile(abs, 0.9).toFixed(2)} m, max ${abs[abs.length - 1].toFixed(2)} m`
  );
}

// ---------------------------------------------------------------------------

const osm = JSON.parse(readFileSync(OSM_PATH, 'utf8'));
// Core footprints are fitted in the same frame as the basin ones (see the header of measureBuilding)
await bakeBuildings(osm.buildings, 'core (osmZarzecze.json)', 1);
writeFileSync(OSM_PATH, JSON.stringify(osm, null, 2) + "\n");

let chunkMeasured = 0, chunkTotal = 0;
const chunkFiles = readdirSync(CHUNK_DIR).filter((f) => /^c_-?\d+_-?\d+\.json$/.test(f));
const chunkBuildings = [];
for (const f of chunkFiles) {
  const path = join(CHUNK_DIR, f);
  const chunk = JSON.parse(readFileSync(path, 'utf8'));
  if (!chunk.buildings?.length) continue;
  chunkTotal += chunk.buildings.length;
  chunkMeasured += await bakeBuildings(chunk.buildings, `  ${f}`, 1);
  for (const b of chunk.buildings) chunkBuildings.push(b);
  writeFileSync(path, JSON.stringify(chunk));
}
console.log(`basin chunks: ${chunkMeasured}/${chunkTotal} footprints confirmed by LiDAR`);

const rasters = await buildCoreRasters();
compareElevation(rasters);
const coreAll = [...osm.buildings, ...chunkBuildings.filter((b) => Math.abs(b.x) < TERRAIN_HALF + 30 && Math.abs(b.z) < TERRAIN_HALF + 30)];
const footprints = footprintMask(coreAll, 1.0);

const trees = bakeTrees(rasters, footprints);
// Conifer: dark crown with little yellow in it (see bakeTrees)
const lums = trees.map((t) => t.lum).sort((a, b) => a - b);
console.log(
  `trees: ${trees.length} crowns; height p10/p50/p90 ${[0.1, 0.5, 0.9].map((p) => percentile(trees.map((t) => t.h).sort((a, b) => a - b), p).toFixed(1)).join('/')} m; ` +
    `crown p50 ${percentile(trees.map((t) => t.crown).sort((a, b) => a - b), 0.5).toFixed(1)} m; lum p10/p50/p90 ${[0.1, 0.5, 0.9].map((p) => percentile(lums, p).toFixed(0)).join('/')}`
);
const CONIFER_LUM = 62;
// Render budget: crowns under 5 m are shrubs (Vegetation.ts scatters those), and in closed canopy
// one tree stands for its smaller neighbours whose crowns it overlaps. Tallest first.
const MIN_TREE_H = 5;
const kept = [];
const grid = new Map();
const cellOf = (x, z) => `${Math.floor(x / 10)},${Math.floor(z / 10)}`;
for (const t of trees.filter((t) => t.h >= MIN_TREE_H).sort((a, b) => b.h - a.h)) {
  let clash = false;
  const cx = Math.floor(t.x / 10), cz = Math.floor(t.z / 10);
  for (let dx = -1; dx <= 1 && !clash; dx++) {
    for (let dz = -1; dz <= 1 && !clash; dz++) {
      for (const o of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
        const minD = 0.9 * (Math.max(2.5, t.crown) + Math.max(2.5, o.crown));
        if (Math.hypot(t.x - o.x, t.z - o.z) < minD) { clash = true; break; }
      }
    }
  }
  if (clash) continue;
  kept.push(t);
  const k = cellOf(t.x, t.z);
  if (!grid.has(k)) grid.set(k, []);
  grid.get(k).push(t);
}
console.log(`trees kept for rendering: ${kept.length} (≥ ${MIN_TREE_H} m, crowns not overlapping a taller one)`);
const out = kept.map((t) => [
  Math.round(t.x * 2) / 2,
  Math.round(t.z * 2) / 2,
  t.lum < CONIFER_LUM && t.h > 6 ? 1 : 0,
  Math.round(t.h * 2) / 2,
  Math.round(t.crown * 2) / 2,
]);
console.log(`conifers: ${out.filter((t) => t[2]).length}`);
writeFileSync(TREES_PATH, JSON.stringify(out));

await bakeGround(rasters, footprints);
console.log('wrote', TREES_PATH, LC_PATH, TINT_PATH);
