/**
 * Height of the animated Jezioro Żywieckie water surface, shared by the rendered water plane
 * (ZarzeczeWorld.buildLakeAndMarina) and everything that floats or swims on it.
 *
 * The water plane is a coarse PlaneGeometry whose vertices are moved on the CPU every frame.
 * getWaterSurfaceY() evaluates the same wave at the same vertices and interpolates it with the
 * same triangle split PlaneGeometry uses, so a hull placed at the returned height sits exactly on
 * the visible surface.
 */

interface WaterPlane {
  centerX: number;
  centerZ: number;
  baseY: number;
  width: number;
  depth: number;
  segX: number;
  segZ: number;
}

// Defaults match buildLakeAndMarina(); the world registers the real values when it builds the mesh
const plane: WaterPlane = {
  centerX: 2000,
  centerZ: -250,
  baseY: -0.35,
  width: 4800,
  depth: 6100,
  segX: 480,
  segZ: 64,
};

/** Mean water level (world Y) of Jezioro Żywieckie. */
export function getLakeBaseY(): number {
  return plane.baseY;
}

export function registerLakeWaterPlane(p: WaterPlane): void {
  Object.assign(plane, p);
}

/** Wave offset at a vertex in the water plane's local (x, z) at time t (seconds). */
export function lakeWaveAt(localX: number, localZ: number, t: number): number {
  return Math.sin(localX * 0.045 + t * 1.4) * 0.14 + Math.cos(localZ * 0.038 + t * 1.1) * 0.12;
}

/** World Y of the visible water surface at (x, z) and time t. */
export function getWaterSurfaceY(x: number, z: number, t: number): number {
  const cellX = plane.width / plane.segX;
  const cellZ = plane.depth / plane.segZ;
  const lx0 = -plane.width / 2;
  const lz0 = -plane.depth / 2;
  const gx = (x - plane.centerX - lx0) / cellX;
  const gz = (z - plane.centerZ - lz0) / cellZ;
  if (gx < 0 || gz < 0 || gx > plane.segX || gz > plane.segZ) return plane.baseY;
  const ix = Math.min(plane.segX - 1, gx | 0);
  const iz = Math.min(plane.segZ - 1, gz | 0);
  const fx = gx - ix;
  const fz = gz - iz;
  const ax = lx0 + ix * cellX;
  const az = lz0 + iz * cellZ;
  const hB = lakeWaveAt(ax, az + cellZ, t);
  const hD = lakeWaveAt(ax + cellX, az, t);
  let h: number;
  if (fx + fz <= 1) {
    const hA = lakeWaveAt(ax, az, t);
    h = hA + (hD - hA) * fx + (hB - hA) * fz;
  } else {
    const hC = lakeWaveAt(ax + cellX, az + cellZ, t);
    h = hC + (hB - hC) * (1 - fx) + (hD - hC) * (1 - fz);
  }
  return plane.baseY + h;
}
