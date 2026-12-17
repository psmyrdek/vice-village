import lakeBasinMeta from './lakeBasinMeta.json';

/**
 * The upper reservoir of the Porąbka-Żar pumped-storage plant on top of Góra Żar: the third water
 * body of the map, some 400 m above the two lakes. One definition of its shape and level for every
 * system (water queries, terrain, maps, trees, scenery). `polygon` is the water's edge; outside it
 * the paved slope goes on up to the crest of the embankment.
 *
 * No dependency on mapData: mapData reads this module.
 */
const META = (lakeBasinMeta as unknown as { upperReservoir?: { polygon: number[][]; level: number } }).upperReservoir;

/** Water's edge (closed ring, world x/z); empty while the map data has no reservoir. */
export const UPPER_RESERVOIR_POLYGON: Array<[number, number]> = (META?.polygon ?? []).map((p): [number, number] => [p[0], p[1]]);
/** Nominal water level, metres above Jezioro Żywieckie (drawn 0.35 m lower, like the lakes). */
export const UPPER_RESERVOIR_LEVEL: number = META?.level ?? 0;

/** Distances are exact up to this far from the water's edge, then clamped (m). */
const CLAMP = 45;
const CELL = 5;
let minX = Infinity;
let minZ = Infinity;
let maxX = -Infinity;
let maxZ = -Infinity;
let cols = 0;
let rows = 0;
let grid = new Float32Array(0);

const POLY = UPPER_RESERVOIR_POLYGON;
if (POLY.length >= 3) {
  for (const [x, z] of POLY) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  minX = Math.floor(minX - CLAMP - CELL);
  minZ = Math.floor(minZ - CLAMP - CELL);
  cols = Math.ceil((maxX + CLAMP + CELL - minX) / CELL) + 1;
  rows = Math.ceil((maxZ + CLAMP + CELL - minZ) / CELL) + 1;
  maxX = minX + (cols - 1) * CELL;
  maxZ = minZ + (rows - 1) * CELL;
  grid = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) grid[r * cols + c] = exactDistance(minX + c * CELL, minZ + r * CELL);
  }
}

function exactDistance(x: number, z: number): number {
  let inside = false;
  let best = CLAMP;
  for (let k = 0; k < POLY.length; k++) {
    const [ax, az] = POLY[k];
    const [bx, bz] = POLY[(k + 1) % POLY.length];
    if (az > z !== bz > z && x < ax + ((z - az) * (bx - ax)) / (bz - az)) inside = !inside;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return inside ? best : -best;
}

/** Signed distance (m) to the reservoir's water's edge: positive in the water, negative on land, within ±45. */
export function signedUpperReservoirDistance(x: number, z: number): number {
  if (!(x > minX && x < maxX && z > minZ && z < maxZ)) return -CLAMP;
  const gx = (x - minX) / CELL;
  const gz = (z - minZ) / CELL;
  const c = Math.min(cols - 2, gx | 0);
  const r = Math.min(rows - 2, gz | 0);
  const tx = gx - c;
  const tz = gz - r;
  const i = r * cols + c;
  const j = i + cols;
  return (grid[i] * (1 - tx) + grid[i + 1] * tx) * (1 - tz) + (grid[j] * (1 - tx) + grid[j + 1] * tx) * tz;
}
