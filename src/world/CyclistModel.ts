import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { QUALITY } from '../quality';
import { Bicycle, kneeAngle } from '../vehicle/Bicycle';

/**
 * A rider in the traffic: the player's own road bike and cyclist, baked once into eight meshes
 * with the colours in the vertices (bike and upper body, two wheels, cranks, two thighs, two
 * lower legs with the shoe and its pedal), in a few kits. Cheap enough for several at once, and
 * the legs still turn the cranks.
 */
const KITS: ReadonlyArray<{ kit: number; bike: number }> = [
  { kit: 0xf2c414, bike: 0x20252b },
  { kit: 0x1f7fd1, bike: 0xe8ecef },
  { kit: 0xef6a1b, bike: 0x14497c },
  { kit: 0x2fa866, bike: 0x2b2f36 },
  { kit: 0xe24b8f, bike: 0x6f7a86 },
  { kit: 0xe9edf0, bike: 0xb3202a },
];

/** Detail merged away in a rider seen from FULL_WITHIN metres or more. */
const FAR_CELL = 0.028;
const FULL_WITHIN = QUALITY.name === 'mobile' ? 14 : 28;

interface Baked {
  /** still, front wheel, rear wheel, cranks, then per leg: thigh, lower leg. */
  geos: THREE.BufferGeometry[];
  far: THREE.BufferGeometry[];
}

let rig: ReturnType<Bicycle['bakeSource']> | null = null;
const baked = new Map<number, Baked>();

const tmpColor = new THREE.Color();
const tmpHsl = { h: 0, s: 0, l: 0 };

/** Everything solid under `from`, in the frame of `into`, as one mesh coloured by its materials. */
function bake(from: readonly THREE.Object3D[], into: THREE.Matrix4, skip: ReadonlySet<THREE.Object3D>, paint: (part: THREE.Object3D) => THREE.Color): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const back = into.clone().invert();
  const visit = (o: THREE.Object3D): void => {
    if (skip.has(o)) return;
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
      const g = mesh.geometry;
      if (!mat.transparent && mat.color) {
        const out = new THREE.BufferGeometry();
        out.setAttribute('position', g.attributes.position.clone());
        out.setAttribute('normal', g.attributes.normal.clone());
        const n = g.attributes.position.count;
        out.setIndex(g.index ? Array.from(g.index.array) : Array.from({ length: n }, (_, i) => i));
        const m = back.clone().multiply(mesh.matrixWorld);
        out.applyMatrix4(m);
        if (m.determinant() < 0) {
          const idx = out.index!;
          for (let i = 0; i < idx.count; i += 3) {
            const b = idx.getX(i + 1);
            idx.setX(i + 1, idx.getX(i + 2));
            idx.setX(i + 2, b);
          }
        }
        tmpColor.copy(mat.color);
        tmpColor.getHSL(tmpHsl);
        // The player's crimson (frame, jersey) is what differs from rider to rider
        const red = tmpHsl.s > 0.6 && (tmpHsl.h < 0.03 || tmpHsl.h > 0.94);
        const c = red ? paint(o) : tmpColor;
        const col = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) c.toArray(col, i * 3);
        out.setAttribute('color', new THREE.BufferAttribute(col, 3));
        parts.push(out);
      }
    }
    for (const child of o.children) visit(child);
  };
  for (const o of from) visit(o);
  return mergeGeometries(parts);
}

