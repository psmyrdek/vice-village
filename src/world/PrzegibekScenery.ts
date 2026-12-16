import * as THREE from 'three';
import {
  ColliderBox,
  LOWER_LAKE_LEVEL,
  LOWER_LAKE_POLYGON,
  PRZEGIBEK_ROUTE,
  PRZEGIBEK_SUMMIT,
  ROAD_SURFACE_LIFT,
  SUMMIT_PAD_RADIUS,
  getSummitBedY,
} from './mapData';
import { createWaterMaterial } from './ProceduralSurfaces';

/**
 * Static scenery of the Przegibek corridor:
 *  - Jezioro Międzybrodzkie, its own (lower) water surface below Zapora w Tresnej,
 *  - the paved turnaround at Przełęcz Przegibek with a wooden pass sign, a trail signpost,
 *    benches and a timber barrier where the game's road ends.
 */
export function buildPrzegibekScenery(): { group: THREE.Group; colliders: ColliderBox[] } {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];
  group.add(buildLowerLake());
  buildSummit(group, colliders);
  return { group, colliders };
}

function buildLowerLake(): THREE.Object3D {
  if (LOWER_LAKE_POLYGON.length < 3) return new THREE.Group();
  // Shape in (x, -z) so that rotating onto the ground plane lands on world (x, z)
  const shape = new THREE.Shape(LOWER_LAKE_POLYGON.map(([x, z]) => new THREE.Vector2(x, -z)));
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  const mat = createWaterMaterial({
    color: 0x1b7fa3,
    roughness: 0.18,
    metalness: 0.42,
    transparent: true,
    opacity: 0.88,
  });
  const mesh = new THREE.Mesh(geo, mat);
  // Same offset below the shore line as Jezioro Żywieckie's plane (SHORE_Y vs -0.35)
  mesh.position.y = LOWER_LAKE_LEVEL - 0.35;
  mesh.receiveShadow = true;
  return mesh;
}

function makeSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 224;
  const ctx = canvas.getContext('2d')!;
  // Varnished timber board
  const grad = ctx.createLinearGradient(0, 0, 0, 224);
  grad.addColorStop(0, '#8a5a2b');
  grad.addColorStop(1, '#6b4220');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 224);
  ctx.strokeStyle = 'rgba(40, 22, 8, 0.35)';
  ctx.lineWidth = 2;
  for (let y = 18; y < 224; y += 26) {
    ctx.beginPath();
    ctx.moveTo(0, y + Math.sin(y) * 3);
    ctx.bezierCurveTo(170, y - 4, 340, y + 5, 512, y);
    ctx.stroke();
  }
  ctx.strokeStyle = '#3b2412';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 502, 214);
  ctx.fillStyle = '#fdf6e3';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 46px sans-serif';
  ctx.fillText('PRZEŁĘCZ', 256, 62);
  ctx.fillText('PRZEGIBEK', 256, 116);
  ctx.font = '700 34px sans-serif';
  ctx.fillText('663 m n.p.m.', 256, 176);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeTrailTexture(color: string, label: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 0, 256, 64);
  // White-colour-white trail mark
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(10, 12, 36, 40);
  ctx.fillStyle = color;
  ctx.fillRect(10, 25, 36, 14);
  ctx.fillStyle = '#111827';
  ctx.font = '700 24px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 58, 33);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildSummit(group: THREE.Group, colliders: ColliderBox[]): void {
  const n = PRZEGIBEK_ROUTE.length;
  if (n < 2) return;
  const [sx, sz] = PRZEGIBEK_SUMMIT;
  const y0 = getSummitBedY();
  // Direction the road arrives in (forward), and its right-hand side
  const [px, pz] = PRZEGIBEK_ROUTE[Math.max(0, n - 4)];
  const fl = Math.hypot(sx - px, sz - pz) || 1;
  const fx = (sx - px) / fl;
  const fz = (sz - pz) / fl;
  const rx = -fz;
  const rz = fx;
  const at = (f: number, r: number): [number, number] => [sx + fx * f + rx * r, sz + fz * f + rz * r];
  const yaw = Math.atan2(fx, fz); // object local +Z along the arrival direction

  // Paved turnaround (the terrain under it is level at y0, see przegibekCorridor.ts)
  const padGeo = new THREE.CircleGeometry(SUMMIT_PAD_RADIUS - 0.4, 48);
  padGeo.rotateX(-Math.PI / 2);
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x55585d,
    roughness: 0.93,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const pad = new THREE.Mesh(padGeo, padMat);
  pad.position.set(sx, y0 + ROAD_SURFACE_LIFT.main + 0.01, sz); // just over the road that ends on it
  pad.receiveShadow = true;
  group.add(pad);

  const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a4f2a, roughness: 0.85 });
  const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x4a2f18, roughness: 0.9 });
  const addCollider = (x: number, z: number, half: number, label: string) =>
    colliders.push({ minX: x - half, maxX: x + half, minZ: z - half, maxZ: z + half, label });

  // Pass sign: two posts and a board facing the arriving driver, on the left side of the pad
  const [signX, signZ] = at(4, -SUMMIT_PAD_RADIUS - 2.5);
  const sign = new THREE.Group();
  sign.position.set(signX, y0, signZ);
  sign.rotation.y = yaw + Math.PI; // board faces back down the road
  for (const side of [-1.35, 1.35]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.2, 0.22), darkWoodMat);
    post.position.set(side, 1.6, 0);
    post.castShadow = true;
    sign.add(post);
  }
  const boardMat = new THREE.MeshStandardMaterial({ map: makeSignTexture(), roughness: 0.7 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.4, 0.12), [
    woodMat,
    woodMat,
    woodMat,
    woodMat,
    boardMat,
    woodMat,
  ]);
  board.position.set(0, 2.35, 0.1);
  board.castShadow = true;
  sign.add(board);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.12, 0.6), darkWoodMat);
  roof.position.set(0, 3.15, 0.05);
  sign.add(roof);
  group.add(sign);
  addCollider(signX, signZ, 1.6, 'Przełęcz Przegibek');

  // Trail signpost (yellow boards with trail marks), right side of the pad
  const [postX, postZ] = at(-2, SUMMIT_PAD_RADIUS + 2.5);
  const signpost = new THREE.Group();
  signpost.position.set(postX, y0, postZ);
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, 3, 8),
    new THREE.MeshStandardMaterial({ color: 0x9ca3af, metalness: 0.5, roughness: 0.5 })
  );
  pole.position.y = 1.5;
  signpost.add(pole);
  const trails: Array<[string, string, number]> = [
    ['#dc2626', 'Magurka', 0.6],
    ['#16a34a', 'Straconka', -1.1],
    ['#2563eb', 'Międzybrodzie', 2.3],
  ];
  trails.forEach(([color, label, angle], i) => {
    const arrow = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.3, 0.04), [
      woodMat,
      woodMat,
      woodMat,
      woodMat,
      new THREE.MeshStandardMaterial({ map: makeTrailTexture(color, label), roughness: 0.6 }),
      new THREE.MeshStandardMaterial({ map: makeTrailTexture(color, label), roughness: 0.6 }),
    ]);
    const holder = new THREE.Group();
    holder.position.y = 2.65 - i * 0.36;
    holder.rotation.y = angle;
    arrow.position.x = 0.68;
    holder.add(arrow);
    signpost.add(holder);
  });
  group.add(signpost);
  addCollider(postX, postZ, 0.35, 'Drogowskaz');

  // Benches on the right edge, looking out over the valley
  for (const f of [6, 11]) {
    const [bx, bz] = at(f, SUMMIT_PAD_RADIUS + 1.8);
    const bench = new THREE.Group();
    bench.position.set(bx, y0, bz);
    bench.rotation.y = yaw + Math.PI / 2;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.08, 0.45), woodMat);
    seat.position.y = 0.45;
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.4, 0.06), woodMat);
    back.position.set(0, 0.75, -0.22);
    bench.add(seat, back);
    for (const lx of [-0.75, 0.75]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.45, 0.4), darkWoodMat);
      leg.position.set(lx, 0.22, 0);
      bench.add(leg);
    }
    group.add(bench);
    addCollider(bx, bz, 0.9, 'Ławka');
  }

  // Timber barrier across the far side of the pad: the drivable road ends at the pass
  const railMat = woodMat;
  const barrier = new THREE.Group();
  const arcCount = 9;
  const arcR = SUMMIT_PAD_RADIUS + 0.8;
  let prev: THREE.Vector3 | null = null;
  for (let k = 0; k < arcCount; k++) {
    const a = -1.0 + (2.0 * k) / (arcCount - 1); // radians either side of straight ahead
    const ox = Math.cos(a);
    const oz = Math.sin(a);
    const wx = sx + (fx * ox + rx * oz) * arcR;
    const wz = sz + (fz * ox + rz * oz) * arcR;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 1.1, 7), darkWoodMat);
    post.position.set(wx, y0 + 0.55, wz);
    post.castShadow = true;
    barrier.add(post);
    addCollider(wx, wz, 0.45, 'Barierka');
    const cur = new THREE.Vector3(wx, y0 + 0.85, wz);
    if (prev) {
      const len = cur.distanceTo(prev);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, len), railMat);
      rail.position.copy(cur).add(prev).multiplyScalar(0.5);
      rail.lookAt(cur);
      barrier.add(rail);
      // Fill the gap between posts so the car cannot slip through
      const mid = rail.position;
      addCollider(mid.x, mid.z, 0.6, 'Barierka');
    }
    prev = cur;
  }
  group.add(barrier);
}
