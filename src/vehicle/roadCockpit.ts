import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * The road bike's one-piece aero cockpit in the steering pivot's frame (metres, -z ahead): a
 * wing-shaped carbon top flowing out of a flat stem, flared compact drops wrapped in tape, and
 * electronic-shift hoods with bladed levers.
 */

interface Station {
  at: [number, number, number];
  /** Full width across (the chord on the tops) and full thickness (m). */
  w: number;
  t: number;
}

const AROUND = 16;

/**
 * Skin over oval sections along a curve. `across` is the direction of the first section's width; it
 * is carried along the curve without twisting. Both ends are closed, the first one not if `joined`.
 */
function sweep(stations: Station[], across: THREE.Vector3, steps: number, from = 0, to = 1, joined = false): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(stations.map((s) => new THREE.Vector3(...s.at)), false, 'centripetal');
  const n = stations.length - 1;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const tangent = new THREE.Vector3();
  const side = across.clone();
  const up = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * to;
    curve.getPoint(u, p);
    curve.getTangent(u, tangent).normalize();
    side.addScaledVector(tangent, -side.dot(tangent)).normalize();
    if (u < from - 1e-6) continue;
    up.crossVectors(tangent, side);
    const k = Math.min(n - 1, Math.floor(u * n));
    const f = THREE.MathUtils.smoothstep(u * n - k, 0, 1);
    const w = THREE.MathUtils.lerp(stations[k].w, stations[k + 1].w, f) / 2;
    const t = THREE.MathUtils.lerp(stations[k].t, stations[k + 1].t, f) / 2;
    for (let j = 0; j <= AROUND; j++) {
      const a = (j / AROUND) * Math.PI * 2;
      const c = Math.cos(a) * w;
      const s = Math.sin(a) * t;
      pos.push(p.x + side.x * c + up.x * s, p.y + side.y * c + up.y * s, p.z + side.z * c + up.z * s);
      uv.push(j / AROUND, u * n);
    }
  }
  const ring = AROUND + 1;
  const rings = pos.length / 3 / ring;
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < AROUND; j++) {
      const a = i * ring + j;
      idx.push(a, a + 1, a + ring, a + 1, a + ring + 1, a + ring);
    }
  }
  for (const [at, turn] of [[0, 1], [rings - 1, -1]]) {
    if (joined && at === 0) continue;
    const c = pos.length / 3;
    const o = at * ring;
    const mid = [0, 1, 2].map((k) => (pos[o * 3 + k] + pos[(o + AROUND / 2) * 3 + k]) / 2);
    pos.push(...mid);
    uv.push(0.5, 0.5);
    for (let j = 0; j < AROUND; j++) idx.push(c, o + j + (turn > 0 ? 1 : 0), o + j + (turn > 0 ? 0 : 1));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  if (joined) {
    // Meets its mirror image here: the same normals on both, or the seam shows
    const nor = geo.attributes.normal;
    for (let j = 0; j < ring; j++) {
      const l = Math.hypot(nor.getY(j), nor.getZ(j)) || 1;
      nor.setXYZ(j, 0, nor.getY(j) / l, nor.getZ(j) / l);
    }
  }
  return geo;
}

/** The same on the bike's left: x mirrored, faces turned back out. */
function mirrored(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.clone().scale(-1, 1, 1);
  const idx = g.index!;
  for (let i = 0; i < idx.count; i += 3) {
    const b = idx.getX(i + 1);
    idx.setX(i + 1, idx.getX(i + 2));
    idx.setX(i + 2, b);
  }
  return g;
}

const both = (g: THREE.BufferGeometry): THREE.BufferGeometry[] => [g, mirrored(g)];

/** Where the hands hold the hoods (right side). */
export const HOOD_GRIP = new THREE.Vector3(0.203, 0.145, -0.165);

