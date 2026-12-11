import * as THREE from 'three';
import { OSM_POLYLINES, pointToSegmentDistance, registerJunctionLayout, widenForDrift } from './mapData';
import basinRoadIndex from './basinRoadIndex.json';

/**
 * One asphalt surface for a road network: the Zarzecze core (RoadBuilder.ts) and every streamed
 * chunk (WorldStreamer.ts) build their carriageways here, so both look and behave the same.
 *
 * - Junctions: every OSM node shared by two or more ways becomes one asphalt polygon built from
 *   the incoming ways' edges, with a curved kerb fillet in each corner (radius by road class).
 *   The ways' ribbons are trimmed back to that polygon and share its boundary vertices exactly,
 *   so no two asphalt triangles overlap and nothing z-fights.
 * - A plain way split (two ways continuing each other) is not a junction: the two ribbons meet
 *   on a mitred cut through the node and read as one road.
 * - Every vertex gets the same lift, a normal taken from the same height function (so shading
 *   is continuous across ribbon / junction seams), uv = (0..1 across, metres along / 22) and a
 *   `roadMark` attribute the shared asphalt shader (ProceduralSurfaces.ts) reads:
 *     x = carriageway width (m), 0 on junction polygons (no lane direction: no wear, no paint)
 *     y = ROAD_MARK_* flags (constant along a piece)
 *     z = metres from the piece's start, w = metres to its end (exact under interpolation)
 *   Surface grain and cracks are in world metres, so they run continuously across seams; the
 *   lane-bound detail (wheel paths, dusty verges, repair patches) fades out over the last metres
 *   before a junction instead of stopping at a hard line, and painted lines end at its edge.
 */

export const ROAD_MARK_PAINTED = 1;
export const ROAD_MARK_START_JUNCTION = 2;
export const ROAD_MARK_END_JUNCTION = 4;
export const ROAD_MARK_GIVE_WAY_START = 8;
export const ROAD_MARK_GIVE_WAY_END = 16;
/**
 * On a junction polygon: a painted road runs straight through on one side (a T-junction), so
 * its edge and centre lines carry on across. Then uv.x = metres from that straight edge, uv.y
 * = metres along / 22 (in step with the through road's dashes), roadMark.z = its width.
 */
export const ROAD_MARK_THROUGH = 32;

export interface NetworkRoad {
  points: Array<[number, number]>;
  /** Carriageway width (m), already widened for drifting. */
  width: number;
  /** Painted edge lines and dashed centre line; side roads meeting it get give-way lines. */
  painted: boolean;
  /** false: shapes the junctions it meets, but its own ribbon is drawn elsewhere (roundabout rings). */
  render?: boolean;
}

export interface RoadFillet {
  /** Kerb radius (m) and the centre of its circle (in the grass corner). */
  r: number;
  cx: number;
  cz: number;
  /** Tangent points on arm A's left edge and on arm B's right edge. */
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** Distance from the node along each arm to its tangent point. */
  tA: number;
  tB: number;
  /** Arc from the A tangent to the B tangent, angles around (cx, cz). */
  angA: number;
  sweep: number;
}

export interface RoadCorner {
  /** Arm A is followed counter-clockwise by arm B: A's left edge faces B's right edge. */
  a: RoadArm;
  b: RoadArm;
  phi: number;
  fillet: RoadFillet | null;
}

export interface RoadArm {
  pi: number; // road index
  vi: number; // node vertex index in the render centreline
  dir: 1 | -1; // +1 = towards vi + 1
  ux: number; // unit direction away from the node
  uz: number;
  h: number; // half-width
  segLen: number;
  maxSetback: number;
  angle: number;
  required: number; // where the edges of angular neighbours cross
  setback: number; // where the ribbon ends and the junction polygon begins
  /** Corner on the arm's left (toward the next arm counter-clockwise) and on its right. */
  left: RoadCorner | null;
  right: RoadCorner | null;
}

export interface RoadNode {
  x: number;
  z: number;
  arms: RoadArm[]; // sorted by angle
  /** corners[i] lies between arms[i] and arms[i + 1]. */
  corners: RoadCorner[];
  /** 'mitre': a plain way split, ribbons meet on a cut through the node; 'junction': a polygon. */
  kind: 'junction' | 'mitre';
  /** Cut direction (unit) of a mitre node, and the half-width scale along it. */
  cutX: number;
  cutZ: number;
  cutScale: number;
  /** A setback limit left neighbouring arms overlapping (fillets are dropped then). */
  capped: boolean;
  /** Outline of the junction polygon, counter-clockwise; empty for a mitre node. */
  boundary: Array<[number, number]>;
}

export interface RoadLayout {
  centrelines: Array<Array<[number, number]>>;
  nodes: RoadNode[];
  arm(pi: number, vi: number, dir: 1 | -1): RoadArm | undefined;
}

const ROAD_COLS = 5;
const ROAD_ROW_STEP = 2.5;
const DASH_PERIOD = 22;
const MAX_FILLET_TANGENT = 16;

/** Kerb radius of a corner by the class (width) of the two roads meeting there. */
function kerbRadius(wA: number, wB: number): number {
  const lo = Math.min(wA, wB);
  const hi = Math.max(wA, wB);
  if (lo >= 8) return 9; // two arterials
  if (hi >= 8) return 7; // a street onto an arterial
  if (lo < 6) return 4; // alleys, living streets
  return 5.5; // residential streets
}

/**
 * Turns T-junctions where a polyline ends on another road's segment (without a shared vertex)
 * into shared vertices: snaps to the host's vertex if within 4 m, otherwise inserts one.
 */
