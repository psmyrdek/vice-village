import * as THREE from 'three';
import { getShoreXAtZ, getTerrainHeight, isPointInLake, signedLakeDistance, waterBodyAt } from './mapData';
import { getWaterSurfaceY } from './lakeWater';
import { LOWER_LAKE_LEVEL } from './przegibekCorridor';
import { WaterFx } from '../vehicle/WaterFx';
import { CircleObstacle } from '../vehicle/WalkerPhysics';

interface Buoy {
  mesh: THREE.Object3D;
  x: number;
  z: number;
  phase: number;
}

interface Cruiser {
  group: THREE.Group;
  heel: THREE.Group;
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  /** Ellipse axis rotation (a narrow lake needs the loop along it). */
  cosR: number;
  sinR: number;
  /** Angular speed (rad/s) around the loop; sign = direction. */
  omega: number;
  angle: number;
  foamTimer: number;
  circle: CircleObstacle;
  circle2: CircleObstacle;
}

interface Floater {
  group: THREE.Group;
  x: number;
  z: number;
  yaw: number;
  phase: number;
}

/** A swimming area off one of the basin's beaches: buoys (instanced) and the rope between them. */
interface SwimArea {
  pts: Array<[number, number]>;
  phases: number[];
  red: THREE.InstancedMesh;
  white: THREE.InstancedMesh;
  rope: THREE.LineSegments;
  ropeIdx: Array<[number, number]>;
}

/** Everything at one place on the water, shown and updated only while someone is near enough to see it. */
interface Anchor {
  x: number;
  z: number;
  group: THREE.Group;
  cruisers: Cruiser[];
  floaters: Floater[];
  swim: SwimArea | null;
  circles: CircleObstacle[];
  near: boolean;
}

/** Water surface at (x, z): the animated plane of Jezioro Żywieckie, or Jezioro Międzybrodzkie's own level below the dam. */
function waterY(x: number, z: number, t: number): number {
  if (waterBodyAt(x, z) === 'miedzybrodzkie') return LOWER_LAKE_LEVEL - 0.35 + Math.sin(x * 0.05 + t * 1.3) * 0.05 + Math.cos(z * 0.04 + t * 1.1) * 0.04;
  return getWaterSurfaceY(x, z, t);
}

/** Open water around (x, z): water there and `margin` m out in four directions (either lake). */
function openWater(x: number, z: number, margin: number): boolean {
  if (!isPointInLake(x, z)) return false;
  return isPointInLake(x + margin, z) && isPointInLake(x - margin, z) && isPointInLake(x, z + margin) && isPointInLake(x, z - margin);
}

/** The places on both lakes where boats sail (anchor, boats, preferred loop size). */
const SAILING: Array<{ x: number; z: number; boats: number; rx: number; rz: number; sails: number[] }> = [
  // Zatoka w Oczkowie: the bay north-east of the bridge, sailing clubs on its shore
  { x: 3500, z: -1150, boats: 2, rx: 150, rz: 110, sails: [0xffffff, 0xfacc15] },
  // Off the beach at Zadziele
  { x: 2700, z: 650, boats: 1, rx: 170, rz: 120, sails: [0xf97316] },
  // The north basin by Tresna and its marinas, up to the dam
  { x: 2750, z: -2350, boats: 2, rx: 160, rz: 120, sails: [0xffffff, 0x22c55e] },
  // Jezioro Międzybrodzkie (narrow: small loops along it)
  { x: 1950, z: -6900, boats: 1, rx: 90, rz: 45, sails: [0xffffff] },
  { x: 1500, z: -8400, boats: 1, rx: 90, rz: 45, sails: [0x60a5fa] },
];

/** Beaches with a buoyed swimming area and pedalos (Zadziele, Oczków). */
/** Beaches of the basin (the landmarks'), where the swimming areas and the beach-goers are. */
export const BEACHES: Array<{ id: string; x: number; z: number; pedalos: number[] }> = [
  { id: 'lm-zadziele', x: 3080, z: 680, pedalos: [0xfacc15, 0x22c55e] },
  { id: 'lm-oczkow', x: 3560, z: -1020, pedalos: [0x38bdf8] },
];

const shoreCache = new Map<string, { x: number; z: number; wx: number; wz: number } | null>();

