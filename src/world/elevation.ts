import demData from './zarzeczeElevation.json';
import basinDemData from './basinElevation.json';
import { blendCorridorDem } from './przegibekCorridor';
import { blendDamNmt } from './tresnaNmt';

/**
 * Real Digital Elevation Model of Zarzecze (EU-DEM 25 m), see scripts/fetch-elevation.mjs,
 * seamlessly blended into the wider Jezioro Żywieckie basin DEM (scripts/fetch-basin-elevation.mjs),
 * which is refined by a 25 m DEM along the Przegibek corridor (przegibekCorridor.ts) and by the
 * GUGiK LiDAR around Zapora w Tresnej (tresnaNmt.ts).
 * Heights are metres above the Jezioro Żywieckie water surface (water level = 0.0).
 * World axes: +X east, +Z south. `heights` is row-major, row 0 = minZ (north), col 0 = minX (west).
 */
interface DemFile {
  size: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  lakeElevM: number;
  heights: number[];
}

interface BasinDemFile {
  cols: number;
  rows: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  lakeElevM: number;
  heights: number[];
}

const DEM = demData as DemFile;
const BASIN = basinDemData as BasinDemFile;
const BASIN_STEP_X = (BASIN.maxX - BASIN.minX) / (BASIN.cols - 1);
const BASIN_STEP_Z = (BASIN.maxZ - BASIN.minZ) / (BASIN.rows - 1);

function sampleBasinDem(x: number, z: number): number {
  const cx = Math.min(BASIN.maxX, Math.max(BASIN.minX, x));
  const cz = Math.min(BASIN.maxZ, Math.max(BASIN.minZ, z));
  const gx = (cx - BASIN.minX) / BASIN_STEP_X;
  const gz = (cz - BASIN.minZ) / BASIN_STEP_Z;
  const c = Math.min(BASIN.cols - 2, Math.max(0, gx | 0));
  const r = Math.min(BASIN.rows - 2, Math.max(0, gz | 0));
  const tx = gx - c;
  const tz = gz - r;
  const i = r * BASIN.cols + c;
  const top = BASIN.heights[i] + (BASIN.heights[i + 1] - BASIN.heights[i]) * tx;
  const bottom =
    BASIN.heights[i + BASIN.cols] + (BASIN.heights[i + BASIN.cols + 1] - BASIN.heights[i + BASIN.cols]) * tx;
  // Not clamped at the lake level: below Zapora w Tresnej the Soła valley lies lower. The
  // 25 m Przegibek corridor DEM refines the coarse grid along that route, and the 1 m LiDAR
  // (5 m cells) the dam itself and its approaches (tresnaNmt.ts).
  return blendDamNmt(x, z, blendCorridorDem(x, z, top + (bottom - top) * tz));
}

/** Jezioro Żywieckie water surface in metres above sea level (world Y = 0). */
export const LAKE_ELEVATION_M: number = DEM.lakeElevM;

export const DEM_BOUNDS = {
  minX: DEM.minX,
  maxX: DEM.maxX,
  minZ: DEM.minZ,
  maxZ: DEM.maxZ,
};

// The coarse DEM (~40 m cells) is upsampled once with a Catmull-Rom bicubic so the surface has
// no creases at cell borders; runtime sampling is then a plain bilinear lookup on the fine grid.
const UPSAMPLE = 8;
const COARSE = DEM.size;
const FINE = (COARSE - 1) * UPSAMPLE + 1;
const FINE_STEP_X = (DEM.maxX - DEM.minX) / (FINE - 1);
const FINE_STEP_Z = (DEM.maxZ - DEM.minZ) / (FINE - 1);
const fine = new Float32Array(FINE * FINE);

function coarseAt(row: number, col: number): number {
  const r = row < 0 ? 0 : row >= COARSE ? COARSE - 1 : row;
  const c = col < 0 ? 0 : col >= COARSE ? COARSE - 1 : col;
  return DEM.heights[r * COARSE + c];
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

for (let fr = 0; fr < FINE; fr++) {
  const gz = fr / UPSAMPLE;
  const r = Math.min(COARSE - 2, Math.floor(gz));
  const tz = gz - r;
  for (let fc = 0; fc < FINE; fc++) {
    const gx = fc / UPSAMPLE;
    const c = Math.min(COARSE - 2, Math.floor(gx));
    const tx = gx - c;
    const rows: number[] = [];
    for (let k = -1; k <= 2; k++) {
      rows.push(
        catmullRom(
          coarseAt(r + k, c - 1),
          coarseAt(r + k, c),
          coarseAt(r + k, c + 1),
          coarseAt(r + k, c + 2),
          tx
        )
      );
    }
    // Bicubic can ring slightly below the flat lake surface next to steep banks: clamp at water level.
    fine[fr * FINE + fc] = Math.max(0, catmullRom(rows[0], rows[1], rows[2], rows[3], tz));
  }
}

/** Bilinear lookup; (x, z) must already be inside the DEM bounds. */
function sampleInside(x: number, z: number): number {
  const gx = (x - DEM.minX) / FINE_STEP_X;
  const gz = (z - DEM.minZ) / FINE_STEP_Z;
  let c = gx | 0;
  let r = gz | 0;
  if (c > FINE - 2) c = FINE - 2;
  if (r > FINE - 2) r = FINE - 2;
  const tx = gx - c;
  const tz = gz - r;
  const i = r * FINE + c;
  const top = fine[i] + (fine[i + 1] - fine[i]) * tx;
  const bottom = fine[i + FINE] + (fine[i + FINE + 1] - fine[i + FINE]) * tx;
  return top + (bottom - top) * tz;
}

const BLEND_MARGIN = 180; // metres inside Zarzecze DEM border where high-res blends into basin DEM

/**
 * DEM height (metres above lake level) at world (x, z).
 * Uses high-res Zarzecze EU-DEM inside [-1200, 1200] and blends smoothly into the basin-wide DEM outside.
 */
export function sampleDemHeight(x: number, z: number): number {
  if (x <= DEM.minX || x >= DEM.maxX || z <= DEM.minZ || z >= DEM.maxZ) {
    return sampleBasinDem(x, z);
  }
  const local = sampleInside(x, z);
  const edgeDist = Math.min(x - DEM.minX, DEM.maxX - x, z - DEM.minZ, DEM.maxZ - z);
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