function snapTJunctions(pts: Array<Array<[number, number]>>, roads: NetworkRoad[]): void {
  // Which roads pass through each 25 m cell (padded by their half-width): candidates only
  const CELL = 25;
  const cellRoads = new Map<string, Set<number>>();
  pts.forEach((line, qi) => {
    const pad = roads[qi].width / 2 + 1;
    for (let j = 0; j < line.length - 1; j++) {
      const [x1, z1] = line[j];
      const [x2, z2] = line[j + 1];
      for (let cx = Math.floor((Math.min(x1, x2) - pad) / CELL); cx <= Math.floor((Math.max(x1, x2) + pad) / CELL); cx++) {
        for (let cz = Math.floor((Math.min(z1, z2) - pad) / CELL); cz <= Math.floor((Math.max(z1, z2) + pad) / CELL); cz++) {
          const k = `${cx},${cz}`;
          const set = cellRoads.get(k);
          if (set) set.add(qi);
          else cellRoads.set(k, new Set([qi]));
        }
      }
    }
  });
  pts.forEach((line, pi) => {
    const last = line.length - 1;
    if (last < 1) return;
    for (const vi of [0, last]) {
      const ex = line[vi][0];
      const ez = line[vi][1];
      let best: { qi: number; j: number; d: number } | null = null;
      const candidates = cellRoads.get(`${Math.floor(ex / CELL)},${Math.floor(ez / CELL)}`) ?? new Set<number>();
      candidates.forEach((qi) => {
        const other = pts[qi];
        if (qi === pi) return;
        if (other.some(([x, z]) => Math.abs(x - ex) < 0.5 && Math.abs(z - ez) < 0.5 && Math.hypot(x - ex, z - ez) < 0.5)) return;
        for (let j = 0; j < other.length - 1; j++) {
          const [x1, z1] = other[j];
          const [x2, z2] = other[j + 1];
          const hw = roads[qi].width / 2;
          if (Math.max(x1, x2) < ex - hw || Math.min(x1, x2) > ex + hw || Math.max(z1, z2) < ez - hw || Math.min(z1, z2) > ez + hw) continue;
          const d = pointToSegmentDistance(ex, ez, x1, z1, x2, z2);
          if (d < hw && (!best || d < best.d)) best = { qi, j, d };
        }
      });
      if (!best) continue;
      const { qi, j } = best as { qi: number; j: number; d: number };
      const host = pts[qi];
      const [x1, z1] = host[j];
      const [x2, z2] = host[j + 1];
      const len = Math.hypot(x2 - x1, z2 - z1);
      const t = Math.max(0, Math.min(len, ((ex - x1) * (x2 - x1) + (ez - z1) * (z2 - z1)) / len));
      let tx: number;
      let tz: number;
      if (t < 4) [tx, tz] = host[j];
      else if (len - t < 4) [tx, tz] = host[j + 1];
      else {
        tx = x1 + ((x2 - x1) * t) / len;
        tz = z1 + ((z2 - z1) * t) / len;
        host.splice(j + 1, 0, [tx, tz]);
      }
      // Move every vertex sitting on this endpoint (incl. other polylines ending there)
      for (const l of pts) {
        for (const v of l) {
          if (Math.hypot(v[0] - ex, v[1] - ez) < 0.5) {
            v[0] = tx;
            v[1] = tz;
          }
        }
      }
    }
  });
}

/**
 * Rounds interior corners of a road piece with quadratic Bézier fillets so asphalt edges
 * and painted lines curve smoothly instead of showing polygonal kinks. Endpoints and their
 * tangents are preserved intact so junction polygons stay seamlessly stitched.
 */
function smoothRoadPiece(rawPts: Array<[number, number]>, maxFillet: number): Array<[number, number]> {
  if (rawPts.length < 3) return rawPts;
  const out: Array<[number, number]> = [rawPts[0]];

  for (let i = 1; i < rawPts.length - 1; i++) {
    const [px, pz] = rawPts[i - 1];
    const [x, z] = rawPts[i];
    const [nx, nz] = rawPts[i + 1];
    const dxIn = x - px;
    const dzIn = z - pz;
    const lenIn = Math.hypot(dxIn, dzIn);
    const dxOut = nx - x;
    const dzOut = nz - z;
    const lenOut = Math.hypot(dxOut, dzOut);
    if (lenIn < 0.4 || lenOut < 0.4) {
      out.push(rawPts[i]);
      continue;
    }
    const uxIn = dxIn / lenIn;
    const uzIn = dzIn / lenIn;
    const uxOut = dxOut / lenOut;
    const uzOut = dzOut / lenOut;
    const dot = Math.max(-1, Math.min(1, uxIn * uxOut + uzIn * uzOut));
    // Skip near-straight bends (< ~3 deg)
    if (dot > 0.9986) {
      out.push(rawPts[i]);
      continue;
    }
    const cut = Math.min(maxFillet, lenIn * 0.44, lenOut * 0.44);
    if (cut < 0.35) {
      out.push(rawPts[i]);
      continue;
    }
    const ax = x - uxIn * cut;
    const az = z - uzIn * cut;
    const cx = x + uxOut * cut;
    const cz = z + uzOut * cut;
    const turnAngle = Math.acos(dot);
    const approxArc = cut * turnAngle + Math.hypot(cx - ax, cz - az) * 0.5;
    const steps = Math.max(4, Math.min(18, Math.ceil(approxArc / 1.1)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      const bx = omt * omt * ax + 2 * omt * t * x + t * t * cx;
      const bz = omt * omt * az + 2 * omt * t * z + t * t * cz;
      const prev = out[out.length - 1];
      if (Math.hypot(bx - prev[0], bz - prev[1]) > 0.08) out.push([bx, bz]);
    }
  }

  const last = rawPts[rawPts.length - 1];
  const prev = out[out.length - 1];
  if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 0.05) out.push(last);
  else out[out.length - 1] = last;
  return out;
}

