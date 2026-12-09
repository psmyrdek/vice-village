import roads from './collisionRoads.json';
import {
  CHUNK_SIZE,
  ROADS,
  getBridgeDeckHeight,
  getTerrainHeight,
  type RoadSegment,
} from './mapData';

// Built once, independent of fetch order and which neighbouring content chunks are mounted.
const cells = new Map<string, RoadSegment[]>();
for (const road of roads) for (let i = 1; i < road.points.length; i++) {
  const [x1, z1] = road.points[i - 1], [x2, z2] = road.points[i];
  const r: RoadSegment = { id: `${road.id}:${x1},${z1}:${x2},${z2}`, name: '', x1, z1, x2, z2, width: road.width, isMain: false };
  for (let x = Math.floor((Math.min(r.x1, r.x2) - 40) / CHUNK_SIZE); x <= Math.floor((Math.max(r.x1, r.x2) + 40) / CHUNK_SIZE); x++) {
    for (let z = Math.floor((Math.min(r.z1, r.z2) - 40) / CHUNK_SIZE); z <= Math.floor((Math.max(r.z1, r.z2) + 40) / CHUNK_SIZE); z++) {
      const key = `${x}_${z}`;
      const list = cells.get(key) ?? [];
      list.push(r); cells.set(key, list);
    }
  }
}
export function buildingRoads(x: number, z: number, local: RoadSegment[]): RoadSegment[] {
  return [...new Set([...ROADS, ...local, ...(cells.get(`${Math.floor(x / CHUNK_SIZE)}_${Math.floor(z / CHUNK_SIZE)}`) ?? [])])];
}

/** Highest any house archetypes can reach (tallest walls + roof + parapet), metres above
 * the highest sampled footprint corner. Clearance envelopes it conservatively. */
export const MAX_HOUSE_HEIGHT_M = 10.4;

/** Terrain extremes across the rotated footprint (centre, corners and edge midpoints). */
function footprintTerrain(x: number, z: number, w: number, d: number, yaw: number): { minY: number; maxY: number } {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [lx, lz] of [[0, 0], [-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2],
    [-w / 2, 0], [w / 2, 0], [0, -d / 2], [0, d / 2]] as const) {
    const h = getTerrainHeight(x + lx * c + lz * s, z - lx * s + lz * c);
    if (h < minY) minY = h;
    if (h > maxY) maxY = h;
  }
  return { minY, maxY };
}

/** True when the drivable road surface at this house stands clear of the house's vertical
 * envelope: a bridge deck above every possible roof, or a roadbed in a cutting/valley more
 * than a body height below the deepest foundation skirt. Mirrors the audit's separation test. */
function verticallySeparated(x: number, z: number, w: number, d: number, yaw: number, roadSurfaceY: number): boolean {
  const { minY, maxY } = footprintTerrain(x, z, w, d, yaw);
  const foundationBottom = minY - 0.8;
  const roofTop = maxY + MAX_HOUSE_HEIGHT_M;
  return roadSurfaceY > roofTop + 0.5 || roadSurfaceY + 1.8 < foundationBottom;
}

/** Lateral push needed to clear one carriageway with the final foundation, or 0. */
function roadDeficit(x: number, z: number, w: number, d: number, yaw: number, r: RoadSegment): { deficit: number; nx: number; nz: number; px: number; pz: number } {
  const dx = r.x2 - r.x1, dz = r.z2 - r.z1;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) return { deficit: 0, nx: 0, nz: 0, px: r.x1, pz: r.z1 };
  const t = Math.max(0, Math.min(1, ((x - r.x1) * dx + (z - r.z1) * dz) / l2));
  const px = r.x1 + t * dx, pz = r.z1 + t * dz;
  let nx = x - px, nz = z - pz;
  const dist = Math.hypot(nx, nz);
  if (dist > 40) return { deficit: 0, nx: 0, nz: 0, px, pz };
  if (dist < 1e-8) { nx = -dz / Math.sqrt(l2); nz = dx / Math.sqrt(l2); }
  else { nx /= dist; nz /= dist; }
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const support = Math.abs(nx * c - nz * s) * (w + 0.12) / 2 + Math.abs(nx * s + nz * c) * (d + 0.12) / 2;
  const deficit = r.width / 2 + support + 1.2 - dist;
  return { deficit: deficit > 1e-6 ? deficit : 0, nx, nz, px, pz };
}

/** Every carriageway clears the final foundation, in XZ and in height. */
export function roadsClear(x: number, z: number, w: number, d: number, yaw: number, roads: RoadSegment[]): boolean {
  for (const r of roads) {
    const { deficit, px, pz } = roadDeficit(x, z, w, d, yaw, r);
    if (deficit <= 0) continue;
    const roadY = getBridgeDeckHeight(px, pz) ?? getTerrainHeight(x, z);
    if (verticallySeparated(x, z, w, d, yaw, roadY)) continue;
    return false;
  }
  return true;
}

/** Clearance of the final foundation, not input dimensions. Move a conflicting house
 * away from the carriageway, retaining the building rather than dropping it. The
 * support-function bound is conservative at segment ends, with a 1.2 m verge. A road
 * that merely passes over a bridge deck or through a cutting above/below the house's
 * height envelope does not displace it. */
export function clearHouseRoads(x: number, z: number, w: number, d: number, yaw: number, roads: RoadSegment[]): { x: number; z: number } {
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (const r of roads) {
      const { deficit, nx, nz, px, pz } = roadDeficit(x, z, w, d, yaw, r);
      if (deficit <= 0) continue;
      const roadY = getBridgeDeckHeight(px, pz) ?? getTerrainHeight(x, z);
      if (verticallySeparated(x, z, w, d, yaw, roadY)) continue;
      x += nx * deficit; z += nz * deficit; moved = true;
    }
    if (!moved) break;
  }
  return { x, z };
}
