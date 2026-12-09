import * as THREE from 'three';

/**
 * NPC traffic cars, built in code in the same low-poly style as the trees and houses: flat
 * facets, plain colours, no textures and no model files. A car is three meshes (painted
 * body, trim with vertex colours, lamps) of a few hundred triangles in all, so the whole
 * fleet costs less memory than one texture of a scanned model did.
 *
 * Convention: car centred on X and Z, nose towards -Z, tyres standing on Y = 0, metres.
 */
export interface TrafficCarSpec {
  id: string;
  /** Shown nowhere; names the collider for debugging. */
  label: string;
  length: number;
  width: number;
  height: number;
  /** Underside above the road. */
  clearance: number;
  /** Top of the bonnet at the nose, and the line where the glass starts. */
  noseY: number;
  beltY: number;
  /** Top of the boot lid at the tail (a hatchback or a van has none: equal to `beltY`). */
  tailY: number;
  /** Cabin footprint at the belt line and roof span, as distances from the nose. */
  cabinStart: number;
  cabinEnd: number;
  roofStart: number;
  roofEnd: number;
  /** How far the roof is narrower than the body, per side. */
  roofInset: number;
  wheelRadius: number;
  /** Axle positions as distances from the nose. */
  frontAxle: number;
  rearAxle: number;
  /** Side glass as fractions of the cabin side, front to back; a panel van has one short pane. */
  sideGlass: Array<[number, number]>;
  rearGlass: boolean;
  paintColors: number[];
}

export const TRAFFIC_CAR_SPECS: TrafficCarSpec[] = [
  {
    id: 'hatchback',
    label: 'Hatchback',
    length: 4.2,
    width: 1.76,
    height: 1.46,
    clearance: 0.19,
    noseY: 0.72,
    beltY: 0.9,
    tailY: 0.9,
    cabinStart: 1.12,
    cabinEnd: 4.14,
    roofStart: 1.82,
    roofEnd: 3.68,
    roofInset: 0.15,
    wheelRadius: 0.31,
    frontAxle: 0.84,
    rearAxle: 3.42,
    sideGlass: [[0.1, 0.47], [0.53, 0.88]],
    rearGlass: true,
    paintColors: [0xdbe2ea, 0x1f2937, 0x991b1b, 0x1e3a5f, 0xc8a63a],
  },
  {
    id: 'sedan',
    label: 'Sedan',
    length: 4.65,
    width: 1.8,
    height: 1.44,
    clearance: 0.18,
    noseY: 0.72,
    beltY: 0.9,
    tailY: 0.88,
    cabinStart: 1.3,
    cabinEnd: 3.85,
    roofStart: 1.98,
    roofEnd: 3.3,
    roofInset: 0.16,
    wheelRadius: 0.32,
    frontAxle: 0.9,
    rearAxle: 3.62,
    sideGlass: [[0.12, 0.47], [0.53, 0.86]],
    rearGlass: true,
    paintColors: [0x5b1a1e, 0x1e3a5f, 0xd9d2bf, 0xe2e8f0, 0x1f3a2e],
  },
  {
    id: 'kombi',
    label: 'Kombi',
    length: 4.7,
    width: 1.8,
    height: 1.48,
    clearance: 0.18,
    noseY: 0.72,
    beltY: 0.9,
    tailY: 0.9,
    cabinStart: 1.3,
    cabinEnd: 4.66,
    roofStart: 1.98,
    roofEnd: 4.46,
    roofInset: 0.15,
    wheelRadius: 0.32,
    frontAxle: 0.9,
    rearAxle: 3.66,
    sideGlass: [[0.09, 0.36], [0.41, 0.66], [0.71, 0.93]],
    rearGlass: true,
    paintColors: [0x94a3b8, 0x1f2937, 0xe2e8f0, 0x1e3a5f, 0x7f1d1d],
  },
  {
    id: 'suv',
    label: 'SUV',
    length: 4.55,
    width: 1.88,
    height: 1.7,
    clearance: 0.27,
    noseY: 0.94,
    beltY: 1.1,
    tailY: 1.1,
    cabinStart: 1.22,
    cabinEnd: 4.5,
    roofStart: 1.8,
    roofEnd: 4.2,
    roofInset: 0.14,
    wheelRadius: 0.37,
    frontAxle: 0.9,
    rearAxle: 3.6,
    sideGlass: [[0.1, 0.4], [0.45, 0.7], [0.75, 0.92]],
    rearGlass: true,
    paintColors: [0x11151c, 0xe5e7eb, 0x1f3a2e, 0x334155, 0x7c2d12],
  },
  {
    id: 'city',
    label: 'Auto miejskie',
    length: 3.6,
    width: 1.64,
    height: 1.5,
    clearance: 0.18,
    noseY: 0.76,
    beltY: 0.92,
    tailY: 0.92,
    cabinStart: 0.86,
    cabinEnd: 3.56,
    roofStart: 1.5,
    roofEnd: 3.28,
    roofInset: 0.14,
    wheelRadius: 0.29,
    frontAxle: 0.7,
    rearAxle: 2.98,
    sideGlass: [[0.1, 0.5], [0.56, 0.9]],
    rearGlass: true,
    paintColors: [0xd94f30, 0x38bdf8, 0xf1f5f9, 0xeab308, 0x4d7c0f],
  },
  {
    id: 'van',
    label: 'Dostawczak',
    length: 5.1,
    width: 1.96,
    height: 2.2,
    clearance: 0.22,
    noseY: 1.0,
    beltY: 1.18,
    tailY: 1.18,
    cabinStart: 0.62,
    cabinEnd: 5.08,
    roofStart: 1.36,
    roofEnd: 5.04,
    roofInset: 0.08,
    wheelRadius: 0.35,
    frontAxle: 0.95,
    rearAxle: 4.1,
    sideGlass: [[0.04, 0.24]],
    rearGlass: false,
    paintColors: [0xf1f5f9, 0xe2e8f0, 0x1e3a5f, 0xcbd5e1, 0xb91c1c],
  },
];