/** Vertices of different polylines within 0.5 m of each other, grouped (hash grid, not O(n²)). */
function clusterVertices(pts: Array<Array<[number, number]>>): Array<{ x: number; z: number; members: Array<[number, number]> }> {
  const cell = 0.5;
  const grid = new Map<string, number[]>();
  const clusters: Array<{ x: number; z: number; members: Array<[number, number]> }> = [];
  pts.forEach((line, pi) =>
    line.forEach(([x, z], vi) => {
      const gx = Math.floor(x / cell);
      const gz = Math.floor(z / cell);
      let found = -1;
      for (let dx = -1; dx <= 1 && found < 0; dx++) {
        for (let dz = -1; dz <= 1 && found < 0; dz++) {
          const list = grid.get(`${gx + dx},${gz + dz}`);
          if (!list) continue;
          for (const ci of list) {
            if (Math.hypot(clusters[ci].x - x, clusters[ci].z - z) < 0.5) {
              found = ci;
              break;
            }
          }
        }
      }
      if (found < 0) {
        found = clusters.length;
        clusters.push({ x, z, members: [] });
        const k = `${gx},${gz}`;
        const list = grid.get(k);
        if (list) list.push(found);
        else grid.set(k, [found]);
      }
      clusters[found].members.push([pi, vi]);
    })
  );
  return clusters;
}

/** Nodes, arms, setbacks and fillets of the network over the given centrelines. */
function layoutNodes(
  pts: Array<Array<[number, number]>>,
  roads: NetworkRoad[]
): { nodes: RoadNode[]; armByKey: Map<string, RoadArm> } {
  const junctionClusters = clusterVertices(pts).filter((c) => new Set(c.members.map((m) => m[0])).size >= 2);
  const nodeVertices = new Set<string>();
  for (const c of junctionClusters) {
    for (const [pi, vi] of c.members) {
      pts[pi][vi][0] = c.x;
      pts[pi][vi][1] = c.z;
      nodeVertices.add(`${pi}:${vi}`);
    }
  }

  const nodes: RoadNode[] = [];
  const armByKey = new Map<string, RoadArm>();

  for (const c of junctionClusters) {
    const arms: RoadArm[] = [];
    for (const [pi, vi] of c.members) {
      const line = pts[pi];
      for (const dir of [-1, 1] as const) {
        const ni = vi + dir;
        if (ni < 0 || ni >= line.length) continue;
        const dx = line[ni][0] - c.x;
        const dz = line[ni][1] - c.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) continue;
        // Far end: another junction shares the segment (0.45 each); a bend keeps room for its mitre
        let maxSetback = 0.45 * len;
        if (!nodeVertices.has(`${pi}:${ni}`)) {
          const fi = ni + dir;
          let inner = 0;
          if (fi >= 0 && fi < line.length) {
            const fx = line[fi][0] - line[ni][0];
            const fz = line[fi][1] - line[ni][1];
            const co = Math.max(-1, Math.min(1, (dx * fx + dz * fz) / (len * Math.hypot(fx, fz))));
            inner = (roads[pi].width / 2) * Math.min(2, Math.sqrt((1 - co) / (1 + co)));
          }
          maxSetback = Math.max(maxSetback, len - inner - 0.5);
        }
        const arm: RoadArm = {
          pi,
          vi,
          dir,
          ux: dx / len,
          uz: dz / len,
          h: roads[pi].width / 2,
          segLen: len,
          maxSetback,
          angle: Math.atan2(dz, dx),
          required: 0.5,
          setback: 0.5,
          left: null,
          right: null,
        };
        arms.push(arm);
        armByKey.set(armKey(pi, vi, dir), arm);
      }
    }
    if (arms.length < 2) {
      for (const a of arms) armByKey.delete(armKey(a.pi, a.vi, a.dir));
      continue;
    }
    arms.sort((a, b) => a.angle - b.angle);
    const n = arms.length;
    const node: RoadNode = {
      x: c.x,
      z: c.z,
      arms,
      corners: [],
      kind: 'junction',
      cutX: 0,
      cutZ: 0,
      cutScale: 1,
      capped: false,
      boundary: [],
    };
    nodes.push(node);

    // A plain way split: two ways of the same width continuing each other
    if (n === 2 && Math.abs(arms[0].h - arms[1].h) < 0.2 && arms[0].ux * arms[1].ux + arms[0].uz * arms[1].uz < -0.17) {
      const [A, B] = arms;
      let cx = -A.uz + B.uz;
      let cz = A.ux - B.ux;
      const cl = Math.hypot(cx, cz);
      if (cl < 1e-6) {
        cx = -A.uz;
        cz = A.ux;
      } else {
        cx /= cl;
        cz /= cl;
      }
      node.kind = 'mitre';
      node.cutX = cx;
      node.cutZ = cz;
      node.cutScale = Math.min(2, 1 / Math.max(0.5, Math.abs(cx * -A.uz + cz * A.ux)));
      for (const a of arms) {
        a.required = 0;
        a.setback = 0;
      }
      continue;
    }

    // Setback: where the facing edge lines of angular neighbours intersect
    const corners: RoadCorner[] = [];
    for (let i = 0; i < n; i++) {
      const A = arms[i];
      const B = arms[(i + 1) % n];
      let phi = (B.angle - A.angle + Math.PI * 2) % (Math.PI * 2);
      if (phi < 1e-4) phi = 1e-4;
      const corner: RoadCorner = { a: A, b: B, phi, fillet: null };
      corners.push(corner);
      A.left = corner;
      B.right = corner;
      if (phi > (160 * Math.PI) / 180) continue;
      const s = Math.sin(phi);
      const co = Math.cos(phi);
      A.required = Math.max(A.required, (B.h + A.h * co) / s);
      B.required = Math.max(B.required, (A.h + B.h * co) / s);
    }
    node.corners = corners;

    // Kerb fillets: a circle tangent to A's left edge and B's right edge in the grass corner
    for (const corner of corners) {
      const { a: A, b: B, phi } = corner;
      if (phi > (160 * Math.PI) / 180) continue;
      const s = Math.sin(phi);
      const co = Math.cos(phi);
      const a0 = (B.h + A.h * co) / s;
      const b0 = (A.h + B.h * co) / s;
      const tan = Math.tan(phi / 2);
      let t = kerbRadius(A.h * 2, B.h * 2) / tan;
      const tMax = Math.min(A.maxSetback - a0, B.maxSetback - b0, MAX_FILLET_TANGENT);
      if (tMax < 0.5) continue;
      t = Math.min(t, tMax);
      const r = t * tan;
      if (r < 1) continue;
      const px = node.x + A.ux * a0 - A.uz * A.h;
      const pz = node.z + A.uz * a0 + A.ux * A.h;
      const ax = px + A.ux * t;
      const az = pz + A.uz * t;
      const bx = px + B.ux * t;
      const bz = pz + B.uz * t;
      const ccx = ax - A.uz * r;
      const ccz = az + A.ux * r;
      const angA = Math.atan2(az - ccz, ax - ccx);
      const angB = Math.atan2(bz - ccz, bx - ccx);
      let sweep = angB - angA;
      while (sweep > Math.PI) sweep -= Math.PI * 2;
      while (sweep <= -Math.PI) sweep += Math.PI * 2;
      corner.fillet = { r, cx: ccx, cz: ccz, ax, az, bx, bz, tA: a0 + t, tB: b0 + t, angA, sweep };
    }

    const widest = Math.max(...arms.map((a) => a.h * 2));
    const need = (arm: RoadArm) =>
      Math.max(arm.required, arm.left?.fillet?.tA ?? 0, arm.right?.fillet?.tB ?? 0);
    // An arm without room for its tangent points loses the fillets on both its sides
    for (const arm of arms) {
      if (need(arm) > arm.maxSetback + 0.01) {
        if (arm.left) arm.left.fillet = null;
        if (arm.right) arm.right.fillet = null;
      }
    }
    for (const arm of arms) {
      arm.setback = Math.min(need(arm), arm.maxSetback);
      if (arm.setback < need(arm) - 0.01) {
        // Not even the edges' crossing fits: the old straight-cornered polygon here
        node.capped = true;
        arm.setback = Math.min(arm.required, arm.maxSetback, 3 * widest);
      }
    }
    node.boundary = junctionBoundary(node);
  }

  return { nodes, armByKey };
}

