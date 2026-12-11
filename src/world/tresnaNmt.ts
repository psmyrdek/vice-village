import nmtData from './tresnaDamNmt.json';

/**
 * GUGiK LiDAR terrain (NMT 1 m, baked to 5 m cells by scripts/bake-tresna-dam.mjs) around Zapora
 * w Tresnej, blended over the coarse basin DEM there (elevation.ts). The basin and corridor DEMs
 * (25-155 m cells) smeared the earth dam, its spillway chute and the benches the approach roads
 * are cut into into one grass hill, up to 26 m off; the NMT holds the real ground, roads included.
 * Heights are metres above Jezioro Żywieckie in the same scan (the game's Y = 0).
 *
 * No imports from mapData or przegibekCorridor: both read this module.
 */
interface DamNmtFile {
  minX: number;
  minZ: number;
  cell: number;
  cols: number;
  rows: number;
  heights: Array<number | null>;
}

const D = nmtData as unknown as DamNmtFile;
const H = Float32Array.from(D.heights, (v) => (v === null ? NaN : v));
const MAX_X = D.minX + (D.cols - 1) * D.cell;
const MAX_Z = D.minZ + (D.rows - 1) * D.cell;
/** Width (m) of the band inside the grid's edge over which the NMT eases into the basin DEM. */
const EDGE_BLEND = 110;

/** Rectangle the NMT covers (world x / z). */
export const DAM_NMT_BOUNDS = { minX: D.minX, maxX: MAX_X, minZ: D.minZ, maxZ: MAX_Z };

const smooth01 = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * How much the dam's LiDAR ground replaces the coarse DEM at (x, z): 1 well inside the grid, 0
 * outside it, easing over EDGE_BLEND. The road beds and the shore bank read it too: inside, the
 * NMT already has the real cuttings, embankments and banks, so they only level the carriageway.
 */
export function damNmtWeight(x: number, z: number): number {
  if (x <= D.minX || x >= MAX_X || z <= D.minZ || z >= MAX_Z) return 0;
  const e = Math.min(x - D.minX, MAX_X - x, z - D.minZ, MAX_Z - z);
  return smooth01(e / EDGE_BLEND);
}

/** NMT height at (x, z), bilinear over the 5 m cells; NaN outside the grid or without data. */
export function damNmtHeight(x: number, z: number): number {
  const gx = (x - D.minX) / D.cell;
  const gz = (z - D.minZ) / D.cell;
  if (gx < 0 || gz < 0 || gx > D.cols - 1 || gz > D.rows - 1) return NaN;
  const c = Math.min(D.cols - 2, gx | 0);
  const r = Math.min(D.rows - 2, gz | 0);
  const tx = gx - c;
  const tz = gz - r;
  const i = r * D.cols + c;
  const j = i + D.cols;
  return (H[i] * (1 - tx) + H[i + 1] * tx) * (1 - tz) + (H[j] * (1 - tx) + H[j + 1] * tx) * tz;
}

/** Blends the dam's NMT into `base` (the basin DEM height at x, z). */
export function blendDamNmt(x: number, z: number, base: number): number {
  const w = damNmtWeight(x, z);
  if (w <= 0) return base;
  const h = damNmtHeight(x, z);
  return Number.isNaN(h) ? base : base + (h - base) * w;
}

/**
 * The bridge carrying ul. Żywiecka over the dam's spillway (OSM bridge-264485658, the first
 * piece of the Przegibek route): lake on its upstream side, the gates under it and the chute on
 * its downstream side. The road beds (Przegibek and loop) leave the ground under it to the
 * terrain instead of filling it up to the deck, easing back in over the last SPILLWAY_EASE m to
 * either end so both ends stay flush with the road.
 */
export const SPILLWAY_BRIDGE = {
  id: 'bridge-264485658',
  a: [2467.7, -2984.3] as const,
  b: [2440.4, -3045.3] as const,
};
const SPILLWAY_EASE = 9;
/** Distance (m) either side of the bridge axis the beds are opened (their in-grid reach). */
const SPILLWAY_SIDE = 20;
const SP_DX = SPILLWAY_BRIDGE.b[0] - SPILLWAY_BRIDGE.a[0];
const SP_DZ = SPILLWAY_BRIDGE.b[1] - SPILLWAY_BRIDGE.a[1];
const SP_LEN = Math.hypot(SP_DX, SP_DZ);

/** 0..1: how far the road beds give way to the terrain at (x, z) under the spillway bridge. */
export function spillwayOpenWeight(x: number, z: number): number {
  const px = x - SPILLWAY_BRIDGE.a[0];
  const pz = z - SPILLWAY_BRIDGE.a[1];
  const s = (px * SP_DX + pz * SP_DZ) / SP_LEN;
  if (s <= 0 || s >= SP_LEN) return 0;
  const off = Math.abs(px * SP_DZ - pz * SP_DX) / SP_LEN;
  if (off >= SPILLWAY_SIDE) return 0;
  return smooth01(Math.min(s, SP_LEN - s) / SPILLWAY_EASE) * smooth01((SPILLWAY_SIDE - off) / 4);
}
