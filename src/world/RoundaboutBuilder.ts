import * as THREE from 'three';
import { tieredConifer } from './Foliage';
import { ColliderBox, ROAD_SURFACE_LIFT, getTerrainHeight, widenForDrift } from './mapData';
import { ROAD_MARK_PAINTED } from './roadNetwork';

/**
 * Roundabouts (ronda) of the streamed outer basin: ul. Rondo im. Tadeusza Jänicha, im. Michała
 * Caputy, im. Michała Jeziorskiego, Wilhelma Brasse. The OSM ring way is drawn as one closed,
 * smoothed ribbon (no seam, no corner where the way starts and ends) lying just above the arms
 * that end on it, so the arms' paint stops at the ring's edge instead of z-fighting with it.
 * The central island gets a kerb and a planted mound with trees that nothing drives through.
 */

interface RingRoad {
  id: string;
  name: string;
  highway: string;
  width: number;
  points: Array<[number, number]>;
}

export interface RoundaboutBuild {
  group: THREE.Group;
  colliders: ColliderBox[];
  /** Ids of the chunk roads drawn here as rings (the caller skips its own ribbon for them). */
  ringRoadIds: Set<string>;
}

/** Ring ribbons lie this much above the arm ribbons, which run in under them (tyres stand on the arms' height). */
const RING_EXTRA_LIFT = 0.012;
const KERB_HEIGHT = 0.15;
const KERB_WIDTH = 0.35;

const kerbMat = new THREE.MeshStandardMaterial({ color: 0xa8acb0, roughness: 0.9, side: THREE.DoubleSide });
const islandMat = new THREE.MeshStandardMaterial({ color: 0x4f7a32, roughness: 0.95 });

const isRingName = (name: string) => /^(ul\.\s*)?rondo\b/i.test(name.trim());
const same = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1;

/** Joins the pieces of one ring way into a single polyline (closed when the pieces close up). */
function mergePieces(pieces: Array<Array<[number, number]>>): Array<[number, number]> {
  const rest = pieces.map((p) => p.slice());
  const out = rest.shift()!;
  for (let grew = true; grew && rest.length > 0; ) {
    grew = false;
    for (let i = 0; i < rest.length; i++) {
      const p = rest[i];
      const head = out[0];
      const tail = out[out.length - 1];
      if (same(p[0], tail)) out.push(...p.slice(1));
      else if (same(p[p.length - 1], tail)) out.push(...p.slice(0, -1).reverse());
      else if (same(p[p.length - 1], head)) out.unshift(...p.slice(0, -1));
      else if (same(p[0], head)) out.unshift(...p.slice(1).reverse());
      else continue;
      rest.splice(i, 1);
      grew = true;
      break;
    }
  }
  return out;
}

/** Least-squares circle through the points (Kåsa fit), with its RMS radial error. */
function fitCircle(pts: Array<[number, number]>): { cx: number; cz: number; r: number; rms: number } | null {
  // Solve for D, E, F in x² + z² + D x + E z + F = 0
  let sxx = 0, sxz = 0, szz = 0, sx = 0, sz = 0, n = 0, sxb = 0, szb = 0, sb = 0;
  const ox = pts[0][0];
  const oz = pts[0][1];
  for (const [px, pz] of pts) {
    const x = px - ox;
    const z = pz - oz;
    const b = -(x * x + z * z);
    sxx += x * x; sxz += x * z; szz += z * z; sx += x; sz += z; n++;
    sxb += x * b; szb += z * b; sb += b;
  }
  const m = [
    [sxx, sxz, sx, sxb],
    [sxz, szz, sz, szb],
    [sx, sz, n, sb],
  ];
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    [m[c], m[piv]] = [m[piv], m[c]];
    if (Math.abs(m[c][c]) < 1e-9) return null;
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  const D = m[0][3] / m[0][0];
  const E = m[1][3] / m[1][1];
  const F = m[2][3] / m[2][2];
  const cx = -D / 2;
  const cz = -E / 2;
  const r2 = cx * cx + cz * cz - F;
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  let err = 0;
  for (const [px, pz] of pts) err += (Math.hypot(px - ox - cx, pz - oz - cz) - r) ** 2;
  return { cx: cx + ox, cz: cz + oz, r, rms: Math.sqrt(err / pts.length) };
}