const armKey = (pi: number, vi: number, dir: number) => `${pi}:${vi}:${dir}`;
const PHI_STRAIGHT = (160 * Math.PI) / 180;

/** Where an arm's corner fillet would want its tangent point with the full kerb radius. */
function wantedSetback(arm: RoadArm): number {
  let want = arm.required;
  for (const corner of [arm.left, arm.right]) {
    if (!corner || corner.phi > PHI_STRAIGHT) continue;
    const { a: A, b: B, phi } = corner;
    const s = Math.sin(phi);
    const co = Math.cos(phi);
    const d0 = arm === A ? (B.h + A.h * co) / s : (A.h + B.h * co) / s;
    const t = Math.min(kerbRadius(A.h * 2, B.h * 2) / Math.tan(phi / 2), MAX_FILLET_TANGENT);
    want = Math.max(want, d0 + t);
  }
  return want;
}

/**
 * OSM ways often bend a few metres from a junction, and smoothing those bends leaves short
 * segments at the node: too short to trim the way back to where its corner fillets begin.
 * Where the way runs nearly straight anyway (within 0.5 m), its first metres become one
 * straight segment, so the junction gets its full kerb radius. Returns true if anything changed.
 */
function straightenApproaches(pts: Array<Array<[number, number]>>, nodes: RoadNode[]): boolean {
  const nodeVerts = new Set<string>();
  for (const node of nodes) for (const a of node.arms) nodeVerts.add(`${a.pi}:${a.vi}`);
  const edits: Array<{ pi: number; lo: number; hi: number; q: [number, number] }> = [];
  for (const node of nodes) {
    if (node.kind !== 'junction') continue;
    for (const arm of node.arms) {
      const want = wantedSetback(arm) + 1.5;
      if (want <= arm.maxSetback) continue;
      const line = pts[arm.pi];
      // Arc length to the next node (or the end of the way) in this direction
      let span = 0;
      let nextIsNode = false;
      for (let i = arm.vi; ; i += arm.dir) {
        const j = i + arm.dir;
        if (j < 0 || j >= line.length) break;
        span += Math.hypot(line[j][0] - line[i][0], line[j][1] - line[i][1]);
        if (nodeVerts.has(`${arm.pi}:${j}`)) {
          nextIsNode = true;
          break;
        }
      }
      const limit = nextIsNode ? 0.45 * span : span - 1;
      // The full kerb radius where the way is nearly straight; else at least room for the
      // edges' crossing and a small fillet, accepting a little more deviation
      for (const [goal, tol] of [
        [want + 2 + arm.h * 0.3, 0.5],
        [arm.required + 3 + arm.h * 0.3, 1.2],
      ]) {
        const target = Math.min(goal, limit);
        if (target <= arm.segLen + 0.5) continue;
        let acc = 0;
        let q: [number, number] | null = null;
        let end = -1;
        for (let i = arm.vi; ; i += arm.dir) {
          const j = i + arm.dir;
          if (j < 0 || j >= line.length) break;
          const l = Math.hypot(line[j][0] - line[i][0], line[j][1] - line[i][1]);
          if (acc + l >= target) {
            const t = (target - acc) / l;
            q = [line[i][0] + (line[j][0] - line[i][0]) * t, line[i][1] + (line[j][1] - line[i][1]) * t];
            end = j;
            break;
          }
          acc += l;
        }
        if (!q) continue;
        const lo = Math.min(arm.vi, end);
        const hi = Math.max(arm.vi, end);
        let ok = true;
        for (let k = lo + 1; k < hi && ok; k++) {
          if (pointToSegmentDistance(line[k][0], line[k][1], node.x, node.z, q[0], q[1]) > tol) ok = false;
        }
        if (ok) {
          edits.push({ pi: arm.pi, lo, hi, q });
          break;
        }
      }
    }
  }
  if (edits.length === 0) return false;
  edits.sort((a, b) => a.pi - b.pi || b.lo - a.lo);
  for (const e of edits) pts[e.pi].splice(e.lo + 1, e.hi - e.lo - 1, e.q);
  return true;
}