const GLASS = new THREE.Color(0x16222f);
const TRIM = new THREE.Color(0x23272d);
const TYRE = new THREE.Color(0x15171a);
const ARCH = new THREE.Color(0x0d0f11);
const HUB = new THREE.Color(0xb4bac2);
const PLATE = new THREE.Color(0xe6e6dc);
const HEADLAMP = new THREE.Color(0xfff1cf);
const TAILLAMP = new THREE.Color(0xb3211c);
const WHITE = new THREE.Color(0xffffff);

type P = THREE.Vector3;
const v = (x: number, y: number, z: number): P => new THREE.Vector3(x, y, z);

/** Collects flat-shaded triangles; every face is turned to look away from `centre`. */
class Faces {
  private readonly position: number[] = [];
  private readonly color: number[] = [];
  private readonly ab = new THREE.Vector3();
  private readonly ac = new THREE.Vector3();
  private readonly mid = new THREE.Vector3();

  public tri(a: P, b: P, c: P, color: THREE.Color, centre: P): void {
    this.ab.subVectors(b, a);
    this.ac.subVectors(c, a);
    const normal = this.ab.cross(this.ac);
    this.mid.copy(a).add(b).add(c).multiplyScalar(1 / 3).sub(centre);
    const order = normal.dot(this.mid) >= 0 ? [a, b, c] : [a, c, b];
    for (const p of order) {
      this.position.push(p.x, p.y, p.z);
      this.color.push(color.r, color.g, color.b);
    }
  }

  public quad(a: P, b: P, c: P, d: P, color: THREE.Color, centre: P): void {
    this.tri(a, b, c, color, centre);
    this.tri(a, c, d, color, centre);
  }

  /** A convex outline in one plane, as a fan. */
  public fan(points: P[], color: THREE.Color, centre: P): void {
    for (let i = 1; i < points.length - 1; i++) this.tri(points[0], points[i], points[i + 1], color, centre);
  }

  public box(min: P, max: P, color: THREE.Color): void {
    const c = min.clone().add(max).multiplyScalar(0.5);
    const p = (x: number, y: number, z: number): P => v(x ? max.x : min.x, y ? max.y : min.y, z ? max.z : min.z);
    this.quad(p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0), color, c);
    this.quad(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1), color, c);
    this.quad(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0), color, c);
    this.quad(p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0), color, c);
    this.quad(p(0, 1, 0), p(1, 1, 0), p(1, 1, 1), p(0, 1, 1), color, c);
    this.quad(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1), color, c);
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    geo.computeVertexNormals(); // not indexed: one normal per facet
    geo.computeBoundingSphere();
    return geo;
  }
}