export function buildRoadCockpit(into: THREE.Object3D, mats: { carbon: THREE.Material; tape: THREE.Material; metal: THREE.Material; accent: THREE.Material }): void {
  const X = new THREE.Vector3(1, 0, 0);
  const Z = new THREE.Vector3(0, 0, 1);
  // The bar from the middle out, round the corner and down the drop
  const bar: Station[] = [
    { at: [0, 0.112, -0.1], w: 0.056, t: 0.015 },
    { at: [0.05, 0.113, -0.1], w: 0.054, t: 0.012 },
    { at: [0.11, 0.113, -0.096], w: 0.05, t: 0.011 },
    { at: [0.155, 0.113, -0.094], w: 0.044, t: 0.013 },
    { at: [0.186, 0.114, -0.104], w: 0.032, t: 0.021 },
    { at: [0.199, 0.115, -0.13], w: 0.028, t: 0.027 },
    { at: [0.203, 0.108, -0.168], w: 0.027, t: 0.028 },
    { at: [0.208, 0.083, -0.194], w: 0.027, t: 0.028 },
    { at: [0.215, 0.042, -0.196], w: 0.027, t: 0.028 },
    { at: [0.222, 0.008, -0.17], w: 0.027, t: 0.028 },
    { at: [0.228, -0.008, -0.125], w: 0.027, t: 0.028 },
    { at: [0.231, -0.012, -0.075], w: 0.028, t: 0.029 },
  ];
  const tapeFrom = 4.3 / (bar.length - 1);
  const stem: Station[] = [
    { at: [0, 0.084, 0.034], w: 0.04, t: 0.034 },
    { at: [0, 0.09, 0.01], w: 0.044, t: 0.036 },
    { at: [0, 0.101, -0.04], w: 0.044, t: 0.026 },
    { at: [0, 0.109, -0.078], w: 0.062, t: 0.02 },
    { at: [0, 0.112, -0.112], w: 0.094, t: 0.013 },
  ];
  const hood: Station[] = [
    { at: [0.2, 0.119, -0.118], w: 0.027, t: 0.014 },
    { at: [0.2015, 0.126, -0.142], w: 0.031, t: 0.028 },
    { at: [0.203, 0.131, -0.172], w: 0.031, t: 0.034 },
    { at: [0.2035, 0.142, -0.2], w: 0.029, t: 0.036 },
    { at: [0.203, 0.163, -0.216], w: 0.024, t: 0.026 },
    { at: [0.2025, 0.172, -0.219], w: 0.012, t: 0.012 },
  ];
  const lever: Station[] = [
    { at: [0.2045, 0.134, -0.212], w: 0.02, t: 0.012 },
    { at: [0.207, 0.105, -0.232], w: 0.017, t: 0.009 },
    { at: [0.211, 0.062, -0.238], w: 0.015, t: 0.007 },
    { at: [0.215, 0.026, -0.229], w: 0.014, t: 0.006 },
    { at: [0.217, 0.008, -0.231], w: 0.009, t: 0.005 },
  ];
  const paddle: Station[] = [
    { at: [0.199, 0.104, -0.218], w: 0.012, t: 0.005 },
    { at: [0.199, 0.08, -0.222], w: 0.016, t: 0.005 },
    { at: [0.202, 0.052, -0.218], w: 0.01, t: 0.004 },
  ];
  const cap = new THREE.CylinderGeometry(0.0135, 0.0135, 0.005, 14).toNonIndexed();
  const plug = cap.clone().rotateX(Math.PI / 2).translate(0.2312, -0.0122, -0.0735);
  const topCap = new THREE.CylinderGeometry(0.0155, 0.0165, 0.006, 18).toNonIndexed().rotateX(-0.2).translate(0, 0.108, 0.016);
  const parts: Array<[THREE.Material, THREE.BufferGeometry[]]> = [
    [mats.carbon, [...both(sweep(bar, Z, 60, 0, tapeFrom, true)), sweep(stem, X, 18), ...both(sweep(lever, X, 14))]],
    [mats.tape, [...both(sweep(bar, Z, 60, tapeFrom, 1)), ...both(sweep(hood, X, 18))]],
    [mats.metal, both(sweep(paddle, X, 8))],
    [mats.accent, [plug, plug.clone().translate(-0.4624, 0, 0), topCap]],
  ];
  for (const [mat, geos] of parts) {
    const mesh = new THREE.Mesh(mergeGeometries(geos), mat);
    mesh.castShadow = true;
    into.add(mesh);
  }
}

/**
 * A gloved right hand round a bar or a hood: palm on top, fingers spaced along z and closing over
 * the +x side, thumb inside. `left` mirrors it.
 */
export function gloveGeometry(left: boolean): THREE.BufferGeometry {
  const palm = new THREE.SphereGeometry(1, 14, 10).scale(0.03, 0.019, 0.047).translate(0.001, 0.016, 0.008);
  const wrist = new THREE.SphereGeometry(1, 12, 8).scale(0.027, 0.021, 0.03).translate(0, 0.012, 0.038);
  const tube = (pts: Array<[number, number, number]>, r: number): THREE.BufferGeometry[] => {
    const v = pts.map((p) => new THREE.Vector3(...p));
    const tip = new THREE.SphereGeometry(r, 8, 6).translate(...pts[pts.length - 1]);
    return [new THREE.TubeGeometry(new THREE.CatmullRomCurve3(v), 10, r, 8), tip];
  };
  const geos: THREE.BufferGeometry[] = [palm, wrist];
  for (let i = 0; i < 4; i++) {
    const z = -0.034 + i * 0.0195;
    const r = i === 3 ? 0.0078 : 0.009;
    geos.push(...tube([[0.004, 0.025, z], [0.023, 0.018, z - 0.002], [0.029, -0.002, z - 0.003], [0.02, -0.02, z - 0.002]], r));
  }
  geos.push(...tube([[-0.014, 0.018, 0.012], [-0.026, 0.008, -0.01], [-0.024, -0.008, -0.03]], 0.0098));
  const g = mergeGeometries(geos);
  return left ? mirrored(g) : g;
}