/**
 * Lays out the network: render centrelines (T-junctions snapped, bends smoothed), the nodes
 * where ways meet, how far each way is trimmed back from them and the kerb fillet of each corner.
 */
export function computeRoadLayout(roads: NetworkRoad[]): RoadLayout {
  let pts = roads.map((r) => r.points.map(([x, z]) => [x, z] as [number, number]));
  snapTJunctions(pts, roads);
  pts = pts.map((line) => line.filter((v, i, arr) => i === 0 || Math.hypot(v[0] - arr[i - 1][0], v[1] - arr[i - 1][1]) > 0.05));

  // Smooth non-junction interior bends BEFORE building junctions, so asphalt ribbons, junction
  // polygons, curbs and kostka pavements all share the exact same smoothed centrelines.
  const pinnedVerts = new Set<string>();
  for (const c of clusterVertices(pts)) {
    if (new Set(c.members.map((m) => m[0])).size < 2) continue;
    for (const [pi, vi] of c.members) {
      pts[pi][vi][0] = c.x;
      pts[pi][vi][1] = c.z;
      pinnedVerts.add(`${pi}:${vi}`);
    }
  }
  pts = pts.map((line, pi) => {
    if (line.length < 3) return line;
    const maxFillet = Math.max(8, roads[pi].width * 1.45);
    const cuts = [0];
    for (let i = 1; i < line.length - 1; i++) if (pinnedVerts.has(`${pi}:${i}`)) cuts.push(i);
    cuts.push(line.length - 1);
    const merged: Array<[number, number]> = [];
    for (let b = 0; b < cuts.length - 1; b++) {
      const sub = smoothRoadPiece(line.slice(cuts[b], cuts[b + 1] + 1), maxFillet);
      for (let k = b === 0 ? 0 : 1; k < sub.length; k++) merged.push(sub[k]);
    }
    return merged;
  });

  let { nodes, armByKey } = layoutNodes(pts, roads);
  if (straightenApproaches(pts, nodes)) ({ nodes, armByKey } = layoutNodes(pts, roads));

  return {
    centrelines: pts,
    nodes,
    arm: (pi, vi, dir) => armByKey.get(armKey(pi, vi, dir)),
  };
}

/** The point at fraction f (0 = right edge, 1 = left edge) of an arm's end section. */
function armSectionPoint(node: RoadNode, arm: RoadArm, f: number): [number, number] {
  const cx = node.x + arm.ux * arm.setback;
  const cz = node.z + arm.uz * arm.setback;
  const k = arm.h * (1 - 2 * f);
  return [cx + arm.uz * k, cz - arm.ux * k];
}

function junctionBoundary(node: RoadNode): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const push = (p: [number, number]) => {
    const l = out[out.length - 1];
    if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 0.05) out.push(p);
  };
  const line = (a: [number, number], b: [number, number]) => {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4);
    for (let i = 1; i < steps; i++) push([a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
  };
  const n = node.arms.length;
  for (let i = 0; i < n; i++) {
    const A = node.arms[i];
    for (let c = 0; c < ROAD_COLS; c++) push(armSectionPoint(node, A, c / (ROAD_COLS - 1)));
    const corner = node.corners[i];
    const B = node.arms[(i + 1) % n];
    const aEnd = armSectionPoint(node, A, 1);
    const bStart = armSectionPoint(node, B, 0);
    const f = corner?.fillet;
    if (f) {
      line(aEnd, [f.ax, f.az]);
      push([f.ax, f.az]);
      const steps = Math.max(2, Math.ceil((Math.abs(f.sweep) * f.r) / 1.5));
      for (let j = 1; j < steps; j++) {
        const ang = f.angA + (f.sweep * j) / steps;
        push([f.cx + Math.cos(ang) * f.r, f.cz + Math.sin(ang) * f.r]);
      }
      push([f.bx, f.bz]);
      line([f.bx, f.bz], bStart);
    } else {
      line(aEnd, bStart);
    }
  }
  // The last corner leads back to the first section point
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.05) out.pop();
  return out;
}

type Ground = (x: number, z: number) => number;

/** World-space triangles with the attributes the asphalt shader reads. */
class SurfaceAccumulator {
  private pos: number[] = [];
  private uv: number[] = [];
  private mark: number[] = [];
  private idx: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Vertices that sit on a ribbon / junction seam (their normals are welded). */
  private seams: number[] = [];

  vertex(x: number, z: number, ground: Ground, u: number, v: number, m: [number, number, number, number], seam = false): number {
    if (seam) this.seams.push(this.pos.length / 3);
    this.pos.push(x, ground(x, z), z);
    this.uv.push(u, v);
    this.mark.push(m[0], m[1], m[2], m[3]);
    return this.pos.length / 3 - 1;
  }

