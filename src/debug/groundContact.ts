import * as THREE from 'three';
import type { DebugHost } from './DebugApi';
import { CORRIDORS, corridorById } from '../world/corridors';

/** The road of corridor `id` (przegibek, zar, kocierz) from metre `from` to metre `to`, a point every 2 m. */
export function corridorStretch(id: string, from: number, to: number): Array<[number, number]> {
  const route = corridorById(id)?.route;
  if (!route) throw new Error(`No road "${id}" (${CORRIDORS.map((c) => c.id).join(', ')})`);
  const out: Array<[number, number]> = [];
  let s = 0;
  let next = from;
  for (let i = 0; i < route.length - 1; i++) {
    const [ax, az] = route[i];
    const [bx, bz] = route[i + 1];
    const l = Math.hypot(bx - ax, bz - az);
    while (next <= s + l && next <= to) {
      const t = (next - s) / l;
      out.push([ax + (bx - ax) * t, az + (bz - az) * t]);
      next += 2;
    }
    s += l;
  }
  if (out.length < 2) throw new Error('That stretch of the road is empty');
  return out;
}

const ray = new THREE.Raycaster();
const down = new THREE.Vector3(0, -1, 0);
const centre = new THREE.Vector3();

/**
 * Each contact of the active mover against the highest drawn ground under it (road, terrain,
 * pavement, deck): `gap` in metres, + floating, - sunk. `road`: the same against the asphalt alone.
 */
export function groundContacts(host: DebugHost) {
  const movers = new Set(host.getMoverRoots());
  const contacts = host.getContacts();
  const at = contacts[0];
  const meshes: THREE.Mesh[] = [];
  const visit = (o: THREE.Object3D): void => {
    // The horizon is painted first and everything else over it (renderOrder below -25)
    if (!o.visible || movers.has(o) || o.renderOrder < -25) return;
    if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && !(o instanceof THREE.SkinnedMesh)) {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const geo = o.geometry as THREE.BufferGeometry;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      const { center, radius } = geo.boundingSphere!;
      centre.copy(center).applyMatrix4(o.matrixWorld);
      const reach = radius * o.matrixWorld.getMaxScaleOnAxis() + 3;
      if (!m.transparent && m.depthWrite && Math.hypot(centre.x - at.x, centre.z - at.z) < reach) meshes.push(o);
    }
    for (const c of o.children) visit(c);
  };
  visit(host.scene);
  return contacts.map((p) => {
    ray.set(new THREE.Vector3(p.x, p.y + 0.7, p.z), down);
    ray.far = 3;
    const hits = ray.intersectObjects(meshes, false).filter((h) => h.face && Math.abs(h.face.normal.y) > 0.5);
    const asphalt = hits.find((h) => h.object.name === 'road-surface');
    return {
      x: p.x, y: p.y, z: p.z,
      on: hits[0] ? hits[0].object.name || hits[0].object.parent?.name || 'unnamed' : null,
      gap: hits[0] ? p.y - hits[0].point.y : null,
      road: asphalt ? p.y - asphalt.point.y : null,
    };
  });
}