/**
 * The beach for a place: the nearest dry shore (within 520 m) off which open water is wide
 * enough for a whole buoyed swimming area (68 m along the shore, 45 m out; a narrow inlet is
 * passed over), and the unit direction to the water. One answer for the swimming area
 * (LakeLife) and the people on the beach (lifePlaces → Villagers), so they are in one place.
 */
export function beachShore(x: number, z: number): { x: number; z: number; wx: number; wz: number } | null {
  const key = `${Math.round(x)},${Math.round(z)}`;
  if (shoreCache.has(key)) return shoreCache.get(key)!;
  let res: { x: number; z: number; wx: number; wz: number } | null = null;
  for (let r = 0; r <= 520 && !res; r += 10) {
    const steps = Math.max(32, Math.round(r / 8));
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * Math.PI * 2;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (!isPointInLake(px, pz)) continue;
      // The water's edge here, met from any side (the shore need not face the place)
      for (let h = 0; h < 16 && !res; h++) {
        const ha = (h / 16) * Math.PI * 2;
        const hx = Math.cos(ha);
        const hz = Math.sin(ha);
        // back onto the last dry ground: the area is laid out from there
        let sx = px;
        let sz = pz;
        let guard = 0;
        while (isPointInLake(sx, sz) && guard++ < 40) {
          sx -= hx * 2;
          sz -= hz * 2;
        }
        if (isPointInLake(sx, sz)) continue;
        // Open water off it for the whole buoyed area, side lines included (not an inlet or a bay's tip)
        const wet = (out: number, lat: number): boolean => isPointInLake(sx + hx * out - hz * lat, sz + hz * out + hx * lat);
        if (!openWater(sx + hx * 28, sz + hz * 28, 20)) continue;
        if (!(wet(45, -34) && wet(45, 34) && wet(8, -32) && wet(8, 32) && wet(25, -32) && wet(25, 32))) continue;
        res = { x: sx, z: sz, wx: hx, wz: hz };
      }
      if (res) break;
    }
  }
  shoreCache.set(key, res);
  return res;
}

/** Swimming area off the beach south of Przystań „Halny”: z range and outer x. */
const SWIM_Z0 = -103;
const SWIM_Z1 = -38;
const SWIM_OUTER_X = 484;

/**
 * Life on both lakes: off Zarzecze a buoyed swimming area with a KĄPIELISKO sign, two pedalos
 * (rowerki wodne) by the shore and sailboats from the Halny club; the same at every real place on
 * the water (SAILING, BEACHES): boats in Zatoka w Oczkowie, off Zadziele and by Tresna's marinas,
 * on Jezioro Międzybrodzkie at its own lower level, swimming areas and pedalos at the beaches of
 * Zadziele and Oczków. Each loop and beach is fitted to the real water at load (isPointInLake(),
 * both lakes), so nothing sails over land. Sailboats tack around slow loops, heeled over, leaving
 * a light wake; a place far from the viewer is hidden and only its boats' positions advance.
 */
export class LakeLife {
  public readonly group = new THREE.Group();
  private readonly buoys: Buoy[] = [];
  private readonly cruisers: Cruiser[] = [];
  private readonly floaters: Floater[] = [];
  private readonly rope: THREE.LineSegments;
  private readonly ropeBase: Float32Array;
  private readonly staticCircles: CircleObstacle[] = [];
  private readonly circles: CircleObstacle[] = [];
  private readonly anchors: Anchor[] = [];
  private readonly buoyRed = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
  private readonly buoyWhite = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
  private readonly buoyMatrix = new THREE.Matrix4();