  /** Triangle facing up whatever order the corners come in. */
  tri(a: number, b: number, c: number): void {
    const p = this.pos;
    const e1x = p[b * 3] - p[a * 3];
    const e1z = p[b * 3 + 2] - p[a * 3 + 2];
    const e2x = p[c * 3] - p[a * 3];
    const e2z = p[c * 3 + 2] - p[a * 3 + 2];
    // y of (e1 x e2) = e1z * e2x - e1x * e2z
    if (e1z * e2x - e1x * e2z < 0) this.idx.push(a, c, b);
    else this.idx.push(a, b, c);
  }

  toGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    const p = new Float32Array(this.pos);
    const idx = this.vertexCount > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx);
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    geo.setAttribute('roadMark', new THREE.BufferAttribute(new Float32Array(this.mark), 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    // Area-weighted vertex normals (what computeVertexNormals does, without its per-vertex objects)
    const nrm = new Float32Array(p.length);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3;
      const b = idx[t + 1] * 3;
      const c = idx[t + 2] * 3;
      const e1x = p[b] - p[a];
      const e1y = p[b + 1] - p[a + 1];
      const e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a];
      const e2y = p[c + 1] - p[a + 1];
      const e2z = p[c + 2] - p[a + 2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      nrm[a] += nx;
      nrm[a + 1] += ny;
      nrm[a + 2] += nz;
      nrm[b] += nx;
      nrm[b + 1] += ny;
      nrm[b + 2] += nz;
      nrm[c] += nx;
      nrm[c + 1] += ny;
      nrm[c + 2] += nz;
    }
    for (let i = 0; i < nrm.length; i += 3) {
      const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
      nrm[i] /= l;
      nrm[i + 1] /= l;
      nrm[i + 2] /= l;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    // Ribbon ends and junction outlines are separate vertices on the same spots (their markings
    // differ). Weld their normals: shading then runs on across every seam as on one mesh.
    const sum = new Map<number, number[]>();
    const key = (i: number) => (Math.round(p[i] * 100) + 2e6) * 4e6 + (Math.round(p[i + 2] * 100) + 2e6);
    for (const v of this.seams) {
      const i = v * 3;
      const k = key(i);
      const acc = sum.get(k);
      if (acc) {
        acc[0] += nrm[i];
        acc[1] += nrm[i + 1];
        acc[2] += nrm[i + 2];
        acc[3]++;
      } else sum.set(k, [nrm[i], nrm[i + 1], nrm[i + 2], 1]);
    }
    for (const v of this.seams) {
      const i = v * 3;
      const acc = sum.get(key(i))!;
      if (acc[3] < 2) continue;
      const l = Math.hypot(acc[0], acc[1], acc[2]) || 1;
      nrm[i] = acc[0] / l;
      nrm[i + 1] = acc[1] / l;
      nrm[i + 2] = acc[2] / l;
    }
    geo.computeBoundingSphere();
    return geo;
  }
}

export interface SurfaceOptions {
  /** Height of road `pi`'s surface at (x, z) (terrain + lift, or a bridge deck). */
  groundForRoad: (pi: number) => Ground;
  /** Height of a junction polygon's surface. */
  groundForNode: (node: RoadNode) => Ground;
  /** Which roads' ribbons to build (default: all with render !== false). */
  includeRoad?: (pi: number) => boolean;
  /** Which junction polygons to build (default: all). */
  includeNode?: (node: RoadNode) => boolean;
}

/**
 * One geometry for the whole network: every ribbon piece and every junction polygon, for one
 * draw call with the shared asphalt material.
 */
export function buildRoadSurfaceGeometry(layout: RoadLayout, roads: NetworkRoad[], opts: SurfaceOptions): THREE.BufferGeometry | null {
  const out = { geo: null as THREE.BufferGeometry | null };
  const it = buildRoadSurfaceSteps(layout, roads, opts, out);
  while (!it.next().done) {
    // all at once
  }
  return out.geo;
}

/**
 * buildRoadSurfaceGeometry() in slices for the streaming scheduler: a step per road and per
 * junction, the same vertices in the same order; the geometry is left in `out.geo`.
 */