/** A pane laid on the quad a-b-c-d (a→b along u, a→d along v), lifted off it by `lift`. */
function pane(out: Faces, a: P, b: P, c: P, d: P, u0: number, u1: number, v0: number, v1: number, color: THREE.Color, centre: P, lift = 0.012): void {
  const at = (u: number, w: number): P => {
    const lower = a.clone().lerp(b, u);
    const upper = d.clone().lerp(c, u);
    return lower.lerp(upper, w);
  };
  const corners = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
  const normal = corners[1].clone().sub(corners[0]).cross(corners[3].clone().sub(corners[0])).normalize();
  const mid = corners[0].clone().add(corners[2]).multiplyScalar(0.5).sub(centre);
  if (normal.dot(mid) < 0) normal.negate();
  for (const p of corners) p.addScaledVector(normal, lift);
  out.quad(corners[0], corners[1], corners[2], corners[3], color, centre);
}

export interface TrafficCarTemplate {
  spec: TrafficCarSpec;
  /** Painted panels: drawn with a material in the car's own colour. */
  paint: THREE.BufferGeometry;
  /** Glass, tyres, bumpers, plates: vertex colours, one material for the whole fleet. */
  trim: THREE.BufferGeometry;
  /** Head and tail lamps: vertex colours, lit at night. */
  lamps: THREE.BufferGeometry;
}

