// Shared helpers for the GUGiK LiDAR / orthophoto pipeline (fetch-lidar.mjs, bake-lidar.mjs).
//
// Sources (all public, no key, PZGiK open data):
//   NMT  (terrain, 1 m, EVRF2007)  WCS 2.0.1  .../PZGIK/NMT/GRID1/WCS/DigitalTerrainModel   DTM_PL-EVRF2007-NH
//   NMPT (surface, 0.5 m, EVRF2007) WCS 2.0.1 .../PZGIK/NMPT/GRID1/WCS/DigitalSurfaceModel  DSM_PL-EVRF2007-NH
//   ORTO (RGB orthophoto)           WMS 1.3.0 .../PZGIK/ORTO/WMS/HighResolution             layer Raster
// Everything is requested in EPSG:2180 (PL-1992). WCS subset axes: x = easting, y = northing;
// WMS 1.3.0 BBOX for EPSG:2180 is minN,minE,maxN,maxE.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Raw downloads (gitignored). */
export const RAW_DIR = join(ROOT, 'data-raw/lidar');

const osm = JSON.parse(readFileSync(join(ROOT, 'src/world/osmZarzecze.json'), 'utf8'));
export const LAT0 = osm.origin.lat;
export const LON0 = osm.origin.lon;
// Same equirectangular frame as fetch-osm.mjs / fetch-basin-osm.mjs (never change the origin)
const M_PER_DEG_LAT = 111_194.9;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((LAT0 * Math.PI) / 180);

export function gameToLatLon(x, z) {
  return [LAT0 - z / M_PER_DEG_LAT, LON0 + x / M_PER_DEG_LON];
}

/** EPSG:2180 forward: GRS80 transverse Mercator, lon0 = 19°, k0 = 0.9993, FE 500 km, FN −5300 km (Krüger series). */
export function toPL1992(lat, lon) {
  const a = 6378137;
  const f = 1 / 298.257222101;
  const k0 = 0.9993;
  const lon0 = (19 * Math.PI) / 180;
  const n = f / (2 - f);
  const A = (a / (1 + n)) * (1 + (n * n) / 4 + n ** 4 / 64);
  const al = [0, n / 2 - (2 * n * n) / 3 + (5 * n ** 3) / 16, (13 * n * n) / 48 - (3 * n ** 3) / 5, (61 * n ** 3) / 240];
  const e = Math.sqrt(f * (2 - f));
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180 - lon0;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam));
  const eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let X = xi;
  let Y = eta;
  for (let j = 1; j <= 3; j++) {
    X += al[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    Y += al[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  return { E: k0 * A * Y + 500000, N: k0 * A * X - 5300000 };
}

export function gameToPL(x, z) {
  const [lat, lon] = gameToLatLon(x, z);
  return toPL1992(lat, lon);
}

/**
 * Least-squares affine game (x, z) → PL-1992 (E, N) over a rectangle. Over a few km the exact
 * transform is affine to well under a decimetre; the residual is returned so callers can check.
 */
export function fitAffine(minX, maxX, minZ, maxZ) {
  const pts = [];
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const x = minX + ((maxX - minX) * i) / 8;
      const z = minZ + ((maxZ - minZ) * j) / 8;
      pts.push([x, z, gameToPL(x, z)]);
    }
  }
  // Solve [x z 1] * [a b c]^T = E (and N) by normal equations (3×3)
  const solve = (key) => {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const v = [0, 0, 0];
    for (const [x, z, p] of pts) {
      const r = [x, z, 1];
      for (let a = 0; a < 3; a++) {
        v[a] += r[a] * p[key];
        for (let b = 0; b < 3; b++) M[a][b] += r[a] * r[b];
      }
    }
    // Gaussian elimination
    for (let c = 0; c < 3; c++) {
      for (let r2 = c + 1; r2 < 3; r2++) {
        const k = M[r2][c] / M[c][c];
        for (let c2 = c; c2 < 3; c2++) M[r2][c2] -= k * M[c][c2];
        v[r2] -= k * v[c];
      }
    }
    const s = [0, 0, 0];
    for (let r2 = 2; r2 >= 0; r2--) {
      let acc = v[r2];
      for (let c2 = r2 + 1; c2 < 3; c2++) acc -= M[r2][c2] * s[c2];
      s[r2] = acc / M[r2][r2];
    }
    return s;
  };
  const e = solve('E');
  const nn = solve('N');
  let maxRes = 0;
  for (const [x, z, p] of pts) {
    const E = e[0] * x + e[1] * z + e[2];
    const N = nn[0] * x + nn[1] * z + nn[2];
    maxRes = Math.max(maxRes, Math.hypot(E - p.E, N - p.N));
  }
  return { e, n: nn, maxRes, map: (x, z) => [e[0] * x + e[1] * z + e[2], nn[0] * x + nn[1] * z + nn[2]] };
}

/** 500 m PL-1992 tiles (aligned to multiples of 500 m) covering a game-space rectangle. */
export const TILE = 500;
export function tilesForRect(minX, maxX, minZ, maxZ) {
  let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
  for (const [x, z] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ]]) {
    const p = gameToPL(x, z);
    minE = Math.min(minE, p.E); maxE = Math.max(maxE, p.E);
    minN = Math.min(minN, p.N); maxN = Math.max(maxN, p.N);
  }
  const tiles = [];
  for (let E = Math.floor(minE / TILE) * TILE; E < maxE; E += TILE) {
    for (let N = Math.floor(minN / TILE) * TILE; N < maxN; N += TILE) tiles.push({ E, N });
  }
  return tiles;
}

export const tileKey = (t) => `${t.E}_${t.N}`;

/**
 * Packs a height lattice like src/world/reliefLattice.ts unpacks it: quantised to `quant` m,
 * predicted from the west, north and north-west neighbours (planar), zig-zag varints, base64.
 */
export function packLattice(values, cols, rows, quant) {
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
