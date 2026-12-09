import * as THREE from 'three';
import {
  ColliderBox,
  LANDMARKS,
  ROADS,
  ROAD_SURFACE_LIFT,
  getTerrainHeight,
  isPointInPlaza,
  pointToSegmentDistance,
} from './mapData';

export interface BikeSlot {
  x: number;
  z: number;
  /** Vehicle heading convention: forward = (-sin h, -cos h). */
  heading: number;
}

export interface BikeRackResult {
  group: THREE.Group;
  slots: BikeSlot[];
}

/** OSP fire station footprint (BuildingBuilder.buildOspHero): 16 m wide, 11.2 m deep. */
const OSP_W = 16;
const OSP_D = 11.2;

/**
 * Galvanised comb bike rack on the OSP Zarzecze apron, just right of the personnel door at
 * the front of the strażnica, with one slot per parked bike (plus a spare).
 *
 * The station's pose is read back from its collider (centre) and, like BuildingBuilder does,
 * its front faces the nearest road, so the rack follows the building if the hero moves.
 */
export function buildOspBikeRack(colliders: ColliderBox[], slotCount = 3): BikeRackResult {
  const group = new THREE.Group();
  const osp = colliders.find((c) => c.label === 'OSP Zarzecze');
  const lm = LANDMARKS.find((l) => l.id === 'way-198736242');
  const cx = osp ? (osp.minX + osp.maxX) / 2 : lm?.x ?? -234.6;
  const cz = osp ? (osp.minZ + osp.maxZ) / 2 : lm?.z ?? 246.9;

  // Front (+Z local) faces the nearest road point, as in ensureHeroRoadClearance()
  let best = Infinity;
  let nx = cx;
  let nz = cz - 1;
  for (const r of ROADS) {
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const lenSq = dx * dx + dz * dz || 1;
    const t = THREE.MathUtils.clamp(((cx - r.x1) * dx + (cz - r.z1) * dz) / lenSq, 0, 1);
    const px = r.x1 + t * dx;
    const pz = r.z1 + t * dz;
    const d = pointToSegmentDistance(cx, cz, r.x1, r.z1, r.x2, r.z2);
    if (d < best) {
      best = d;
      nx = px;
      nz = pz;
    }
  }
  const fa = Math.atan2(nx - cx, nz - cz);
  // Local -> world: +X right = (cos fa, -sin fa), +Z front = (sin fa, cos fa)
  const toWorld = (lx: number, lz: number): [number, number] => [
    cx + Math.cos(fa) * lx + Math.sin(fa) * lz,
    cz - Math.sin(fa) * lx + Math.cos(fa) * lz,
  ];
  const surfaceY = (x: number, z: number): number =>
    getTerrainHeight(x, z) + (isPointInPlaza(x, z) ? ROAD_SURFACE_LIFT.secondary : 0);

  // Bikes stand nose-in toward the facade, right of the door (door at local x = 6.0)
  const slotLz = OSP_D / 2 + 1.3;
  const slots: BikeSlot[] = [];
  const slotXs: number[] = [];
  for (let i = 0; i < slotCount; i++) {
    const lx = 7.4 + i * 0.9;
    slotXs.push(lx);
    const [x, z] = toWorld(lx, slotLz);
    slots.push({ x, z, heading: fa });
  }

  // Rack frame in the station's local frame, at the front wheels
  const rackLz = slotLz - 0.55;
  const firstX = slotXs[0] - 0.55;
  const lastX = slotXs[slotXs.length - 1] + 0.55;
  const [rx, rz] = toWorld((firstX + lastX) / 2, rackLz);
  group.position.set(rx, surfaceY(rx, rz), rz);
  group.rotation.y = fa;

  const steel = new THREE.MeshStandardMaterial({ color: 0xa8b0b8, metalness: 0.75, roughness: 0.38 });
  const len = lastX - firstX;
  const tube = (a: THREE.Vector3, b: THREE.Vector3, r = 0.022): void => {
    const d = new THREE.Vector3().subVectors(b, a);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), 8), steel);
    m.position.copy(a).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    m.castShadow = true;
    group.add(m);
  };
  const half = len / 2;
  // Two long rails and end feet
  for (const y of [0.06, 0.34]) {
    tube(new THREE.Vector3(-half, y, -0.12), new THREE.Vector3(half, y, -0.12));
    tube(new THREE.Vector3(-half, y, 0.12), new THREE.Vector3(half, y, 0.12));
  }
  for (const x of [-half, half]) {
    tube(new THREE.Vector3(x, 0, -0.22), new THREE.Vector3(x, 0, 0.22), 0.03);
    tube(new THREE.Vector3(x, 0, -0.12), new THREE.Vector3(x, 0.34, -0.12));
    tube(new THREE.Vector3(x, 0, 0.12), new THREE.Vector3(x, 0.34, 0.12));
  }
  // Front-wheel loops (one inverted U each side of every slot)
  for (const lx of slotXs) {
    const x = lx - (firstX + lastX) / 2;
    for (const side of [-0.065, 0.065]) {
      const xx = x + side;
      tube(new THREE.Vector3(xx, 0.04, -0.2), new THREE.Vector3(xx, 0.52, -0.2), 0.014);
      tube(new THREE.Vector3(xx, 0.04, 0.2), new THREE.Vector3(xx, 0.52, 0.2), 0.014);
      tube(new THREE.Vector3(xx, 0.52, -0.2), new THREE.Vector3(xx, 0.52, 0.2), 0.014);
    }
  }

  // Small blue sign with a white bicycle on a post at the end of the rack
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 7;
  ctx.strokeRect(6, 6, 116, 116);
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(38, 80, 18, 0, Math.PI * 2);
  ctx.arc(90, 80, 18, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(38, 80);
  ctx.lineTo(56, 52);
  ctx.lineTo(82, 52);
  ctx.lineTo(90, 80);
  ctx.moveTo(56, 52);
  ctx.lineTo(64, 80);
  ctx.lineTo(82, 52);
  ctx.moveTo(52, 44);
  ctx.lineTo(62, 44);
  ctx.moveTo(80, 52);
  ctx.lineTo(76, 40);
  ctx.lineTo(86, 40);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const signMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 });
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.9, 8), steel);
  post.position.set(half + 0.35, 0.95, 0.1);
  post.castShadow = true;
  group.add(post);
  const sign = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.03), [steel, steel, steel, steel, signMat, steel]);
  sign.position.set(half + 0.35, 1.72, 0.13);
  group.add(sign);

  return { group, slots };
}
