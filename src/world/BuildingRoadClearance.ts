import roads from './collisionRoads.json';
import { CHUNK_SIZE, ROADS, type RoadSegment } from './mapData';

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

/** Clearance of the final foundation, not input dimensions. Move a conflicting house
 * away from the carriageway, retaining the building rather than dropping it. The
 * support-function bound is conservative at segment ends, with a 1.2 m verge. */
export function clearHouseRoads(x: number, z: number, w: number, d: number, yaw: number, roads: RoadSegment[]): { x: number; z: number } {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (const r of roads) {
      const dx = r.x2 - r.x1, dz = r.z2 - r.z1;
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-8) continue;
      const t = Math.max(0, Math.min(1, ((x - r.x1) * dx + (z - r.z1) * dz) / l2));
      let nx = x - r.x1 - t * dx, nz = z - r.z1 - t * dz;
      const dist = Math.hypot(nx, nz);
      if (dist > 40) continue;
      if (dist < 1e-8) { nx = -dz / Math.sqrt(l2); nz = dx / Math.sqrt(l2); }
      else { nx /= dist; nz /= dist; }
      const support = Math.abs(nx * c - nz * s) * (w + 0.12) / 2 + Math.abs(nx * s + nz * c) * (d + 0.12) / 2;
      const deficit = r.width / 2 + support + 1.2 - dist;
      if (deficit > 1e-6) { x += nx * deficit; z += nz * deficit; moved = true; }
    }
    if (!moved) break;
  }
  return { x, z };
}
