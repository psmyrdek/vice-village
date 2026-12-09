import type { ColliderBox } from './mapData';

export interface Contact { nx: number; nz: number; depth: number }
const scratch: Contact = { nx: 0, nz: 0, depth: 0 };

/** Exact circle versus rectangle (or circle-when-box.circle, e.g. tree trunks), with cached
 * yaw and an allocation-free broad phase. Result is scratch storage: consume before the next
 * call. y is mover's body centre. */
export function circleBoxContact(x: number, z: number, radius: number, box: ColliderBox, y?: number): Contact | null {
  if (x + radius < box.minX || x - radius > box.maxX || z + radius < box.minZ || z - radius > box.maxZ) return null;
  if (y !== undefined && ((box.minY !== undefined && y + radius < box.minY) ||
      (box.maxY !== undefined && y - radius > box.maxY))) return null;
  if (box.circle !== undefined) {
    // Round solid: the exact contact is circle-circle, with no corner wedge to block.
    const cx = (box.minX + box.maxX) / 2, cz = (box.minZ + box.maxZ) / 2;
    const dx = x - cx, dz = z - cz;
    const d2 = dx * dx + dz * dz;
    const rr = radius + box.circle;
    if (d2 >= rr * rr) return null;
    const d = Math.sqrt(d2);
    if (d > 1e-9) {
      scratch.nx = dx / d; scratch.nz = dz / d; scratch.depth = rr - d;
    } else {
      scratch.nx = 0; scratch.nz = 1; scratch.depth = rr;
    }
    return scratch;
  }
  const o = box.oriented;
  const cos = o?.cos ?? 1, sin = o?.sin ?? 0;
  const cx = o?.x ?? (box.minX + box.maxX) / 2;
  const cz = o?.z ?? (box.minZ + box.maxZ) / 2;
  const hw = o?.halfW ?? (box.maxX - box.minX) / 2;
  const hd = o?.halfD ?? (box.maxZ - box.minZ) / 2;
  const rx = x - cx, rz = z - cz;
  const lx = rx * cos - rz * sin, lz = rx * sin + rz * cos;
  const dx = lx - Math.max(-hw, Math.min(hw, lx));
  const dz = lz - Math.max(-hd, Math.min(hd, lz));
  const d2 = dx * dx + dz * dz;
  if (d2 >= radius * radius) return null;
  let nx: number, nz: number, depth: number;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    nx = dx / d; nz = dz / d; depth = radius - d;
  } else if (hw - Math.abs(lx) < hd - Math.abs(lz)) {
    nx = lx >= 0 ? 1 : -1; nz = 0; depth = hw - Math.abs(lx) + radius;
  } else {
    nx = 0; nz = lz >= 0 ? 1 : -1; depth = hd - Math.abs(lz) + radius;
  }
  scratch.nx = nx * cos + nz * sin;
  scratch.nz = -nx * sin + nz * cos;
  scratch.depth = depth;
  return scratch;
}

export function rotatedBox(x: number, z: number, w: number, d: number, yaw: number, sourceId?: string): ColliderBox {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const ex = (w * Math.abs(cos) + d * Math.abs(sin)) / 2;
  const ez = (w * Math.abs(sin) + d * Math.abs(cos)) / 2;
  return { minX: x - ex, maxX: x + ex, minZ: z - ez, maxZ: z + ez, sourceId,
    oriented: { x, z, halfW: w / 2, halfD: d / 2, cos, sin } };
}