  constructor() {
    // --- Swimming area buoys (red / white), joined by a floating rope ---
    const red = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
    const white = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 });
    const buoyGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const bigBuoyGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.7, 10);
    const outline: Array<[number, number]> = [];
    const step = 4.5;
    const shoreAt = (z: number) => getShoreXAtZ(z) + 9;
    for (let x = shoreAt(SWIM_Z0); x < SWIM_OUTER_X; x += step) outline.push([x, SWIM_Z0]);
    for (let z = SWIM_Z0; z < SWIM_Z1; z += step) outline.push([SWIM_OUTER_X, z]);
    for (let x = SWIM_OUTER_X; x > shoreAt(SWIM_Z1); x -= step) outline.push([x, SWIM_Z1]);
    outline.push([shoreAt(SWIM_Z1), SWIM_Z1]);

    const ropePts: number[] = [];
    outline.forEach(([x, z], i) => {
      const corner = (x === SWIM_OUTER_X && (z === SWIM_Z0 || Math.abs(z - SWIM_Z1) < step)) || i === 0 || i === outline.length - 1;
      const mesh = new THREE.Mesh(corner ? bigBuoyGeo : buoyGeo, corner ? yellow : i % 2 ? red : white);
      mesh.castShadow = true;
      this.group.add(mesh);
      this.buoys.push({ mesh, x, z, phase: Math.random() * Math.PI * 2 });
      this.staticCircles.push({ x, z, r: corner ? 0.4 : 0.3 });
      if (i > 0) {
        const [px, pz] = outline[i - 1];
        ropePts.push(px, -0.33, pz, x, -0.33, z);
      }
    });
    const ropeGeo = new THREE.BufferGeometry();
    this.ropeBase = new Float32Array(ropePts);
    ropeGeo.setAttribute('position', new THREE.Float32BufferAttribute(ropePts, 3));
    this.rope = new THREE.LineSegments(ropeGeo, new THREE.LineBasicMaterial({ color: 0xf1f5f9 }));
    this.rope.frustumCulled = false;
    this.group.add(this.rope);

    this.buildBeachSign();

    // --- Pedalos moored in the shallows just north of the swimming area ---
    for (const [z, color, yaw] of [
      [-108.5, 0xfacc15, 0.25],
      [-111.8, 0x38bdf8, -0.15],
    ] as Array<[number, number, number]>) {
      const x = getShoreXAtZ(z) + 12;
      const g = this.createPedalo(color);
      g.position.set(x, -0.3, z);
      g.rotation.y = Math.PI / 2 + yaw;
      this.group.add(g);
      this.floaters.push({ group: g, x, z, yaw: Math.PI / 2 + yaw, phase: Math.random() * 6 });
      this.staticCircles.push({ x: x + 0.9, z, r: 1.0 }, { x: x - 0.9, z, r: 1.0 });
    }

    // --- Sailboats of the Halny club on slow loops offshore ---
    const loops: Array<[number, number, number, number, number, number, number]> = [
      // cx, cz, rx, rz, speed m/s, sail colour, start angle
      [950, -300, 150, 200, 3.2, 0xffffff, 0.3],
      [900, 120, 170, 140, -2.6, 0xfb7185, 2.1],
      [1250, -600, 180, 120, 3.6, 0x38bdf8, 4.0],
    ];
    for (const [cx, cz, rx, rz, speed, sail, a0] of loops) {
      if (!this.loopIsOpenWater(cx, cz, rx, rz)) continue;
      const { group, heel } = this.createCruiser(sail);
      this.group.add(group);
      const circle = { x: cx, z: cz, r: 1.1 };
      const circle2 = { x: cx, z: cz, r: 1.1 };
      this.cruisers.push({
        group,
        heel,
        cx,
        cz,
        rx,
        rz,
        cosR: 1,
        sinR: 0,
        omega: speed / ((rx + rz) / 2),
        angle: a0,
        foamTimer: 0,
        circle,
        circle2,
      });
    }

    // The same life at every real place on the water, not only off Zarzecze
    for (const a of SAILING) this.addSailing(a);
    for (const b of BEACHES) this.addBeach(b.x, b.z, b.pedalos);
  }

  private anchorAt(x: number, z: number): Anchor {
    const anchor: Anchor = { x, z, group: new THREE.Group(), cruisers: [], floaters: [], swim: null, circles: [], near: true };
    this.group.add(anchor.group);
    this.anchors.push(anchor);
    return anchor;
  }

  /** Finds open water near the anchor big enough for the loops, then puts the boats on it. */
  private addSailing(cfg: { x: number; z: number; boats: number; rx: number; rz: number; sails: number[] }): void {
    const fits = (cx: number, cz: number, rx: number, rz: number, cosR: number, sinR: number): boolean => {
      for (let k = 0; k < 28; k++) {
        const a = (k / 28) * Math.PI * 2;
        const ex = Math.cos(a) * rx;
        const ez = Math.sin(a) * rz;
        if (!openWater(cx + ex * cosR - ez * sinR, cz + ex * sinR + ez * cosR, 22)) return false;
      }
      return true;
    };
    let found: { cx: number; cz: number; rx: number; rz: number; cosR: number; sinR: number } | null = null;
    for (const scale of [1, 0.7, 0.5]) {
      for (let r = 0; r <= 700 && !found; r += 50) {
        const n = r === 0 ? 1 : Math.max(8, Math.round(r / 40));
        for (let k = 0; k < n && !found; k++) {
          const cx = cfg.x + Math.cos((k / n) * Math.PI * 2) * r;
          const cz = cfg.z + Math.sin((k / n) * Math.PI * 2) * r;
          if (!openWater(cx, cz, 30)) continue;
          for (const rot of [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4]) {
            const cosR = Math.cos(rot);
            const sinR = Math.sin(rot);
            if (fits(cx, cz, cfg.rx * scale, cfg.rz * scale, cosR, sinR)) {
              found = { cx, cz, rx: cfg.rx * scale, rz: cfg.rz * scale, cosR, sinR };
              break;
            }
          }
        }
      }
      if (found) break;
    }
    if (!found) return;
    const anchor = this.anchorAt(found.cx, found.cz);
    for (let b = 0; b < cfg.boats; b++) {
      const { group, heel } = this.createCruiser(cfg.sails[b % cfg.sails.length]);
      anchor.group.add(group);
      const speed = (b % 2 ? -1 : 1) * (2.6 + b * 0.5);
      // Two boats on one place: an inner and an outer loop
      const k = b === 0 ? 1 : 0.62;
      anchor.cruisers.push({
        group,
        heel,
        cx: found.cx,
        cz: found.cz,
        rx: found.rx * k,
        rz: found.rz * k,
        cosR: found.cosR,
        sinR: found.sinR,
        omega: speed / (((found.rx + found.rz) / 2) * k),
        angle: b * 2.4 + cfg.x * 0.001,
        foamTimer: 0,
        circle: { x: found.cx, z: found.cz, r: 1.1 },
        circle2: { x: found.cx, z: found.cz, r: 1.1 },
      });
    }
  }

  /** A beach: the water's edge near (x, z), a buoyed swimming area off it, pedalos in the shallows. */
  private addBeach(x: number, z: number, pedalos: number[]): void {
    const shore = beachShore(x, z);
    if (!shore) return;
    const { x: sx, z: sz, wx, wz } = shore;
    const anchor = this.anchorAt(sx, sz);
    const rx = -wz;
    const rz = wx;
    // Buoy line: out along one side, across, back along the other; only where there is water
    const pts: Array<[number, number]> = [];
    const at = (out: number, lat: number): [number, number] => [sx + wx * out + rx * lat, sz + wz * out + rz * lat];
    for (let o = 6; o < 42; o += 4.5) pts.push(at(o, -30));
    for (let l = -30; l < 30; l += 4.5) pts.push(at(42, l));
    for (let o = 42; o >= 6; o -= 4.5) pts.push(at(o, 30));
    const wet = pts.filter(([px, pz]) => isPointInLake(px, pz));
    if (wet.length >= 6) {
      const geo = new THREE.SphereGeometry(0.22, 10, 8);
      const red = new THREE.InstancedMesh(geo, this.buoyRed, wet.length);
      const white = new THREE.InstancedMesh(geo, this.buoyWhite, wet.length);
      red.count = 0;
      white.count = 0;
      red.castShadow = white.castShadow = true;
      red.frustumCulled = white.frustumCulled = false;
      const ropeIdx: Array<[number, number]> = [];
      for (let i = 1; i < wet.length; i++) {
        const [ax, az] = wet[i - 1];
        const [bx, bz] = wet[i];
        if (Math.hypot(bx - ax, bz - az) < 7) ropeIdx.push([i - 1, i]);
      }
      const ropeGeo = new THREE.BufferGeometry();
      ropeGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(ropeIdx.length * 6), 3));
      const rope = new THREE.LineSegments(ropeGeo, this.rope.material as THREE.LineBasicMaterial);
      rope.frustumCulled = false;
      anchor.group.add(red, white, rope);
      anchor.swim = { pts: wet, phases: wet.map(() => Math.random() * Math.PI * 2), red, white, rope, ropeIdx };
      for (const [px, pz] of wet) anchor.circles.push({ x: px, z: pz, r: 0.3 });
    }
    pedalos.forEach((color, i) => {
      // Beside the swimming area, on whichever side has water
      let [px, pz] = at(13, 35 + i * 3.4);
      if (!isPointInLake(px, pz)) [px, pz] = at(13, -35 - i * 3.4);
      if (!isPointInLake(px, pz)) return;
      const g = this.createPedalo(color);
      const yaw = Math.atan2(-wx, -wz) + (i % 2 ? 0.2 : -0.15);
      g.position.set(px, waterY(px, pz, 0) - 0.05, pz);
      g.rotation.y = yaw;
      anchor.group.add(g);
      anchor.floaters.push({ group: g, x: px, z: pz, yaw, phase: Math.random() * 6 });
      anchor.circles.push({ x: px + rx * 0.9, z: pz + rz * 0.9, r: 1.0 }, { x: px - rx * 0.9, z: pz - rz * 0.9, r: 1.0 });
    });
  }

  /** Every sample of the loop at least 35 m from the shore. */
  private loopIsOpenWater(cx: number, cz: number, rx: number, rz: number): boolean {
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2;
      if (signedLakeDistance(cx + Math.cos(a) * rx, cz + Math.sin(a) * rz) < 35) return false;
    }
    return true;
  }

  private buildBeachSign(): void {
    const z = -70;
    const x = getShoreXAtZ(z) - 7;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 512, 160);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, 512, 22);
    ctx.fillRect(0, 138, 512, 22);
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 64px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KĄPIELISKO', 256, 82);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const wood = new THREE.MeshStandardMaterial({ color: 0x7c5a3a, roughness: 0.9 });
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    const g = new THREE.Group();
    g.position.set(x, getTerrainHeight(x, z), z);
    g.rotation.y = -Math.PI / 2; // face +Z local toward the road (west)
    for (const px of [-0.95, 0.95]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.4, 0.12), wood);
      post.position.set(px, 1.05, 0);
      post.castShadow = true;
      g.add(post);
    }
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.72, 0.06), [wood, wood, wood, wood, face, face]);
    board.position.set(0, 1.9, 0);
    board.castShadow = true;
    g.add(board);
    this.group.add(g);
  }

  private createPedalo(color: number): THREE.Group {
    const g = new THREE.Group();
    const floatMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.45 });
    for (const side of [-0.62, 0.62]) {
      const pontoon = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 2.1, 4, 10), floatMat);
      pontoon.rotation.x = Math.PI / 2;
      pontoon.scale.set(1, 1, 0.75);
      pontoon.position.set(side, 0.12, 0);
      pontoon.castShadow = true;
      g.add(pontoon);
    }
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 1.6), bodyMat);
    deck.position.set(0, 0.36, 0.1);
    deck.castShadow = true;
    g.add(deck);
    for (const side of [-0.32, 0.32]) {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.45), bodyMat);
      seat.position.set(side, 0.62, 0.3);
      g.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.08), bodyMat);
      back.position.set(side, 0.86, 0.54);
      back.rotation.x = -0.2;
      g.add(back);
    }
    const wheelBox = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 14, 1, false, 0, Math.PI), bodyMat);
    wheelBox.rotation.z = Math.PI / 2;
    wheelBox.position.set(0, 0.42, 0.95);
    g.add(wheelBox);
    return g;
  }

  private createCruiser(sailColor: number): { group: THREE.Group; heel: THREE.Group } {
    const group = new THREE.Group();
    const heel = new THREE.Group();
    group.add(heel);
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.45 });
    const sailMat = new THREE.MeshStandardMaterial({ color: sailColor, roughness: 0.65, side: THREE.DoubleSide });
    const mastMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.6, roughness: 0.3 });

    // Pointed hull: box body + wedge bow
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.7, 4.2), hullMat);
    body.position.set(0, 0.18, 0.5);
    body.castShadow = true;
    heel.add(body);
    const bowShape = new THREE.Shape();
    bowShape.moveTo(-0.95, 0);
    bowShape.lineTo(0.95, 0);
    bowShape.lineTo(0, 1.9); // becomes -Z (forward) after the rotation below
    bowShape.closePath();
    const bowGeo = new THREE.ExtrudeGeometry(bowShape, { depth: 0.7, bevelEnabled: false });
    bowGeo.rotateX(-Math.PI / 2);
    const bow = new THREE.Mesh(bowGeo, hullMat);
    bow.position.set(0, -0.17, -1.6);
    bow.castShadow = true;
    heel.add(bow);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.1, 4.22), stripeMat);
    stripe.position.set(0, 0.42, 0.5);
    heel.add(stripe);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.45, 1.6), hullMat);
    cabin.position.set(0, 0.7, 0.1);
    cabin.castShadow = true;
    heel.add(cabin);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 7.5, 6), mastMat);
    mast.position.set(0, 4.2, -0.5);
    heel.add(mast);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6), mastMat);
    boom.rotation.x = Math.PI / 2;
    boom.position.set(0, 1.25, 0.8);
    heel.add(boom);

    const tri = (a: number[], b: number[], c: number[]): THREE.Mesh => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, sailMat);
      m.castShadow = true;
      heel.add(m);
      return m;
    };
    // Mainsail (luff on the mast, foot on the boom) and jib to the bow
    tri([0, 1.3, -0.45], [0, 7.8, -0.45], [0, 1.3, 2.05]);
    tri([0, 1.0, -0.6], [0, 6.6, -0.6], [0, 0.9, -3.3]);
    return { group, heel };
  }

  /** Round obstacles (buoys, pedalos, sailboats) for the boat and swimmers. */
  public getCircles(): CircleObstacle[] {
    return this.circles;
  }

  public update(dt: number, t: number, fx: WaterFx, viewer: THREE.Vector3): void {
    // Buoys & rope ride the waves
    for (const b of this.buoys) {
      b.mesh.position.set(b.x, getWaterSurfaceY(b.x, b.z, t) + 0.05 + Math.sin(t * 2.2 + b.phase) * 0.04, b.z);
      b.mesh.rotation.z = Math.sin(t * 1.7 + b.phase) * 0.15;
    }
    const rp = this.rope.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rp.count; i++) {
      rp.setY(i, getWaterSurfaceY(this.ropeBase[i * 3], this.ropeBase[i * 3 + 2], t) + 0.02);
    }
    rp.needsUpdate = true;

    for (const f of this.floaters) {
      f.group.position.y = getWaterSurfaceY(f.x, f.z, t) + Math.sin(t * 1.5 + f.phase) * 0.03 - 0.05;
      f.group.rotation.z = Math.sin(t * 1.2 + f.phase) * 0.04;
      f.group.rotation.y = f.yaw + Math.sin(t * 0.3 + f.phase) * 0.12;
    }

    // Sailboats: parametric ellipse, heading along the tangent, heeled to leeward
    for (const c of this.cruisers) this.sail(c, dt, t, fx, viewer);

    // The other places: only while someone is near enough to see them (the fog hides the rest)
    for (const a of this.anchors) {
      const near = Math.abs(a.x - viewer.x) + Math.abs(a.z - viewer.z) < 2200;
      if (near !== a.near) {
        a.near = near;
        a.group.visible = near;
      }
      if (!near) {
        // Boats keep sailing while unseen (cheaply), so they are elsewhere on the loop next time
        for (const c of a.cruisers) c.angle += c.omega * dt;
        continue;
      }
      for (const c of a.cruisers) this.sail(c, dt, t, fx, viewer);
      for (const f of a.floaters) {
        f.group.position.y = waterY(f.x, f.z, t) + Math.sin(t * 1.5 + f.phase) * 0.03 - 0.05;
        f.group.rotation.z = Math.sin(t * 1.2 + f.phase) * 0.04;
        f.group.rotation.y = f.yaw + Math.sin(t * 0.3 + f.phase) * 0.12;
      }
      const sw = a.swim;
      if (sw) {
        sw.red.count = 0;
        sw.white.count = 0;
        const ys: number[] = [];
        sw.pts.forEach(([px, pz], i) => {
          const y = waterY(px, pz, t) + 0.05 + Math.sin(t * 2.2 + sw.phases[i]) * 0.04;
          ys.push(y);
          this.buoyMatrix.makeTranslation(px, y, pz);
          const mesh = i % 2 ? sw.red : sw.white;
          mesh.setMatrixAt(mesh.count++, this.buoyMatrix);
        });
        sw.red.instanceMatrix.needsUpdate = true;
        sw.white.instanceMatrix.needsUpdate = true;
        const rp = sw.rope.geometry.attributes.position as THREE.BufferAttribute;
        sw.ropeIdx.forEach(([ia, ib], k) => {
          rp.setXYZ(k * 2, sw.pts[ia][0], ys[ia] - 0.35, sw.pts[ia][1]);
          rp.setXYZ(k * 2 + 1, sw.pts[ib][0], ys[ib] - 0.35, sw.pts[ib][1]);
        });
        rp.needsUpdate = true;
      }
    }

    // Refresh the obstacle list (no allocation: objects are reused)
    this.circles.length = 0;
    for (const s of this.staticCircles) this.circles.push(s);
    for (const c of this.cruisers) this.circles.push(c.circle, c.circle2);
    for (const a of this.anchors) {
      if (!a.near) continue;
      for (const c of a.circles) this.circles.push(c);
      for (const c of a.cruisers) this.circles.push(c.circle, c.circle2);
    }
  }

  /** A sailboat on its loop: heading along the tangent, heeled to leeward, a light wake. */
  private sail(c: Cruiser, dt: number, t: number, fx: WaterFx, viewer: THREE.Vector3): void {
    {
      c.angle += c.omega * dt;
      const ex = Math.cos(c.angle) * c.rx;
      const ez = Math.sin(c.angle) * c.rz;
      const x = c.cx + ex * c.cosR - ez * c.sinR;
      const z = c.cz + ex * c.sinR + ez * c.cosR;
      const etx = -Math.sin(c.angle) * c.rx * Math.sign(c.omega);
      const etz = Math.cos(c.angle) * c.rz * Math.sign(c.omega);
      const tx = etx * c.cosR - etz * c.sinR;
      const tz = etx * c.sinR + etz * c.cosR;
      const heading = Math.atan2(-tx, -tz);
      c.group.position.set(x, waterY(x, z, t) - 0.12, z);
      c.group.rotation.y = heading;
      // The wind blows from the west (off the Beskidy): heel away from it
      const windSide = Math.sign(Math.cos(heading)) || 1;
      c.heel.rotation.z = THREE.MathUtils.lerp(c.heel.rotation.z, windSide * 0.2 + Math.sin(t * 0.9 + c.cx) * 0.03, Math.min(1, dt));
      c.heel.rotation.x = Math.sin(t * 1.3 + c.cz) * 0.025;
      const fx2 = -Math.sin(heading);
      const fz2 = -Math.cos(heading);
      c.circle.x = x + fx2 * 1.2;
      c.circle.z = z + fz2 * 1.2;
      c.circle2.x = x - fx2 * 1.0;
      c.circle2.z = z - fz2 * 1.0;

      // Light wake, only when someone is near enough to see it
      c.foamTimer -= dt;
      if (c.foamTimer <= 0 && Math.abs(x - viewer.x) + Math.abs(z - viewer.z) < 400) {
        c.foamTimer = 0.25;
        fx.emitFoam(x - fx2 * 2.6, z - fz2 * 2.6, heading, 0.8, 1.6, 0, 0, 0.5, 4, 0.35);
      }
    }
  }

  /** Debug: where the lake life is (places, boats, beaches). */
  public debugAnchors(): Array<{ x: number; z: number; boats: number; buoys: number; pedalos: number; near: boolean; lower: boolean }> {
    return this.anchors.map((a) => ({
      x: Math.round(a.x),
      z: Math.round(a.z),
      boats: a.cruisers.length,
      buoys: a.swim?.pts.length ?? 0,
      pedalos: a.floaters.length,
      near: a.near,
      lower: waterBodyAt(a.x, a.z) === 'miedzybrodzkie',
    }));
  }
}
