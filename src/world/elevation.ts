import { terrainData } from './terrainData';
import { unpackLattice } from './reliefLattice';
import { blendCorridorDem } from './przegibekCorridor';
import { blendDamNmt } from './tresnaNmt';

/**
 * The real ground everywhere is the GUGiK NMT (LiDAR terrain model, EVRF2007):
 *  - over the Zarzecze core, 5 m cell means of the 1 m model (coreNmt.json, scripts/bake-core-nmt.mjs);
 *  - over every streamed terrain tile, the 25 m relief lattice (reliefElevation.json, scripts/bake-relief.mjs);
 *  - around Zapora w Tresnej, 5 m cell means again (tresnaNmt.ts);
 *  - along the S1, 5 m cell means as residuals over the relief (expresswayNmt.json, scripts/bake-expressway-nmt.mjs).
 * All of them are the same survey with the same reference, so they meet without a step.
 * Heights are metres above the Jezioro Żywieckie water surface (water level = 0.0).
 * World axes: +X east, +Z south. Lattices are row-major, row 0 = minZ (north), col 0 = minX (west).
 */

// ---------------------------------------------------------------------------------------------
// Relief lattice: GUGiK NMT (true ground) at 25 m over every streamed terrain tile
// (scripts/bake-relief.mjs). Sampled with a Catmull-Rom bicubic, so the 5 m terrain meshes show
// no creases along the 25 m cells. Valleys like Międzybrodzie and the Przegibek ridges keep
// their real walls; the old 155 m EU-DEM grid smoothed them into gentle bumps.
// ---------------------------------------------------------------------------------------------
const RELIEF = terrainData().relief;
const RH = unpackLattice(RELIEF);
const R_COLS = RELIEF.cols;
const R_ROWS = RELIEF.rows;

function reliefAt(c: number, r: number): number {
  const cc = c < 0 ? 0 : c >= R_COLS ? R_COLS - 1 : c;
  const rr = r < 0 ? 0 : r >= R_ROWS ? R_ROWS - 1 : r;
  return RH[rr * R_COLS + cc];
}

/** Relief lattice height at (x, z), bicubic; clamped to the lattice's edge outside it. */
export function sampleReliefHeight(x: number, z: number): number {
  let gx = (x - RELIEF.minX) / RELIEF.cell;
  let gz = (z - RELIEF.minZ) / RELIEF.cell;
  gx = gx < 0 ? 0 : gx > R_COLS - 1 ? R_COLS - 1 : gx;
  gz = gz < 0 ? 0 : gz > R_ROWS - 1 ? R_ROWS - 1 : gz;
  const c = Math.min(R_COLS - 2, gx | 0);
  const r = Math.min(R_ROWS - 2, gz | 0);
  const tx = gx - c;
  const tz = gz - r;
  const r0 = catmullRom(reliefAt(c - 1, r - 1), reliefAt(c, r - 1), reliefAt(c + 1, r - 1), reliefAt(c + 2, r - 1), tx);
  const r1 = catmullRom(reliefAt(c - 1, r), reliefAt(c, r), reliefAt(c + 1, r), reliefAt(c + 2, r), tx);
  const r2 = catmullRom(reliefAt(c - 1, r + 1), reliefAt(c, r + 1), reliefAt(c + 1, r + 1), reliefAt(c + 2, r + 1), tx);
  const r3 = catmullRom(reliefAt(c - 1, r + 2), reliefAt(c, r + 2), reliefAt(c + 1, r + 2), reliefAt(c + 2, r + 2), tx);
  return catmullRom(r0, r1, r2, r3, tz);
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  return (
    0.5 *
    (2 * p1 +
      (p2 - p0) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
      (3 * p1 - p0 - 3 * p2 + p3) * t * t * t)
  );
}

// ---------------------------------------------------------------------------------------------
// The S1: embankments, cuttings and underpasses, which 25 m cells smear into low mounds.
// ---------------------------------------------------------------------------------------------
const EXP = terrainData().expressway;
const EH = unpackLattice(EXP);
const E_SIZE = EXP.block * EXP.cell;
const expresswayBlocks = new Map(EXP.at.map(([cx, cz], i) => [cx * 100003 + cz, i]));

/** What the 5 m NMT along the S1 adds to the relief at (x, z); 0 away from it. */
function expresswayResidual(x: number, z: number): number {
  const cx = Math.floor(x / E_SIZE);
  const cz = Math.floor(z / E_SIZE);
  const b = expresswayBlocks.get(cx * 100003 + cz);
  if (b === undefined) return 0;
  const gx = (x - cx * E_SIZE) / EXP.cell;
  const gz = (z - cz * E_SIZE) / EXP.cell;
  const c = Math.min(EXP.block - 1, gx | 0);
  const r = Math.min(EXP.block - 1, gz | 0);
  const i = (b * EXP.cols + r) * EXP.cols + c;
  const top = EH[i] + (EH[i + 1] - EH[i]) * (gx - c);
  const bottom = EH[i + EXP.cols] + (EH[i + EXP.cols + 1] - EH[i + EXP.cols]) * (gx - c);
  return top + (bottom - top) * (gz - r);
}