/** Closed Chaikin smoothing, then even resampling every `step` metres (no repeated end point). */
function smoothClosed(pts: Array<[number, number]>, step: number): Array<[number, number]> {
  let p = pts.slice();
  if (same(p[0], p[p.length - 1])) p.pop();
  for (let it = 0; it < 3; it++) {
    const q: Array<[number, number]> = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      q.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    p = q;
  }
  let total = 0;
  const cum: number[] = [0];
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    cum.push(total);
  }
  const n = Math.max(12, Math.round(total / step));
  const out: Array<[number, number]> = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const s = (i / n) * total;
    while (cum[k + 1] < s) k++;
    const a = p[k];
    const b = p[(k + 1) % p.length];
    const t = (s - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function centroid(pts: Array<[number, number]>): [number, number] {
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    z += p[1];
  }
  return [x / pts.length, z / pts.length];
}

/**
 * Closed ribbon around `pts` from offset `inner` to `outer` (m, + = away from the centre),
 * draped at terrain + lift; u runs 0..1 from the outer edge to the inner edge (asphalt UVs).
 */
function closedRibbon(
  pts: Array<[number, number]>,
  c: [number, number],
  inner: number,
  outer: number,
  cols: number,
  liftAt: (k: number) => number,
  vScale: number
): THREE.BufferGeometry {
  const n = pts.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let acc = 0;
  for (let i = 0; i <= n; i++) {
    const p = pts[i % n];
    if (i > 0) acc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
    const prev = pts[(i - 1 + n) % n];
    const next = pts[(i + 1) % n];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    // Normal pointing away from the island
    let nx = -dz;
    let nz = dx;
    if (nx * (p[0] - c[0]) + nz * (p[1] - c[1]) < 0) {
      nx = -nx;
      nz = -nz;
    }
    for (let k = 0; k < cols; k++) {
      const u = k / (cols - 1);
      const off = outer + (inner - outer) * u;
      const x = p[0] + nx * off;
      const z = p[1] + nz * off;
      positions.push(x, getTerrainHeight(x, z) + liftAt(k), z);
      uvs.push(u, acc * vScale);
    }
    if (i > 0) {
      for (let k = 0; k < cols - 1; k++) {
        const a = (i - 1) * cols + k;
        const b = i * cols + k;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // Keep the faces up whatever the winding came out as
  const nrm = geo.attributes.normal;
  if (nrm.count > 0 && nrm.getY(0) < 0) {
    const idx = geo.index!;
    for (let i = 0; i < idx.count; i += 3) {
      const t = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, t);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

export function buildRoundabouts(
  roads: RingRoad[],
  ringMat: THREE.Material,
  trunkMat: THREE.Material,
  crownMat: THREE.Material
): RoundaboutBuild {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];
  const ringRoadIds = new Set<string>();

  const byName = new Map<string, RingRoad[]>();
  for (const r of roads) {
    if (r.points.length < 2) continue;
    const closed = r.points.length > 3 && same(r.points[0], r.points[r.points.length - 1]);
    if (!isRingName(r.name) && !closed) continue;
    if (!isRingName(r.name) && !/^(primary|secondary|tertiary|unclassified)/.test(r.highway)) continue;
    const key = isRingName(r.name) ? r.name : r.id;
    const list = byName.get(key);
    if (list) list.push(r);
    else byName.set(key, [r]);
  }

  for (const pieces of byName.values()) {
    let ring = mergePieces(pieces.map((p) => p.points));
    if (!same(ring[0], ring[ring.length - 1])) {
      // A ring clipped by the edge of the fetched basin data (ul. Rondo im. Michała Caputy is cut
      // at z = 3150): complete it along the circle that fits the part that exists
      const fit = fitCircle(ring);
      if (!fit || fit.rms > 1.5 || fit.r < 8 || fit.r > 60) continue;
      ring = [];
      const n = Math.max(24, Math.round((2 * Math.PI * fit.r) / 3));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        ring.push([fit.cx + Math.cos(a) * fit.r, fit.cz + Math.sin(a) * fit.r]);
      }
    }
    if (ring.length < 6) continue;
    const width = widenForDrift(pieces[0].width);
    const pts = smoothClosed(ring, 2);
    const c = centroid(pts);
    let rMin = Infinity;
    for (const p of pts) rMin = Math.min(rMin, Math.hypot(p[0] - c[0], p[1] - c[1]));
    const islandR = rMin - width / 2;
    if (islandR < 3) continue;
    for (const p of pieces) ringRoadIds.add(p.id);

    // Carriageway: one closed ribbon, a centimetre above the arms that run in under it
    const roadLift = ROAD_SURFACE_LIFT.main + RING_EXTRA_LIFT;
    const cols = Math.max(3, Math.ceil(width / 2.5) + 1);
    const ringGeo = closedRibbon(pts, c, -width / 2, width / 2, cols, () => roadLift, 1 / 22);
    // The shared asphalt shader reads its markings from `roadMark` (see roadNetwork.ts): a
    // painted carriageway that never meets a junction, so worn and lined all the way round
    const mark = new Float32Array(ringGeo.attributes.position.count * 4);
    for (let i = 0; i < mark.length; i += 4) {
      mark[i] = width;
      mark[i + 1] = ROAD_MARK_PAINTED;
      mark[i + 2] = 1e4; // no piece ends: repair patches anywhere
      mark[i + 3] = 1e4;
    }
    ringGeo.setAttribute('roadMark', new THREE.BufferAttribute(mark, 4));
    const road = new THREE.Mesh(ringGeo, ringMat);
    road.receiveShadow = true;
    group.add(road);

    // Kerb around the island: flat top plus the face toward the carriageway
    const kerbTop = new THREE.Mesh(
      closedRibbon(pts, c, -width / 2 - KERB_WIDTH, -width / 2, 2, () => roadLift + KERB_HEIGHT, 1),
      kerbMat
    );
    const kerbFace = new THREE.Mesh(
      closedRibbon(pts, c, -width / 2, -width / 2 + 0.001, 2, (k) => (k === 0 ? roadLift - 0.02 : roadLift + KERB_HEIGHT), 1),
      kerbMat
    );
    kerbTop.receiveShadow = true;
    group.add(kerbTop, kerbFace);

    // Planted mound in the middle: solid, so the island cannot be driven straight across
    const moundR = Math.min(islandR * 0.55, 12);
    const groundY = getTerrainHeight(c[0], c[1]);
    const moundH = 0.9;
    const mound = new THREE.Mesh(new THREE.CylinderGeometry(moundR * 0.7, moundR, moundH + 0.6, 28, 1), islandMat);
    mound.position.set(c[0], groundY + (moundH - 0.6) / 2, c[1]);
    mound.receiveShadow = true;
    mound.castShadow = true;
    group.add(mound);
    const half = moundR * 0.8;
    colliders.push({ minX: c[0] - half, maxX: c[0] + half, minZ: c[1] - half, maxZ: c[1] + half, label: 'rondo' });

    const treeCount = moundR > 6 ? 3 : 1;
    for (let i = 0; i < treeCount; i++) {
      const a = (i / treeCount) * Math.PI * 2 + 0.6;
      const d = treeCount > 1 ? moundR * 0.35 : 0;
      const s = treeCount > 1 ? 0.8 : 0.65;
      const tx = c[0] + Math.cos(a) * d;
      const tz = c[1] + Math.sin(a) * d;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2 * s, 0.3 * s, 2.2 * s, 6), trunkMat);
      trunk.position.set(tx, groundY + moundH + 1.1 * s, tz);
      const crown = new THREE.Mesh(tieredConifer(2 * s, 5 * s), crownMat);
      crown.position.set(tx, groundY + moundH + 2.2 * s + 2.5 * s - 0.3, tz);
      trunk.castShadow = true;
      crown.castShadow = true;
      group.add(trunk, crown);
    }
  }

  return { group, colliders, ringRoadIds };
}