/** The same shape with everything finer than `cell` metres merged away: for a rider seen from a distance. */
function coarse(geo: THREE.BufferGeometry, cell: number): THREE.BufferGeometry {
  const { position, normal, color } = geo.attributes;
  const ids = new Map<string, number>();
  const sums: number[][] = [];
  const of = new Uint32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const p = [position.getX(i), position.getY(i), position.getZ(i)];
    const c = [color.getX(i), color.getY(i), color.getZ(i)];
    const key = `${p.map((v) => Math.round(v / cell)).join()}|${c.map((v) => v.toFixed(2)).join()}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = sums.length;
      ids.set(key, id);
      sums.push([0, 0, 0, 0, 0, 0, ...c, 0]);
    }
    const s = sums[id];
    for (let k = 0; k < 3; k++) s[k] += p[k];
    s[3] += normal.getX(i);
    s[4] += normal.getY(i);
    s[5] += normal.getZ(i);
    s[9]++;
    of[i] = id;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(sums.flatMap((s) => [s[0] / s[9], s[1] / s[9], s[2] / s[9]]), 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(sums.flatMap((s) => {
    const l = Math.hypot(s[3], s[4], s[5]);
    return l > 1e-3 ? [s[3] / l, s[4] / l, s[5] / l] : [0, 1, 0];
  }), 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(sums.flatMap((s) => [s[6], s[7], s[8]]), 3));
  const idx: number[] = [];
  const seen = new Set<string>();
  const src = geo.index!;
  for (let i = 0; i < src.count; i += 3) {
    const t = [of[src.getX(i)], of[src.getX(i + 1)], of[src.getX(i + 2)]];
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
    const key = t.slice().sort((a, b) => a - b).join();
    if (seen.has(key)) continue;
    seen.add(key);
    idx.push(...t);
  }
  out.setIndex(idx);
  return out;
}

function bakeKit(k: number): Baked {
  const have = baked.get(k);
  if (have) return have;
  rig ??= new Bicycle('road').bakeSource();
  const r = rig;
  const kit = new THREE.Color(KITS[k].kit);
  const bike = new THREE.Color(KITS[k].bike);
  const none = new Set<THREE.Object3D>();
  const onBike = (): THREE.Color => bike;
  const onRider = (): THREE.Color => kit;
  const body = r.body.matrixWorld;
  const moving = new Set<THREE.Object3D>([r.frontWheel, r.rearWheel, r.crank, ...r.legs.flatMap((l) => [l.thigh, l.shin, l.foot])]);
  const isRider = new Set<THREE.Object3D>();
  for (const o of r.rider) o.traverse((c) => isRider.add(c));
  const geos = [
    bake([r.body], body, moving, (o) => (isRider.has(o) ? kit : bike)),
    bake([r.frontWheel], r.frontWheel.matrixWorld, none, onBike),
    bake([r.rearWheel], r.rearWheel.matrixWorld, none, onBike),
    bake([r.crank], r.crank.matrixWorld, new Set<THREE.Object3D>(r.legs.map((l) => l.pedal)), onBike),
  ];
  for (const l of r.legs) {
    geos.push(bake([l.thigh], l.thigh.matrixWorld, none, onRider));
    geos.push(bake([l.shin, l.foot, l.pedal], l.shin.matrixWorld, none, onRider));
  }
  const out = { geos, far: geos.map((g) => coarse(g, FAR_CELL)) };
  baked.set(k, out);
  return out;
}

const DOWN = new THREE.Vector3(0, -1, 0);
const dir = new THREE.Vector3();

export class CyclistModel {
  /** Goes into the traffic's root, its origin on the road between the wheels. */
  public readonly holder = new THREE.Group();
  public readonly meshes: THREE.Mesh[] = [];
  private readonly wheels: THREE.Mesh[];
  private readonly crank: THREE.Mesh;
  private readonly legs: Array<{ thigh: THREE.Mesh; shin: THREE.Mesh }> = [];
  private crankAngle = Math.random() * 6;
  private lean = 0;
  private readonly baked: Baked;
  private near = true;

  constructor(k: number, material: THREE.Material) {
    this.baked = bakeKit(k % KITS.length);
    const { geos } = this.baked;
    const r = rig!;
    const body = new THREE.Group();
    body.position.copy(r.body.position);
    body.quaternion.copy(r.body.quaternion);
    this.holder.add(body);
    const inBody = r.body.matrixWorld.clone().invert();
    const add = (i: number, at?: THREE.Object3D): THREE.Mesh => {
      const mesh = new THREE.Mesh(geos[i], material);
      mesh.receiveShadow = true;
      if (at) inBody.clone().multiply(at.matrixWorld).decompose(mesh.position, mesh.quaternion, mesh.scale);
      body.add(mesh);
      this.meshes.push(mesh);
      return mesh;
    };
    add(0);
    this.wheels = [add(1, r.frontWheel), add(2, r.rearWheel)];
    this.crank = add(3, r.crank);
    r.legs.forEach((_, i) => this.legs.push({ thigh: add(4 + i * 2), shin: add(5 + i * 2) }));
    this.pose();
  }

  /** Full detail close to the eye, the coarse shape beyond. */
  public setDistance(d: number): void {
    const near = d < FULL_WITHIN + (this.near ? 2 : 0);
    if (near === this.near) return;
    this.near = near;
    this.meshes.forEach((m, i) => (m.geometry = near ? this.baked.geos[i] : this.baked.far[i]));
  }

  /** `turn`: how fast the heading changes (rad/s, + = left); `slope`: rise per metre. */
  public update(dt: number, speed: number, turn: number, slope: number): void {
    const r = rig!;
    for (const w of this.wheels) w.rotateX(-(speed * dt) / r.wheelRadius);
    // Coasts downhill and when standing; a slower cadence on a climb
    if (speed > 0.4 && slope > -0.035) this.crankAngle -= Math.min(9.2, 4.6 + speed * 0.55) * dt;
    const lean = THREE.MathUtils.clamp(Math.atan((speed * turn) / 9.81), -0.5, 0.5);
    this.lean += (lean - this.lean) * Math.min(1, dt * 4);
    this.holder.rotation.z = this.lean;
    this.pose();
  }

  private pose(): void {
    const r = rig!;
    this.crank.rotation.x = this.crankAngle;
    r.legs.forEach((l, i) => {
      const a = this.crankAngle + l.phase;
      const footY = r.bb.y + Math.cos(a) * r.crankRadius + 0.025;
      const footZ = r.bb.z + Math.sin(a) * r.crankRadius;
      const knee = kneeAngle(l.hip.y, l.hip.z, footY, footZ, r.thighLen, r.shinLen);
      const kneeY = l.hip.y + Math.sin(knee) * r.thighLen;
      const kneeZ = l.hip.z + Math.cos(knee) * r.thighLen;
      const { thigh, shin } = this.legs[i];
      thigh.position.set(l.side, l.hip.y, l.hip.z);
      thigh.quaternion.setFromUnitVectors(DOWN, dir.set(0, kneeY - l.hip.y, kneeZ - l.hip.z).normalize());
      shin.position.set(l.side, kneeY, kneeZ);
      shin.quaternion.setFromUnitVectors(DOWN, dir.set(0, footY - kneeY, footZ - kneeZ).normalize());
    });
  }
}