function sampleBasinDem(x: number, z: number): number {
  // Not clamped at the lake level: below Zapora w Tresnej the Soła valley lies lower. The 1 m
  // LiDAR (5 m cells) refines the dam itself and its approaches (tresnaNmt.ts); the Przegibek
  // corridor's old EU-DEM patch is empty now (the relief lattice is finer), the call stays so a
  // corridor patch, if one is baked again, still lands on top.
  return blendDamNmt(x, z, blendCorridorDem(x, z, sampleReliefHeight(x, z) + expresswayResidual(x, z)));
}

/** Jezioro Żywieckie water surface in metres above sea level (world Y = 0), in the NMT's datum. */
export const LAKE_ELEVATION_M: number = RELIEF.waterM;

// ---------------------------------------------------------------------------------------------
// Zarzecze core: 5 m NMT cell means. The terrain meshes' 5 m vertices sit exactly on its cells,
// so it is sampled bilinearly: the meshes draw the data, nothing in between.
// ---------------------------------------------------------------------------------------------
const CORE = terrainData().core;
const CH = unpackLattice(CORE);
const CORE_MAX_X = CORE.minX + (CORE.cols - 1) * CORE.cell;
const CORE_MAX_Z = CORE.minZ + (CORE.rows - 1) * CORE.cell;

export const DEM_BOUNDS = {
  minX: CORE.minX,
  maxX: CORE_MAX_X,
  minZ: CORE.minZ,
  maxZ: CORE_MAX_Z,
};

/** Bilinear lookup; (x, z) must already be inside the core lattice. */
function sampleInside(x: number, z: number): number {
  const gx = (x - CORE.minX) / CORE.cell;
  const gz = (z - CORE.minZ) / CORE.cell;
  let c = gx | 0;
  let r = gz | 0;
  if (c > CORE.cols - 2) c = CORE.cols - 2;
  if (r > CORE.rows - 2) r = CORE.rows - 2;
  const tx = gx - c;
  const tz = gz - r;
  const i = r * CORE.cols + c;
  const top = CH[i] + (CH[i + 1] - CH[i]) * tx;
  const bottom = CH[i + CORE.cols] + (CH[i + CORE.cols + 1] - CH[i + CORE.cols]) * tx;
  return top + (bottom - top) * tz;
}

/** Metres inside the core lattice's edge over which it eases into the 25 m relief (same survey, ~0.7 m apart). */
const BLEND_MARGIN = 100;

/**
 * How much of the ground at (x, z) is the core's 5 m NMT: 1 inside, 0 outside, easing over the
 * blend band. Like the dam's grid (damNmtWeight), the real banks are in it.
 */
export function coreNmtWeight(x: number, z: number): number {
  if (x <= CORE.minX || x >= CORE_MAX_X || z <= CORE.minZ || z >= CORE_MAX_Z) return 0;
  const t = Math.min(1, Math.min(x - CORE.minX, CORE_MAX_X - x, z - CORE.minZ, CORE_MAX_Z - z) / BLEND_MARGIN);
  return t * t * (3 - 2 * t);
}

/** Ground height (metres above lake level) at world (x, z): the NMT, at the finest lattice there. */
export function sampleDemHeight(x: number, z: number): number {
  if (x <= CORE.minX || x >= CORE_MAX_X || z <= CORE.minZ || z >= CORE_MAX_Z) {
    return sampleBasinDem(x, z);
  }
  const local = sampleInside(x, z);
  const edgeDist = Math.min(x - CORE.minX, CORE_MAX_X - x, z - CORE.minZ, CORE_MAX_Z - z);
  if (edgeDist >= BLEND_MARGIN) return local;
  const t = edgeDist / BLEND_MARGIN;
  const s = t * t * (3 - 2 * t);
  const basin = sampleBasinDem(x, z);
  return basin + (local - basin) * s;
}

const NORMAL_EPS = 2.5;

/** Unit surface normal of the DEM at world (x, z); ny is up. */
export function sampleDemNormal(x: number, z: number): { nx: number; ny: number; nz: number } {
  const sx = (sampleDemHeight(x + NORMAL_EPS, z) - sampleDemHeight(x - NORMAL_EPS, z)) / (2 * NORMAL_EPS);
  const sz = (sampleDemHeight(x, z + NORMAL_EPS) - sampleDemHeight(x, z - NORMAL_EPS)) / (2 * NORMAL_EPS);
  const inv = 1 / Math.sqrt(sx * sx + 1 + sz * sz);
  return { nx: -sx * inv, ny: inv, nz: -sz * inv };
}
