// Signed distance to a closed shoreline, positive in water. Only edges near each row need distance tests.
export const SHORE_DIST_CLAMP = 45;

interface PolyDistGrid {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cell: number;
  cols: number;
  rows: number;
  data: Float32Array;
}

export function buildPolygonDistanceGrid(
  poly: Array<[number, number]>,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  cell: number
): PolyDistGrid {
  const cols = Math.ceil((maxX - minX) / cell) + 1;
  const rows = Math.ceil((maxZ - minZ) / cell) + 1;
  const data = new Float32Array(cols * rows);
  if (poly.length < 3) {
    data.fill(-SHORE_DIST_CLAMP);
    return { minX, maxX, minZ, maxZ, cell, cols, rows, data };
  }

  const n = poly.length;
  const segMinX = new Float32Array(n);
  const segMaxX = new Float32Array(n);
  const segMinZ = new Float32Array(n);
  const segMaxZ = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % n];
    segMinX[k] = Math.min(a[0], b[0]) - SHORE_DIST_CLAMP;
    segMaxX[k] = Math.max(a[0], b[0]) + SHORE_DIST_CLAMP;
    segMinZ[k] = Math.min(a[1], b[1]) - SHORE_DIST_CLAMP;
    segMaxZ[k] = Math.max(a[1], b[1]) + SHORE_DIST_CLAMP;
  }

  const crossings: number[] = [];
  const active: number[] = [];
  for (let r = 0; r < rows; r++) {
    const z = minZ + r * cell;
    crossings.length = 0;
    active.length = 0;
    for (let k = 0; k < n; k++) {
      const a = poly[k];
      const b = poly[(k + 1) % n];
      if ((a[1] > z) !== (b[1] > z)) {
        crossings.push(a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
      if (z >= segMinZ[k] && z <= segMaxZ[k]) {
        active.push(k);
      }
    }
    crossings.sort((u, v) => u - v);

    let ci = 0;
    let inside = false;
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const x = minX + c * cell;
      while (ci < crossings.length && crossings[ci] <= x) {
        inside = !inside;
        ci++;
      }
      let best = SHORE_DIST_CLAMP;
      for (let j = 0; j < active.length; j++) {
        const k = active[j];
        if (x >= segMinX[k] && x <= segMaxX[k]) {
          const a = poly[k];
          const b = poly[(k + 1) % n];
          const d = pointToSegmentDistance(x, z, a[0], a[1], b[0], b[1]);
          if (d < best) best = d;
        }
      }
      data[rowOff + c] = inside ? best : -best;
    }
  }

  return { minX, maxX, minZ, maxZ, cell, cols, rows, data };
}

export function samplePolyDistGrid(g: PolyDistGrid, x: number, z: number): number {
  const gx = (x - g.minX) / g.cell;
  const gz = (z - g.minZ) / g.cell;
  const c = Math.min(g.cols - 2, Math.max(0, gx | 0));
  const r = Math.min(g.rows - 2, Math.max(0, gz | 0));
  const tx = gx - c;
  const tz = gz - r;
  const i = r * g.cols + c;
  const top = g.data[i] + (g.data[i + 1] - g.data[i]) * tx;
  const bottom = g.data[i + g.cols] + (g.data[i + g.cols + 1] - g.data[i + g.cols]) * tx;
  return top + (bottom - top) * tz;
}

export function pointToSegmentDistance(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq === 0) return Math.hypot(px - x1, pz - z1);
  let t = ((px - x1) * dx + (pz - z1) * dz) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projZ = z1 + t * dz;
  return Math.hypot(px - projX, pz - projZ);
}