export function* buildRoadSurfaceSteps(
  layout: RoadLayout,
  roads: NetworkRoad[],
  opts: SurfaceOptions,
  out: { geo: THREE.BufferGeometry | null }
): Generator<unknown, void, unknown> {
  const acc = new SurfaceAccumulator();
  const { centrelines: pts } = layout;
  const nodeOf = new Map<RoadArm, RoadNode>();
  for (const node of layout.nodes) for (const a of node.arms) nodeOf.set(a, node);

  // Side roads give way where they meet a painted (priority) road at a real junction
  const givesWay = (pi: number, arm: RoadArm | undefined): boolean => {
    if (!arm || roads[pi].painted) return false;
    const node = nodeOf.get(arm)!;
    return node.kind === 'junction' && node.arms.length >= 3 && node.arms.some((a) => a.pi !== pi && roads[a.pi].painted);
  };

  for (let pi = 0; pi < pts.length; pi++) {
    const line = pts[pi];
    const road = roads[pi];
    if (line.length < 2 || road.render === false || (opts.includeRoad && !opts.includeRoad(pi))) continue;
    yield;
    const ground = opts.groundForRoad(pi);
    const h = road.width / 2;

    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const unit = (i: number): [number, number] => {
      const l = cum[i + 1] - cum[i] || 1;
      return [(line[i + 1][0] - line[i][0]) / l, (line[i + 1][1] - line[i][1]) / l];
    };

    // Pieces split at interior junction nodes
    const breaks = [0];
    for (let i = 1; i < line.length - 1; i++) if (layout.arm(pi, i, 1)) breaks.push(i);
    breaks.push(line.length - 1);

    for (let b = 0; b < breaks.length - 1; b++) {
      const a0 = breaks[b];
      const a1 = breaks[b + 1];
      const armS = layout.arm(pi, a0, 1);
      const armE = layout.arm(pi, a1, -1);
      const nodeS = armS ? nodeOf.get(armS) : undefined;
      const nodeE = armE ? nodeOf.get(armE) : undefined;
      const dS = armS?.setback ?? 0;
      const dE = armE?.setback ?? 0;
      if (cum[a1] - dE - (cum[a0] + dS) < 0.05) continue;

      // Cross-sections: perpendicular at junction ends, mitred along smoothed bends and at way splits
      const joints: Array<{ lx: number; lz: number; rx: number; rz: number; cum: number }> = [];
      const section = (cx: number, cz: number, mx: number, mz: number, half: number, c: number) =>
        joints.push({ lx: cx + mx * half, lz: cz + mz * half, rx: cx - mx * half, rz: cz - mz * half, cum: c });
      const endSection = (node: RoadNode | undefined, arm: RoadArm | undefined, vi: number, ux: number, uz: number, c: number, sign: 1 | -1) => {
        // (ux, uz) = forward direction of the polyline at this end; left normal (-uz, ux)
        if (node && arm && node.kind === 'mitre') {
          const s = node.cutX * -uz + node.cutZ * ux >= 0 ? 1 : -1;
          section(line[vi][0], line[vi][1], node.cutX * s, node.cutZ * s, h * node.cutScale, c);
        } else if (node && arm) {
          // Exactly the junction polygon's section points (right edge = f 0 seen from the node)
          const r = armSectionPoint(node, arm, 0);
          const l = armSectionPoint(node, arm, 1);
          // Seen along the polyline: at the start the arm points forward, at the end backward
          if (sign > 0) joints.push({ lx: l[0], lz: l[1], rx: r[0], rz: r[1], cum: c });
          else joints.push({ lx: r[0], lz: r[1], rx: l[0], rz: l[1], cum: c });
        } else {
          section(line[vi][0], line[vi][1], -uz, ux, h, c);
        }
      };

      const [sux, suz] = unit(a0);
      endSection(nodeS, armS, a0, sux, suz, cum[a0] + dS, 1);
      for (let k = a0 + 1; k < a1; k++) {
        const [u1x, u1z] = unit(k - 1);
        const [u2x, u2z] = unit(k);
        let mx = -u1z - u2z;
        let mz = u1x + u2x;
        const ml = Math.hypot(mx, mz);
        let scale = 1;
        if (ml < 1e-3) {
          mx = -u1z;
          mz = u1x;
        } else {
          mx /= ml;
          mz /= ml;
          scale = Math.min(2, 1 / Math.max(1e-3, mx * -u1z + mz * u1x));
        }
        section(line[k][0], line[k][1], mx, mz, h * scale, cum[k]);
      }
      const [eux, euz] = unit(a1 - 1);
      endSection(nodeE, armE, a1, eux, euz, cum[a1] - dE, -1);

      const sStart = cum[a0] + dS;
      const sEnd = cum[a1] - dE;
      let flags = road.painted ? ROAD_MARK_PAINTED : 0;
      if (nodeS?.kind === 'junction') flags |= ROAD_MARK_START_JUNCTION;
      if (nodeE?.kind === 'junction') flags |= ROAD_MARK_END_JUNCTION;
      if (givesWay(pi, armS)) flags |= ROAD_MARK_GIVE_WAY_START;
      if (givesWay(pi, armE)) flags |= ROAD_MARK_GIVE_WAY_END;

      let prevRow: number[] | null = null;
      for (let j = 0; j < joints.length - 1; j++) {
        const J0 = joints[j];
        const J1 = joints[j + 1];
        const rows = Math.max(1, Math.ceil((J1.cum - J0.cum) / ROAD_ROW_STEP));
        for (let r = prevRow ? 1 : 0; r <= rows; r++) {
          const t = r / rows;
          const lx = J0.lx + (J1.lx - J0.lx) * t;
          const lz = J0.lz + (J1.lz - J0.lz) * t;
          const rx = J0.rx + (J1.rx - J0.rx) * t;
          const rz = J0.rz + (J1.rz - J0.rz) * t;
          const s = J0.cum + (J1.cum - J0.cum) * t;
          const mark: [number, number, number, number] = [road.width, flags, s - sStart, sEnd - s];
          const row: number[] = [];
          for (let c = 0; c < ROAD_COLS; c++) {
            const f = c / (ROAD_COLS - 1);
            const seam = (j === 0 && r === 0) || (j === joints.length - 2 && r === rows);
            row.push(acc.vertex(rx + (lx - rx) * f, rz + (lz - rz) * f, ground, f, s / DASH_PERIOD, mark, seam));
          }
          if (prevRow) {
            for (let c = 0; c < ROAD_COLS - 1; c++) {
              acc.tri(prevRow[c], prevRow[c + 1], row[c + 1]);
              acc.tri(prevRow[c], row[c + 1], row[c]);
            }
          }
          prevRow = row;
        }
      }
    }
  }

  // Junction polygons: fan around the node through the exact ribbon end vertices
  const NONE: [number, number, number, number] = [0, 0, 0, 0];
  for (const node of layout.nodes) {
    const boundary = node.boundary;
    if (node.kind !== 'junction' || boundary.length < 3 || (opts.includeNode && !opts.includeNode(node))) continue;
    yield;
    const ground = opts.groundForNode(node);
    let vert = (x: number, z: number, seam = false) => acc.vertex(x, z, ground, 0.5, 0, NONE, seam);
    // A painted road straight through (two opposite painted arms with no side street between)
    const thru = node.corners.find(
      (c) =>
        c.phi > PHI_STRAIGHT &&
        roads[c.a.pi].painted &&
        roads[c.b.pi].painted &&
        c.a.ux * c.b.ux + c.a.uz * c.b.uz < -0.9 &&
        Math.abs(c.a.h - c.b.h) < 0.2
    );
    if (thru) {
      const [p0x, p0z] = armSectionPoint(node, thru.a, 1);
      const [p1x, p1z] = armSectionPoint(node, thru.b, 0);
      const dl = Math.hypot(p1x - p0x, p1z - p0z) || 1;
      let nx = -(p1z - p0z) / dl;
      let nz = (p1x - p0x) / dl;
      if ((node.x - p0x) * nx + (node.z - p0z) * nz < 0) {
        nx = -nx;
        nz = -nz;
      }
      // Along: the arc length of arm A's way, continued through the node
      const A = thru.a;
      const line = pts[A.pi];
      let sNode = 0;
      for (let i = 1; i <= A.vi; i++) sNode += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      const fx = A.dir === 1 ? A.ux : -A.ux;
      const fz = A.dir === 1 ? A.uz : -A.uz;
      const mark: [number, number, number, number] = [0, ROAD_MARK_THROUGH, A.h * 2, 0];
      vert = (x: number, z: number, seam = false) =>
        acc.vertex(
          x,
          z,
          ground,
          (x - p0x) * nx + (z - p0z) * nz,
          (sNode + (x - node.x) * fx + (z - node.z) * fz) / DASH_PERIOD,
          mark,
          seam
        );
    }
    const m = boundary.length;
    const maxR = Math.max(...boundary.map(([x, z]) => Math.hypot(x - node.x, z - node.z)));
    const rings = Math.max(1, Math.ceil(maxR / 4));
    const centre = vert(node.x, node.z);
    const ringIdx: number[][] = [];
    for (let i = 1; i <= rings; i++) {
      ringIdx.push(
        boundary.map(([bx, bz]) =>
          i === rings ? vert(bx, bz, true) : vert(node.x + ((bx - node.x) * i) / rings, node.z + ((bz - node.z) * i) / rings)
        )
      );
    }
    for (let j = 0; j < m; j++) {
      const j1 = (j + 1) % m;
      const [ax, az] = boundary[j];
      const [bx, bz] = boundary[j1];
      // Skip wedges whose corners are out of angular order (would fold over a ribbon)
      if ((ax - node.x) * (bz - node.z) - (az - node.z) * (bx - node.x) <= 1e-6) continue;
      acc.tri(centre, ringIdx[0][j], ringIdx[0][j1]);
      for (let i = 0; i < rings - 1; i++) {
        acc.tri(ringIdx[i][j], ringIdx[i + 1][j], ringIdx[i + 1][j1]);
        acc.tri(ringIdx[i][j], ringIdx[i + 1][j1], ringIdx[i][j1]);
      }
    }
  }

  yield;
  out.geo = acc.vertexCount > 0 ? acc.toGeometry() : null;
}