export function buildTrafficCarTemplate(spec: TrafficCarSpec): TrafficCarTemplate {
  const paint = new Faces();
  const trim = new Faces();
  const lamps = new Faces();

  const hw = spec.width / 2;
  const front = -spec.length / 2;
  const rear = spec.length / 2;
  const z = (fromNose: number): number => front + fromNose;
  const gc = spec.clearance;

  // Lower body: the side outline pushed across the car's width
  const outline: Array<[number, number]> = [
    [front + 0.1, gc],
    [front, gc + 0.14],
    [front + 0.03, spec.noseY],
    [z(spec.cabinStart), spec.beltY],
    [z(spec.cabinEnd), spec.beltY],
    [rear - 0.02, spec.tailY],
    [rear, gc + 0.16],
    [rear - 0.1, gc],
  ];
  const bodyCentre = v(0, (gc + spec.beltY) / 2, 0);
  for (const side of [-1, 1]) {
    paint.fan(outline.map(([pz, py]) => v(side * hw, py, pz)), WHITE, bodyCentre);
  }
  for (let i = 0; i < outline.length; i++) {
    const [z0, y0] = outline[i];
    const [z1, y1] = outline[(i + 1) % outline.length];
    const underside = i === outline.length - 1;
    (underside ? trim : paint).quad(v(-hw, y0, z0), v(hw, y0, z0), v(hw, y1, z1), v(-hw, y1, z1), underside ? TRIM : WHITE, bodyCentre);
  }

  // Cabin: wider at the belt line than at the roof
  const bw = hw - 0.03;
  const rw = hw - spec.roofInset;
  const cabA = z(spec.cabinStart);
  const cabB = z(spec.cabinEnd);
  const roofA = z(spec.roofStart);
  const roofB = z(spec.roofEnd);
  const top = spec.height;
  const belt = spec.beltY - 0.005;
  const cabinCentre = v(0, (belt + top) / 2, (cabA + cabB + roofA + roofB) / 4);
  const b = { fl: v(-bw, belt, cabA), fr: v(bw, belt, cabA), rl: v(-bw, belt, cabB), rr: v(bw, belt, cabB) };
  const t = { fl: v(-rw, top, roofA), fr: v(rw, top, roofA), rl: v(-rw, top, roofB), rr: v(rw, top, roofB) };
  paint.quad(t.fl, t.fr, t.rr, t.rl, WHITE, cabinCentre); // roof
  paint.quad(b.fl, b.fr, t.fr, t.fl, WHITE, cabinCentre); // windscreen frame
  paint.quad(b.rl, b.rr, t.rr, t.rl, WHITE, cabinCentre); // tailgate
  paint.quad(b.fl, b.rl, t.rl, t.fl, WHITE, cabinCentre);
  paint.quad(b.fr, b.rr, t.rr, t.fr, WHITE, cabinCentre);
  pane(trim, b.fl, b.fr, t.fr, t.fl, 0.06, 0.94, 0.1, 0.92, GLASS, cabinCentre);
  if (spec.rearGlass) pane(trim, b.rl, b.rr, t.rr, t.rl, 0.08, 0.92, 0.16, 0.9, GLASS, cabinCentre);
  for (const [u0, u1] of spec.sideGlass) {
    pane(trim, b.fl, b.rl, t.rl, t.fl, u0, u1, 0.14, 0.88, GLASS, cabinCentre);
    pane(trim, b.fr, b.rr, t.rr, t.fr, u0, u1, 0.14, 0.88, GLASS, cabinCentre);
  }

  // Bumpers, grille and plates sit a little proud of the body
  const bumperTop = gc + 0.3;
  trim.box(v(-hw - 0.015, gc + 0.03, front - 0.035), v(hw + 0.015, bumperTop, front + 0.12), TRIM);
  trim.box(v(-hw - 0.015, gc + 0.03, rear - 0.12), v(hw + 0.015, bumperTop, rear + 0.035), TRIM);
  const noseCentre = v(0, spec.noseY, 0);
  const grilleY0 = bumperTop + 0.03;
  const grilleY1 = spec.noseY - 0.07;
  const noseZ = (y: number): number => front + 0.03 * ((y - (gc + 0.14)) / (spec.noseY - gc - 0.14)) - 0.012;
  trim.quad(v(-hw * 0.5, grilleY0, noseZ(grilleY0)), v(hw * 0.5, grilleY0, noseZ(grilleY0)), v(hw * 0.5, grilleY1, noseZ(grilleY1)), v(-hw * 0.5, grilleY1, noseZ(grilleY1)), TRIM, noseCentre);
  const plateY = gc + 0.11;
  trim.quad(v(-0.26, plateY, front - 0.04), v(0.26, plateY, front - 0.04), v(0.26, plateY + 0.11, front - 0.04), v(-0.26, plateY + 0.11, front - 0.04), PLATE, noseCentre);
  trim.quad(v(-0.26, plateY, rear + 0.04), v(0.26, plateY, rear + 0.04), v(0.26, plateY + 0.11, rear + 0.04), v(-0.26, plateY + 0.11, rear + 0.04), PLATE, noseCentre);

  // Lamps
  const tailZ = (y: number): number => rear - 0.02 * ((y - (gc + 0.16)) / (spec.tailY - gc - 0.16)) + 0.012;
  const tailY1 = spec.tailY - 0.07;
  const tailY0 = Math.max(bumperTop + 0.05, tailY1 - 0.2);
  for (const side of [-1, 1]) {
    const x0 = side * hw * 0.56;
    const x1 = side * (hw - 0.03);
    lamps.quad(v(x0, grilleY0 + 0.02, noseZ(grilleY0 + 0.02)), v(x1, grilleY0 + 0.02, noseZ(grilleY0 + 0.02)), v(x1, grilleY1, noseZ(grilleY1)), v(x0, grilleY1, noseZ(grilleY1)), HEADLAMP, noseCentre);
    const tx0 = side * hw * 0.62;
    lamps.quad(v(tx0, tailY0, tailZ(tailY0)), v(x1, tailY0, tailZ(tailY0)), v(x1, tailY1, tailZ(tailY1)), v(tx0, tailY1, tailZ(tailY1)), TAILLAMP, noseCentre);
  }

  // Wheels: a dark arch on the body side, the tyre and a hub cap
  const r = spec.wheelRadius;
  const SIDES = 10;
  const ring = (x: number, zc: number, radius: number): P[] => {
    const pts: P[] = [];
    for (let i = 0; i < SIDES; i++) {
      const a = (i / SIDES) * Math.PI * 2;
      pts.push(v(x, r + Math.cos(a) * radius, zc + Math.sin(a) * radius));
    }
    return pts;
  };
  for (const axle of [spec.frontAxle, spec.rearAxle]) {
    const zc = z(axle);
    for (const side of [-1, 1]) {
      const outer = side * (hw + 0.025);
      const inner = side * (hw - 0.2);
      const centre = v((outer + inner) / 2, r, zc);
      // the arch stops at the sill: nothing of it hangs below the body
      const arch = ring(side * (hw + 0.006), zc, r + 0.07);
      for (const p of arch) p.y = Math.max(p.y, gc + 0.02);
      trim.fan(arch, ARCH, v(0, r, zc));
      const o = ring(outer, zc, r);
      const n = ring(inner, zc, r);
      trim.fan(o, TYRE, centre);
      trim.fan(n, TYRE, centre);
      for (let i = 0; i < SIDES; i++) {
        const j = (i + 1) % SIDES;
        trim.quad(o[i], o[j], n[j], n[i], TYRE, centre);
      }
      trim.fan(ring(outer + side * 0.008, zc, r * 0.58), HUB, centre);
    }
  }

  return { spec, paint: paint.build(), trim: trim.build(), lamps: lamps.build() };
}