/** Core road layout, computed once: RoadBuilder draws it, Vegetation keeps grass off it. */
let coreLayout: RoadLayout | null = null;
export function coreRoadNetwork(): { layout: RoadLayout; roads: NetworkRoad[] } {
  const roads: NetworkRoad[] = OSM_POLYLINES.map((p) => ({
    points: p.points,
    width: p.width,
    // Only ul. Beskidzka and ul. Piastowska are marked two-lane roads; every other street is
    // plain unpainted asphalt
    painted: /Beskidzka|Piastowska/.test(p.name),
  }));
  coreLayout ??= computeRoadLayout(roads);
  return { layout: coreLayout, roads };
}

/** Identifies a road polyline by its shape (streamed chunks and basinRoadIndex.json share it). */
export function roadShapeKey(points: ReadonlyArray<readonly [number, number] | readonly number[]>): string {
  const a = points[0];
  const b = points[points.length - 1];
  return `${points.length}|${a[0].toFixed(1)},${a[1].toFixed(1)}|${b[0].toFixed(1)},${b[1].toFixed(1)}`;
}

export interface BasinRoadNetwork {
  layout: RoadLayout;
  roads: NetworkRoad[];
  /** The way is a road bridge itself (its ribbon lies on the deck). */
  bridge: boolean[];
  /** roadShapeKey -> road index */
  byKey: Map<string, number>;
}

/**
 * The streamed roads of the whole basin and the Przegibek corridor as ONE network, computed
 * once. A way lives in the chunk of its first point but runs on into its neighbours, so a side
 * street and the road it joins are often stored in different chunks: laid out per chunk, their
 * junction would not exist (both ribbons ran into each other with square ends and crossing
 * markings). Each chunk draws its own ways' ribbons from this layout, plus every junction one of
 * its ways takes part in. A junction two loaded chunks share is drawn by both from the same
 * vertices, so the copies are pixel-identical and cannot z-fight.
 */
let basinNetwork: BasinRoadNetwork | null = null;
export function basinRoadNetwork(): BasinRoadNetwork {
  if (basinNetwork) return basinNetwork;
  const index = basinRoadIndex as unknown as Array<[string, number, number[][], number?]>;
  const roads: NetworkRoad[] = [];
  const bridge: boolean[] = [];
  const byKey = new Map<string, number>();
  for (const [, w, pts, flags = 0] of index) {
    byKey.set(roadShapeKey(pts), roads.length);
    roads.push({ points: pts.map((p) => [p[0], p[1]] as [number, number]), width: widenForDrift(w), painted: (flags & 1) !== 0 });
    bridge.push((flags & 2) !== 0);
  }
  basinNetwork = { layout: computeRoadLayout(roads), roads, bridge, byKey };
  // Every junction of the basin keeps trees and sign posts off it, whichever chunk draws it;
  // for the movers it becomes asphalt when the chunk that draws it goes live (WorldStreamer)
  for (const node of basinNetwork.layout.nodes) {
    if (node.kind === 'junction' && node.boundary.length >= 3) registerJunctionLayout(node.boundary);
  }
  return basinNetwork;
}
