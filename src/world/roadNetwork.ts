import * as THREE from 'three';
import polygonClipping, { type Ring } from 'polygon-clipping';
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
/** A one-way carriageway: edge lines, no centre line. */
export const ROAD_MARK_ONEWAY = 64;
/**
 * The approach to a splitter island (P-21): where a road splits into a pair of one-way
 * carriageways, the ground between their inner lane lines before the island's nose is hatched.
 * uv.x > 1 there (beyond the lane line), uv.y * 22 = metres from the split.
 */
export const ROAD_MARK_HATCH = 128;

export interface NetworkRoad {
  points: Array<[number, number]>;
  /** Carriageway width (m), already widened for drifting. */
  width: number;
  /** Painted edge lines and dashed centre line; side roads meeting it get give-way lines. */
  painted: boolean;
  /** false: shapes the junctions it meets, but its own ribbon is drawn elsewhere (roundabout rings). */
  render?: boolean;
  /** Street name (OSM), when known. */
  name?: string;
  /** A roundabout's ring way: arms entering it give way. */
  ring?: boolean;
  /** A road bridge (elevated deck): never T-snapped to a road passing under or over it. */
  bridge?: boolean;
  /**
   * Set by the lane model (computeRoadLayout): one of a pair of one-way carriageways (a dual
   * carriageway, a roundabout approach split round a splitter island). Its width is then one
   * lane's, and it has edge lines but no centre line.
   */
  oneway?: boolean;
  /** Direction of travel on a one-way carriageway: +1 from points[0] to the last point, -1 back. */
  flow?: 1 | -1;
  /** Set by the lane model on a one-way carriageway: its partner and the tapers where it splits. */
  lane?: LaneInfo;
}

/** Where a pair of one-way carriageways leaves a two-way road (a 'split' node), seen from one of them. */
export interface LaneTaper {
  /** Metres from the split at s = 0 of this road's centreline, and +1 / -1 as s grows. */
  sigma0: number;
  dir: 1 | -1;
  /** Taper length (m): the carriageway reaches its own width and the island its kerb line here. */
  L: number;
  /** Width of the two-way road at the split. */
  W: number;
  /** Tangent of the angle between this carriageway and the two-way road's direction at the split. */
  tanTheta: number;
}

export interface LaneInfo {
  /** Index of the pair in RoadLayout.pairs. */
  pair: number;
  /** The side facing away from the partner: +1 = the joints' l side (left normal (-uz, ux)). */
  outer: 1 | -1;
  /** The partner carriageway's centreline (its whole chain of ways). */
  partner: Array<[number, number]>;
  tapers: LaneTaper[];
}

/** A pair of one-way carriageways round a splitter island: each side a chain of ways. */
export interface CarriagewayPair {
  sides: Array<{ roads: number[]; fwd: boolean[] }>;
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
  /** A fillet added outside the junction polygon (addCornerFillets): the asphalt patch it rounds. */
  patch?: Array<[number, number]>;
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
  /**
   * 'mitre': a plain way split, ribbons meet on a cut through the node; 'junction': a polygon;
   * 'split': a two-way road parting into a pair of one-way carriageways (they taper out of its
   * end section, no polygon).
   */
  kind: 'junction' | 'mitre' | 'split';
  /** On a 'split' node: the two-way road's arm. */
  trunk?: RoadArm;
  /** Draw the boundary as it is, even where it crosses itself (validator baseline only). */
  rawOutline?: boolean;
  /** On a 'split' node: the outlines of the carriageways within their taper (asphalt for the movers). */
  taperPolys?: Array<Array<[number, number]>>;
  /** Cut direction (unit) of a mitre node, and the half-width scale along it. */
  cutX: number;
  cutZ: number;
  cutScale: number;
  /** On a roundabout's ring (RoundaboutBuilder draws the ring itself): the polygon stays as laid out. */
  onRing?: boolean;
  /** A setback limit left neighbouring arms overlapping (fillets are dropped then). */
  capped: boolean;
  /** Outline of the junction polygon, counter-clockwise; empty for a mitre node. */
  boundary: Array<[number, number]>;
}

export interface RoadLayout {
  centrelines: Array<Array<[number, number]>>;
  nodes: RoadNode[];
  /** Pairs of one-way carriageways (the lane model). */
  pairs: CarriagewayPair[];
  /** LayoutOptions.kerbFixes (validator baselines turn them off). */
  kerbFixes: boolean;
  arm(pi: number, vi: number, dir: 1 | -1): RoadArm | undefined;
}

const ROAD_COLS = 5;
const ROAD_ROW_STEP = 2.5;
export const DASH_PERIOD = 22;
const MAX_FILLET_TANGENT = 16;
/** A width change at a junction tapers over at least this many metres along per metre across. */
const TAPER_RATIO = 5;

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
        if (!!roads[qi].bridge !== !!roads[pi].bridge) return;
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
  roads: NetworkRoad[],
  splits = true,
  fixes = true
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
      onRing: arms.some((a) => roads[a.pi].ring),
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

    // A two-way road parting into a pair of one-way carriageways: no polygon, the carriageways
    // taper out of its end section (ribbonPieces)
    if (splits && n === 3) {
      const lanes = arms.filter((a) => roads[a.pi].lane);
      const trunk = arms.find((a) => !roads[a.pi].lane);
      if (lanes.length === 2 && trunk && roads[lanes[0].pi].lane!.pair === roads[lanes[1].pi].lane!.pair && lanes[0].pi !== lanes[1].pi) {
        const cx = -trunk.ux;
        const cz = -trunk.uz;
        const [p, q] = lanes;
        const cos45 = Math.SQRT1_2;
        const sideP = cx * p.uz - cz * p.ux;
        const sideQ = cx * q.uz - cz * q.ux;
        if (p.ux * cx + p.uz * cz > cos45 && q.ux * cx + q.uz * cz > cos45 && sideP * sideQ < 0) {
          node.kind = 'split';
          node.trunk = trunk;
          for (const a of arms) {
            a.required = 0;
            a.setback = 0;
          }
          continue;
        }
      }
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
    // A nearly straight side between arms of different width: the polygon's chord from one edge
    // to the other is the taper, so it gets at least TAPER_RATIO metres along per metre across
    // (the narrower arm is set back further, as far as its segment and other corner allow)
    for (const corner of fixes ? corners : []) {
      if (corner.phi <= (120 * Math.PI) / 180 || corner.fillet) continue;
      const { a: A, b: B } = corner;
      const lateral = Math.abs(A.h - B.h);
      if (lateral < 0.3) continue;
      const narrow = A.h < B.h ? A : B;
      const wide = narrow === A ? B : A;
      const other = narrow === A ? narrow.right : narrow.left;
      const otherTan = other?.fillet ? (other.a === narrow ? other.fillet.tA : other.fillet.tB) : Infinity;
      const want = lateral * TAPER_RATIO - wide.setback;
      narrow.setback = Math.max(narrow.setback, Math.min(want, narrow.maxSetback, otherTan - 0.05));
    }
    node.boundary = junctionBoundary(node);
  }

  return { nodes, armByKey };
}

const armKey = (pi: number, vi: number, dir: number) => `${pi}:${vi}:${dir}`;
const PHI_STRAIGHT = (160 * Math.PI) / 180;
/** Wider than this, the corner is the outside of a bend (junctionBoundary rounds it). */
const PHI_OUTER = (183 * Math.PI) / 180;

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
 * A curve in place of the corner at `q`, from the metres before it that the corner's mitre would
 * keep anyway (maxSetback in layoutNodes: the junction loses no room) to up to `ahead` metres past
 * it along the way. `h`: half the road's width. `end`: the vertex after q. Null: hardly a bend, or no room.
 */
function roundedBend(
  line: ReadonlyArray<readonly [number, number]>,
  node: { x: number; z: number },
  q: [number, number],
  end: number,
  dir: 1 | -1,
  h: number,
  ahead: number
): { pts: Array<[number, number]>; end: number } | null {
  if (ahead < 1) return null;
  let [x, z] = q;
  let left = ahead;
  let j = end;
  for (;;) {
    const l = Math.hypot(line[j][0] - x, line[j][1] - z);
    if (l > left) {
      x += ((line[j][0] - x) * left) / l;
      z += ((line[j][1] - z) * left) / l;
      break;
    }
    if (j + dir < 0 || j + dir >= line.length) return null;
    left -= l;
    [x, z] = line[j];
    j += dir;
  }
  const inLen = Math.hypot(q[0] - node.x, q[1] - node.z);
  const ux = (q[0] - node.x) / inLen;
  const uz = (q[1] - node.z) / inLen;
  const outLen = Math.hypot(x - q[0], z - q[1]);
  if (outLen < 0.8 || (ux * (x - q[0]) + uz * (z - q[1])) / outLen > 0.995) return null;
  const nextLen = Math.hypot(line[end][0] - q[0], line[end][1] - q[1]);
  const cos = nextLen > 0.05 ? (ux * (line[end][0] - q[0]) + uz * (line[end][1] - q[1])) / nextLen : 1;
  const back = Math.min(inLen * 0.4, h * Math.min(2, Math.sqrt(Math.max(0, (1 - cos) / (1 + cos)))) * 0.75 - 0.4);
  if (back < 0.3) return null;
  // Leaves along the arm, arrives along the way: both handles long, so the turn is spread over the
  // whole curve and the road's outer edge has no corner left
  const ax = q[0] - ux * back;
  const az = q[1] - uz * back;
  const chord = Math.hypot(x - ax, z - az);
  const toLen = Math.hypot(line[j][0] - x, line[j][1] - z);
  const vx = toLen > 0.05 ? (line[j][0] - x) / toLen : (x - q[0]) / outLen;
  const vz = toLen > 0.05 ? (line[j][1] - z) / toLen : (z - q[1]) / outLen;
  const bx = ax + ux * chord * 0.45;
  const bz = az + uz * chord * 0.45;
  const cx = x - vx * chord * 0.35;
  const cz = z - vz * chord * 0.35;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const o = 1 - t;
    const [a, b, c, d] = [o * o * o, 3 * o * o * t, 3 * o * t * t, t * t * t];
    pts.push([a * ax + b * bx + c * cx + d * x, a * az + b * bz + c * cz + d * z]);
  }
  return { pts, end: j };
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
  const edits: Array<{ pi: number; lo: number; hi: number; q: Array<[number, number]> }> = [];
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
          // The bend the straightening leaves at its far end is rounded, beyond the metres the
          // junction needs, as far as the next node's half of the way allows
          const round = target === goal ? roundedBend(line, node, q, end, arm.dir, arm.h, Math.min(8, limit - target)) : null;
          if (round) {
            edits.push({ pi: arm.pi, lo: Math.min(arm.vi, round.end), hi: Math.max(arm.vi, round.end), q: arm.dir === 1 ? round.pts : round.pts.reverse() });
          } else edits.push({ pi: arm.pi, lo, hi, q: [q] });
          break;
        }
      }
    }
  }
  if (edits.length === 0) return false;
  edits.sort((a, b) => a.pi - b.pi || b.lo - a.lo);
  for (const e of edits) pts[e.pi].splice(e.lo + 1, e.hi - e.lo - 1, ...e.q);
  return true;
}

/** Width of one lane of a one-way carriageway cut from a two-way road of (widened) width w. */
export function onewayCarriagewayWidth(w: number): number {
  return Math.min(w, Math.max(4.2, 0.55 * w + 0.3));
}

/** Distance from (x, z) to a polyline. */
function distToLine(x: number, z: number, line: Array<[number, number]>): number {
  let d = Infinity;
  for (let i = 0; i < line.length - 1; i++) d = Math.min(d, pointToSegmentDistance(x, z, line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]));
  return d;
}

/**
 * Lane model: finds pairs of one-way carriageways. OSM draws a dual carriageway, and every
 * roundabout approach split round a splitter island, as two ways that leave one node at a
 * narrow angle, run side by side and end next to each other (at the ring, or where they join
 * again). Each was carrying the full two-way width, so the two ribbons lay over each other and
 * their markings crossed. Here each gets one lane's width (the island between them is what the
 * surface leaves open, roadSurface.ts) and is flagged one-way (no centre line).
 * The source data has no oneway tags, so the pairing is geometric.
 */
function detectCarriagewayPairs(pts: Array<Array<[number, number]>>, roads: NetworkRoad[]): CarriagewayPair[] {
  const clusters = clusterVertices(pts).filter((c) => new Set(c.members.map((m) => m[0])).size >= 2);
  const clusterAt = new Map<string, (typeof clusters)[number]>();
  for (const c of clusters) for (const [pi, vi] of c.members) clusterAt.set(`${pi}:${vi}`, c);
  const isEnd = (pi: number, vi: number) => vi === 0 || vi === pts[pi].length - 1;

  /** The way from its end at vi, continued through plain way splits, as one polyline. */
  const chain = (pi0: number, vi0: number): { roads: number[]; fwd: boolean[]; line: Array<[number, number]> } => {
    const used: number[] = [];
    const fwd: boolean[] = [];
    const line: Array<[number, number]> = [];
    let pi = pi0;
    let fromStart = vi0 === 0;
    let len = 0;
    for (;;) {
      used.push(pi);
      fwd.push(fromStart);
      const l = fromStart ? pts[pi] : pts[pi].slice().reverse();
      for (const p of line.length ? l.slice(1) : l) {
        const q = line[line.length - 1];
        if (q) len += Math.hypot(p[0] - q[0], p[1] - q[1]);
        line.push(p);
      }
      const endVi = fromStart ? pts[pi].length - 1 : 0;
      const c = clusterAt.get(`${pi}:${endVi}`);
      if (!c || c.members.length !== 2 || len > 600) break;
      const [qi, qv] = c.members[0][0] === pi ? c.members[1] : c.members[0];
      if (qi === pi || used.includes(qi) || roads[qi].ring || !isEnd(qi, qv)) break;
      if (Math.abs(roads[qi].width - roads[pi].width) > 1.6) break;
      pi = qi;
      fromStart = qv === 0;
    }
    return { roads: used, fwd, line };
  };
  const dirAt = (line: Array<[number, number]>, d: number): [number, number] => {
    let acc = 0;
    for (let i = 0; i < line.length - 1; i++) {
      const l = Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]);
      acc += l;
      if (acc >= d || i === line.length - 2) {
        const dx = line[i + 1][0] - line[0][0];
        const dz = line[i + 1][1] - line[0][1];
        const n = Math.hypot(dx, dz) || 1;
        return [dx / n, dz / n];
      }
    }
    return [1, 0];
  };
  const lengthOf = (line: Array<[number, number]>) => {
    let s = 0;
    for (let i = 1; i < line.length; i++) s += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    return s;
  };

  const endCluster = (C: { roads: number[]; fwd: boolean[] }) => {
    const r = C.roads[C.roads.length - 1];
    return clusterAt.get(`${r}:${C.fwd[C.roads.length - 1] ? pts[r].length - 1 : 0}`);
  };
  const waysAt = (c: (typeof clusters)[number] | undefined, skip: number[]) => new Set((c?.members ?? []).map((m) => m[0]).filter((r) => !skip.includes(r)));
  const endsOf = (r: number) => [clusterAt.get(`${r}:0`), clusterAt.get(`${r}:${pts[r].length - 1}`)].filter((c) => c !== undefined);
  const sameFarEnd = (A: { roads: number[]; fwd: boolean[] }, B: { roads: number[]; fwd: boolean[] }): boolean => {
    const ca = endCluster(A);
    const cb = endCluster(B);
    if (!ca || !cb) return false;
    if (ca === cb) return true;
    const skip = [...A.roads, ...B.roads];
    const wa = waysAt(ca, skip);
    const wb = waysAt(cb, skip);
    for (const r of wa) if (wb.has(r)) return true;
    for (const r of wa) {
      const ends = new Set(endsOf(r));
      for (const q of wb) if (endsOf(q).some((c) => ends.has(c))) return true;
    }
    return false;
  };
  const narrowed = new Map<number, number>();
  const flows = new Map<number, 1 | -1>();
  const pairs: CarriagewayPair[] = [];
  const pairKeys = new Set<string>();
  for (const c of clusters) {
    const ends = c.members.filter(([pi, vi]) => isEnd(pi, vi) && !roads[pi].ring && pts[pi].length >= 2);
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        const [pa, va] = ends[i];
        const [pb, vb] = ends[j];
        if (pa === pb || Math.abs(roads[pa].width - roads[pb].width) > 1.6) continue;
        if ((roads[pa].name ?? '') !== (roads[pb].name ?? '')) continue;
        const A = chain(pa, va);
        const B = chain(pb, vb);
        if (A.roads.some((r) => B.roads.includes(r))) continue;
        const la = lengthOf(A.line);
        const lb = lengthOf(B.line);
        if (la < 12 || lb < 12 || Math.max(la, lb) > 1.8 * Math.min(la, lb) + 20) continue;
        const [ax, az] = dirAt(A.line, 10);
        const [bx, bz] = dirAt(B.line, 10);
        if (ax * bx + az * bz < Math.cos((50 * Math.PI) / 180)) continue;
        const ea = A.line[A.line.length - 1];
        const eb = B.line[B.line.length - 1];
        if (Math.hypot(ea[0] - eb[0], ea[1] - eb[1]) > 60) continue;
        // ... and end on the same thing: the same node, a way both ends meet (the road they join,
        // a roundabout ring), or ways one hop apart (the ring's segments). A fork whose branches
        // lead to different places is two two-way roads, not a pair
        if (!sameFarEnd(A, B)) continue;
        // Side by side all along: samples of A stay within 45 m of B
        const ds: number[] = [];
        let ok = true;
        for (let k = 1; k < A.line.length && ok; k++) {
          const d = distToLine(A.line[k][0], A.line[k][1], B.line);
          if (d > 45) ok = false;
          ds.push(d);
        }
        if (!ok || ds.length === 0) continue;
        ds.sort((x, y) => x - y);
        const dMed = ds[Math.floor(ds.length / 2)];
        // Right-hand traffic: the carriageway on the right of the way out of the split carries
        // traffic away from it, the other one back towards it
        const nx = c.x;
        const nz = c.z;
        const mx = (ea[0] + eb[0]) / 2 - nx;
        const mz = (ea[1] + eb[1]) / 2 - nz;
        const midA = A.line[Math.floor(A.line.length / 2)];
        const aRight = (midA[0] - nx) * -mz + (midA[1] - nz) * mx > 0;
        A.roads.forEach((r, k) => flows.set(r, A.fwd[k] === aRight ? 1 : -1));
        B.roads.forEach((r, k) => flows.set(r, B.fwd[k] === !aRight ? 1 : -1));
        // Found from both ends when the two carriageways join again: recorded once
        const ka = [...A.roads].sort((x, y) => x - y).join(',');
        const kb = [...B.roads].sort((x, y) => x - y).join(',');
        const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        if (!pairKeys.has(key)) {
          pairKeys.add(key);
          pairs.push({ sides: [A, B].map((c) => ({ roads: c.roads, fwd: c.fwd })) });
        }
        for (const r of [...A.roads, ...B.roads]) {
          // One lane each, and room for an island where the two run parallel
          const w = Math.max(3.8, Math.min(onewayCarriagewayWidth(roads[r].width), dMed - 1));
          narrowed.set(r, Math.min(narrowed.get(r) ?? Infinity, Math.min(roads[r].width, w)));
        }
      }
    }
  }
  for (const [r, w] of narrowed) {
    roads[r].width = w;
    roads[r].oneway = true;
    roads[r].flow = flows.get(r);
  }
  // A way in two pairs (it should not be) keeps the first
  pairs.forEach((p, id) => {
    for (const side of p.sides) {
      for (const r of side.roads) roads[r].lane ??= { pair: id, outer: 1, partner: [], tapers: [] };
    }
  });
  return pairs;
}

/** Longest taper (m) over which a one-way carriageway parts from the two-way road. */
const TAPER_MAX = 32;
/** Kerb of the splitter island this far beyond the lane line at its nose (closes to 0 by L). */
const NOSE_GAP = 0.6;
/** The island's nose is this far into the taper (fraction of L); the P-21 hatching lies before it. */
const NOSE_AT = 0.45;

/**
 * Fills in each one-way carriageway's LaneInfo once the layout is final: which side faces away
 * from its partner, the partner's centreline, and a taper at every end where the pair parts
 * from a two-way road ('split' node).
 */
function attachLanes(pts: Array<Array<[number, number]>>, roads: NetworkRoad[], pairs: CarriagewayPair[], nodes: RoadNode[]): void {
  const splitAt = new Map<string, RoadNode>();
  for (const n of nodes) if (n.kind === 'split') splitAt.set(`${n.x.toFixed(2)},${n.z.toFixed(2)}`, n);
  const segLen = (l: Array<[number, number]>) => {
    let t = 0;
    for (let i = 1; i < l.length; i++) t += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]);
    return t;
  };
  const chainLine = (side: { roads: number[]; fwd: boolean[] }) => {
    const line: Array<[number, number]> = [];
    side.roads.forEach((r, k) => {
      const l = side.fwd[k] ? pts[r] : pts[r].slice().reverse();
      for (const p of line.length ? l.slice(1) : l) line.push(p);
    });
    return line;
  };
  pairs.forEach((pair, id) => {
    const lines = pair.sides.map(chainLine);
    pair.sides.forEach((side, si) => {
      const line = lines[si];
      const partner = lines[1 - si];
      if (line.length < 2 || partner.length < 2) return;
      const chainLen = segLen(line);
      const L = Math.min(TAPER_MAX, 0.4 * chainLen);
      const ends: Array<{ node: RoadNode; atStart: boolean }> = [];
      for (const atStart of [true, false]) {
        const p = atStart ? line[0] : line[line.length - 1];
        const node = splitAt.get(`${p[0].toFixed(2)},${p[1].toFixed(2)}`);
        const r = atStart ? side.roads[0] : side.roads[side.roads.length - 1];
        if (node && node.arms.some((a) => a.pi === r)) ends.push({ node, atStart });
      }
      let off = 0;
      side.roads.forEach((r, k) => {
        const lane = roads[r].lane;
        if (!lane || lane.pair !== id) return;
        const len = segLen(pts[r]);
        const fwd = side.fwd[k];
        lane.partner = partner;
        // The partner's side: from the middle of this way
        const l = pts[r];
        const i = Math.max(0, Math.floor((l.length - 2) / 2));
        const [x1, z1] = l[i];
        const [x2, z2] = l[i + 1];
        const sl = Math.hypot(x2 - x1, z2 - z1) || 1;
        const mx = (x1 + x2) / 2;
        const mz = (z1 + z2) / 2;
        const q = nearestOnLine(mx, mz, partner);
        const left = (q[0] - mx) * (-(z2 - z1) / sl) + (q[1] - mz) * ((x2 - x1) / sl) > 0;
        lane.outer = left ? -1 : 1;
        lane.tapers = [];
        for (const { node, atStart } of ends) {
          const trunk = node.trunk!;
          const arm = node.arms.find((a) => a.pi === side.roads[atStart ? 0 : side.roads.length - 1] && a !== trunk)!;
          const cos = Math.max(0.5, Math.min(1, -(arm.ux * trunk.ux + arm.uz * trunk.uz)));
          const tanTheta = Math.min(Math.tan(Math.PI / 6), Math.sqrt(1 - cos * cos) / cos);
          // sigma = metres from this split; along the chain from its start: off + (fwd ? s : len - s)
          if (atStart) lane.tapers.push(fwd ? { sigma0: off, dir: 1, L, W: trunk.h * 2, tanTheta } : { sigma0: off + len, dir: -1, L, W: trunk.h * 2, tanTheta });
          else lane.tapers.push(fwd ? { sigma0: chainLen - off, dir: -1, L, W: trunk.h * 2, tanTheta } : { sigma0: chainLen - off - len, dir: 1, L, W: trunk.h * 2, tanTheta });
        }
        off += len;
      });
    });
  });
}

function nearestOnLine(x: number, z: number, line: Array<[number, number]>): [number, number] {
  let best = Infinity;
  let q: [number, number] = line[0];
  for (let i = 0; i < line.length - 1; i++) {
    const [x1, z1] = line[i];
    const [x2, z2] = line[i + 1];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / l2));
    const px = x1 + dx * t;
    const pz = z1 + dz * t;
    const d = (x - px) ** 2 + (z - pz) ** 2;
    if (d < best) {
      best = d;
      q = [px, pz];
    }
  }
  return q;
}

export interface LaneSection {
  /** Half-widths from the centreline (m): outer asphalt edge, inner lane line, inner asphalt edge. */
  ho: number;
  li: number;
  ai: number;
  /** Metres from the nearest split (Infinity when none is within its taper). */
  sigma: number;
  taper: LaneTaper | null;
  /** Before the island's nose: the ground between the lane lines is hatched (P-21). */
  hatch: boolean;
}

/**
 * Cross-section of a one-way carriageway at s metres along its render centreline (point x, z):
 *  - the outer edge leaves the two-way road's edge tangentially (Hermite, slope -tan(theta)) and
 *    eases to the carriageway's own half-width by the end of the taper;
 *  - the inner lane line leaves the two-way road's centre line (smoothstep) for its own place;
 *  - the asphalt runs on to the middle between the pair until the island's nose (NOSE_AT * L),
 *    from where the island widens from a point to its kerb line NOSE_GAP beyond the lane line
 *    (closing to the line by the end of the taper, where the carriageway is symmetric again).
 */
export function laneSection(road: NetworkRoad, s: number, x: number, z: number): LaneSection {
  const hw = road.width / 2;
  const lane = road.lane;
  let best: LaneTaper | null = null;
  let sig = Infinity;
  for (const t of lane?.tapers ?? []) {
    const sg = t.sigma0 + t.dir * s;
    if (sg >= -0.05 && sg < t.L && sg < sig) {
      sig = Math.max(0, sg);
      best = t;
    }
  }
  if (!best || !lane) return { ho: hw, li: hw, ai: hw, sigma: sig, taper: null, hatch: false };
  const k = sig / best.L;
  const k2 = k * k;
  const k3 = k2 * k;
  const herm = (2 * k3 - 3 * k2 + 1) * (best.W / 2) + (k3 - 2 * k2 + k) * (-best.tanTheta * best.L) + (-2 * k3 + 3 * k2) * hw;
  const ho = Math.max(hw, herm);
  const sm = k2 * (3 - 2 * k);
  const li = hw * sm;
  const mo = distToLine(x, z, lane.partner) / 2;
  const g = NOSE_GAP * (1 - sm);
  const nose = NOSE_AT * best.L;
  const ramp = Math.min(6, 0.5 * best.L);
  const r = Math.max(0, Math.min(1, (sig - nose) / ramp));
  // Island half-width from the middle between the pair (0 before the nose)
  const rs = r * r * (3 - 2 * r);
  const ih = Math.max(0, mo - li - g) * rs;
  // Before the nose the two carriageways meet in the middle (0.15 m overlap, resolved by the area)
  // Where the pair runs closer than a lane apart no island fits: the asphalt reaches the lane line
  // (and the partner's, which the area resolves), as it does past the taper
  const ai = Math.max(li, mo + 0.15 * (1 - rs) - ih);
  return { ho, li, ai, sigma: sig, taper: best, hatch: sig < nose };
}

/**
 * Distance from the centreline to road pi's drawn asphalt edge on `side` (+1 = the l side, as
 * the pavement builder counts it) at s metres along its render centreline: the taper profile
 * on a one-way carriageway, half the width elsewhere.
 */
export function roadEdgeOffset(road: NetworkRoad, side: 1 | -1, s: number, x: number, z: number): number {
  if (!road.lane || road.lane.tapers.length === 0) return road.width / 2;
  const p = laneSection(road, s, x, z);
  return side === road.lane.outer ? p.ho : p.ai;
}

/**
 * Kerb fillets in the corners the junction polygon could not round (no room between the node
 * and the arms' tangent points, or a capped node whose polygon stops short of the edges'
 * crossing): a patch of asphalt bounded by the two edges and the kerb arc, added to the area
 * surface (roadSurface.ts) next to the polygon. The corner then gets a fillet like any other, so
 * pavements turn it on a kerb return and the movers count the patch as asphalt.
 */
function addCornerFillets(_pts: Array<Array<[number, number]>>, nodes: RoadNode[]): void {
  for (const node of nodes) {
    if (node.kind !== 'junction') continue;
    for (const corner of node.corners) {
      if (corner.fillet) continue;
      const { a: A, b: B, phi } = corner;
      if (phi > PHI_STRAIGHT || phi < (25 * Math.PI) / 180) continue;
      const s = Math.sin(phi);
      const co = Math.cos(phi);
      const a0 = (B.h + A.h * co) / s;
      const b0 = (A.h + B.h * co) / s;
      const tan = Math.tan(phi / 2);
      // Tangent points past the polygon's own edge points and on the arms' first straight segment
      const tMin = Math.max(0, A.setback - a0, B.setback - b0) + 0.3;
      const tMax = Math.min(A.segLen - a0, B.segLen - b0) - 0.5;
      const t = Math.min(kerbRadius(A.h * 2, B.h * 2) / tan, MAX_FILLET_TANGENT, tMax);
      if (t < tMin) continue;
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
      // The patch: from the edges' crossing along A's edge, round the arc, back along B's edge
      const patch: Array<[number, number]> = [[px, pz]];
      const steps = Math.max(3, Math.ceil((Math.abs(sweep) * r) / 1.5));
      for (let j = 0; j <= steps; j++) {
        const ang = angA + (sweep * j) / steps;
        patch.push([ccx + Math.cos(ang) * r, ccz + Math.sin(ang) * r]);
      }
      corner.patch = patch;
    }
  }
}

/**
 * Every asphalt polygon of a node the movers' road test must know beyond the carriageways' own
 * widths: a junction's outline and the fillet patches in its corners, a split's taper outlines.
 */
export function junctionPolygons(node: RoadNode): Array<Array<[number, number]>> {
  if (node.kind === 'split') return node.taperPolys ?? [];
  if (node.kind !== 'junction') return [];
  const out: Array<Array<[number, number]>> = [];
  if (node.boundary.length >= 3) out.push(junctionOutline(node));
  for (const c of node.corners) if (c.patch) out.push(c.patch);
  return out;
}

/**
 * Lays out the network: render centrelines (T-junctions snapped, bends smoothed), the nodes
 * where ways meet, how far each way is trimmed back from them and the kerb fillet of each corner.
 */
export interface LayoutOptions {
  /** Detect pairs of one-way carriageways (default true; false = the data as drawn before). */
  laneModel?: boolean;
  /** Taper the carriageways out of the two-way road where a pair splits (default true). */
  tapers?: boolean;
  /** Kerb fillets in the corners the junction polygon could not round (default true). */
  fillets?: boolean;
  /** Kerb-line fixes: unfolded ribbon edges, tapered width changes at junctions, junction
   *  outlines that cross themselves drawn as their fan (default true). */
  kerbFixes?: boolean;
}

export function computeRoadLayout(roads: NetworkRoad[], opts: LayoutOptions = {}): RoadLayout {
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

  const pairs = opts.laneModel !== false ? detectCarriagewayPairs(pts, roads) : [];
  const tapers = opts.tapers !== false && pairs.length > 0;
  const fixes = opts.kerbFixes !== false;
  let { nodes, armByKey } = layoutNodes(pts, roads, tapers, fixes);
  if (straightenApproaches(pts, nodes)) ({ nodes, armByKey } = layoutNodes(pts, roads, tapers, fixes));
  if (!fixes) for (const n of nodes) n.rawOutline = true;
  if (opts.fillets !== false) addCornerFillets(pts, nodes);
  attachLanes(pts, roads, pairs, nodes);

  const layout: RoadLayout = {
    centrelines: pts,
    nodes,
    pairs,
    kerbFixes: fixes,
    arm: (pi, vi, dir) => armByKey.get(armKey(pi, vi, dir)),
  };
  // The flared part of each taper is asphalt beyond the carriageway's own width: the movers'
  // road test (and scenery placement) read it with the junction polygons (junctionPolygons())
  for (const n of nodes) if (n.kind === 'split') n.taperPolys = splitTaperPolygons(layout, roads, n);
  return layout;
}

/** Outlines of the carriageways' pieces within their taper at a split node. */
function splitTaperPolygons(layout: RoadLayout, roads: NetworkRoad[], node: RoadNode): Array<Array<[number, number]>> {
  const pieces = ribbonPieces(layout, roads);
  const out: Array<Array<[number, number]>> = [];
  for (const arm of node.arms) {
    if (arm === node.trunk) continue;
    const road = roads[arm.pi];
    const joints: RibbonJoint[] = [];
    for (const pc of pieces[arm.pi]) {
      for (const j of pc.joints) {
        if (laneSection(road, j.cum, (j.lx + j.rx) / 2, (j.lz + j.rz) / 2).taper) joints.push(j);
      }
    }
    if (joints.length < 2) continue;
    const ring: Array<[number, number]> = joints.map((j) => [j.lx, j.lz]);
    for (let i = joints.length - 1; i >= 0; i--) ring.push([joints[i].rx, joints[i].rz]);
    out.push(ring);
  }
  return out;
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
    } else if (!node.rawOutline && !node.onRing && corner && corner.phi > PHI_OUTER) {
      // The outside of a bend: along A's edge to the node, round it and out along B's edge. A
      // chord from one section to the other would cut the corner off the carriageway.
      const turn = corner.phi - Math.PI;
      const arc = turn * Math.max(A.h, B.h);
      const total = A.setback + arc + B.setback;
      const half = (s: number) => A.h + (B.h - A.h) * (s / total); // widths ease into each other
      const along = (arm: RoadArm, d: number, h: number, side: 1 | -1) =>
        push([node.x + arm.ux * d - arm.uz * h * side, node.z + arm.uz * d + arm.ux * h * side]);
      const aSteps = Math.ceil(A.setback / 4);
      for (let j = 1; j <= aSteps; j++) along(A, A.setback * (1 - j / aSteps), half((A.setback * j) / aSteps), 1);
      const arcSteps = Math.max(1, Math.ceil(arc / 1.2));
      const from = A.angle + Math.PI / 2;
      for (let j = 1; j <= arcSteps; j++) {
        const h = half(A.setback + (arc * j) / arcSteps);
        const ang = from + (turn * j) / arcSteps;
        push([node.x + Math.cos(ang) * h, node.z + Math.sin(ang) * h]);
      }
      const bSteps = Math.ceil(B.setback / 4);
      for (let j = 1; j < bSteps; j++) along(B, (B.setback * j) / bSteps, half(A.setback + arc + (B.setback * j) / bSteps), -1);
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
/** Index entries / seam vertices toGeometrySteps handles between two yields. */
const GEOMETRY_SLICE = 6000;

export class SurfaceAccumulator {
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
    const it = this.toGeometrySteps();
    for (;;) {
      const step = it.next();
      if (step.done) return step.value;
    }
  }

  /** toGeometry in slices: a busy square's surface in one go is a dropped frame on a phone. */
  *toGeometrySteps(): Generator<unknown, THREE.BufferGeometry, unknown> {
    const geo = new THREE.BufferGeometry();
    const p = new Float32Array(this.pos);
    const idx = this.vertexCount > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx);
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    geo.setAttribute('roadMark', new THREE.BufferAttribute(new Float32Array(this.mark), 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    // Area-weighted vertex normals (what computeVertexNormals does, without its per-vertex
    // objects), summed in doubles from the Float32 positions the GPU will draw. tri() turned
    // every triangle up from the double-precision corners; a sliver a fraction of a millimetre
    // wide (a ribbon piece ending a hair short of a junction) can flip over once its corners
    // are rounded to Float32 (~0.25 mm at 2.5 km from the origin), so the winding is checked
    // again here and such a triangle is turned up as well.
    yield;
    const raw = new Float64Array(p.length);
    for (let t = 0; t < idx.length; t += 3) {
      if (t > 0 && t % GEOMETRY_SLICE === 0) yield;
      let b0 = idx[t + 1];
      let c0 = idx[t + 2];
      const a = idx[t] * 3;
      let b = b0 * 3;
      let c = c0 * 3;
      let ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
      if (ny < 0) {
        idx[t + 1] = c0;
        idx[t + 2] = b0;
        [b0, c0] = [c0, b0];
        b = b0 * 3;
        c = c0 * 3;
        ny = -ny;
      }
      const e1x = p[b] - p[a];
      const e1y = p[b + 1] - p[a + 1];
      const e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a];
      const e2y = p[c + 1] - p[a + 1];
      const e2z = p[c + 2] - p[a + 2];
      const nx = e1y * e2z - e1z * e2y;
      const nz = e1x * e2y - e1y * e2x;
      // A triangle standing on edge (corners on one line seen from above, at different
      // heights: the triangulator leaves them on straight outlines) covers no ground; its
      // sideways normal would only tilt the shading of the road round it
      if (ny < 0.5 * Math.hypot(nx, ny, nz)) continue;
      for (const v of [a, b, c]) {
        raw[v] += nx;
        raw[v + 1] += ny;
        raw[v + 2] += nz;
      }
    }
    // Ribbon ends and junction outlines are separate vertices on the same spots (their markings
    // differ). Weld their normals: shading then runs on across every seam as on one mesh. The
    // welded normal sums the area-weighted normals, so a sliver weighs as little as its area.
    const first = new Map<number, number>();
    const seams = this.seams;
    const weld = new Int32Array(seams.length);
    for (let n = 0; n < seams.length; n++) {
      if (n % GEOMETRY_SLICE === 0) yield;
      const i = seams[n] * 3;
      const k = (Math.round(p[i] * 100) + 2e6) * 4e6 + (Math.round(p[i + 2] * 100) + 2e6);
      const f = first.get(k);
      if (f === undefined) {
        first.set(k, i);
        weld[n] = i;
      } else {
        weld[n] = f;
        raw[f] += raw[i];
        raw[f + 1] += raw[i + 1];
        raw[f + 2] += raw[i + 2];
      }
    }
    yield;
    for (let n = 0; n < seams.length; n++) {
      const i = seams[n] * 3;
      const f = weld[n];
      raw[i] = raw[f];
      raw[i + 1] = raw[f + 1];
      raw[i + 2] = raw[f + 2];
    }
    // A road surface faces up. A vertex no triangle with any area reaches gets straight up:
    // a zero normal would turn NaN in the shader's normalize() and blank every triangle on the
    // vertex, and the bloom pass smears a single NaN pixel into a black block over the screen.
    const nrm = new Float32Array(p.length);
    for (let i = 0; i < nrm.length; i += 3) {
      const l = Math.hypot(raw[i], raw[i + 1], raw[i + 2]);
      if (l > 0 && raw[i + 1] > 0) {
        nrm[i] = raw[i] / l;
        nrm[i + 1] = raw[i + 1] / l;
        nrm[i + 2] = raw[i + 2] / l;
      } else nrm[i + 1] = 1;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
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

export interface RibbonJoint {
  lx: number;
  lz: number;
  rx: number;
  rz: number;
  cum: number;
  /** Lane coordinate u at the l and r edge points and the lane's width (default 1, 0, road width):
   *  a tapered one-way carriageway's lane is not its asphalt (roadSurface pieceAttr). */
  ul?: number;
  ur?: number;
  lw?: number;
}

/** A stretch of one way's ribbon between two nodes (or its ends), trimmed to the junctions. */
export interface RibbonPiece {
  pi: number;
  /** Cross-sections along the piece: left / right edge points and metres along the way. */
  joints: RibbonJoint[];
  sStart: number;
  sEnd: number;
  /** ROAD_MARK_* flags of the piece. */
  flags: number;
  /** A hatched approach (ROAD_MARK_HATCH): uv.y counts metres from the split, sigma0 + dir * s. */
  vFrom?: { sigma0: number; dir: 1 | -1 };
}

const piecesCache = new WeakMap<RoadLayout, RibbonPiece[][]>();
const nodeOfCache = new WeakMap<RoadLayout, Map<RoadArm, RoadNode>>();

export function nodeOfArm(layout: RoadLayout): Map<RoadArm, RoadNode> {
  let m = nodeOfCache.get(layout);
  if (!m) {
    m = new Map();
    for (const node of layout.nodes) for (const a of node.arms) m.set(a, node);
    nodeOfCache.set(layout, m);
  }
  return m;
}

/**
 * Direction of segment `i`. Two vertices of one way closer than the node snap (0.5 m) end up on the
 * same spot, and the segment between them has none: it takes its nearest neighbour's. (Left at
 * zero, the cross-section there had no width and the carriageway ran to a point.)
 */
function segmentDirection(line: ReadonlyArray<readonly [number, number]>, cum: readonly number[], i: number): [number, number] {
  for (let d = 0; d < line.length; d++) {
    for (const k of d === 0 ? [i] : [i - d, i + d]) {
      const l = k >= 0 && k < line.length - 1 ? cum[k + 1] - cum[k] : 0;
      if (l > 1e-3) return [(line[k + 1][0] - line[k][0]) / l, (line[k + 1][1] - line[k][1]) / l];
    }
  }
  return [0, 0];
}

/** Every way's ribbon pieces (index = road), computed once per layout. */
export function ribbonPieces(layout: RoadLayout, roads: NetworkRoad[]): RibbonPiece[][] {
  const cached = piecesCache.get(layout);
  if (cached) return cached;
  const { centrelines: pts } = layout;
  const nodeOf = nodeOfArm(layout);

  // Side roads give way where they meet a painted (priority) road at a real junction
  const givesWay = (pi: number, arm: RoadArm | undefined): boolean => {
    if (!arm || roads[pi].ring) return false;
    const node = nodeOf.get(arm)!;
    if (node.kind !== 'junction') return false;
    // Every way entering a roundabout gives way to the ring (P-13 at the entry); on a one-way
    // carriageway only where traffic runs into the node (against the arm's direction)
    if (node.arms.some((a) => roads[a.pi].ring)) return !roads[pi].oneway || roads[pi].flow === -arm.dir;
    if (roads[pi].painted) return false;
    return node.arms.length >= 3 && node.arms.some((a) => a.pi !== pi && roads[a.pi].painted);
  };

  const all: RibbonPiece[][] = [];
  for (let pi = 0; pi < pts.length; pi++) {
    const list: RibbonPiece[] = [];
    all.push(list);
    const line = pts[pi];
    const road = roads[pi];
    if (line.length < 2) continue;
    const h = road.width / 2;

    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const unit = (i: number) => segmentDirection(line, cum, i);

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

      if (road.lane && road.lane.tapers.length > 0) {
        list.push(...lanePieces(road, pi, line, cum, a0, a1, cum[a0] + dS, cum[a1] - dE, nodeS, armS, nodeE, armE, givesWay(pi, armS), givesWay(pi, armE)));
        continue;
      }

      if (layout.kerbFixes) unfoldJoints(joints);
      const sStart = cum[a0] + dS;
      const sEnd = cum[a1] - dE;
      let flags = (road.painted ? ROAD_MARK_PAINTED : 0) | (road.oneway ? ROAD_MARK_ONEWAY : 0);
      if (nodeS?.kind === 'junction') flags |= ROAD_MARK_START_JUNCTION;
      if (nodeE?.kind === 'junction') flags |= ROAD_MARK_END_JUNCTION;
      if (givesWay(pi, armS)) flags |= ROAD_MARK_GIVE_WAY_START;
      if (givesWay(pi, armE)) flags |= ROAD_MARK_GIVE_WAY_END;

      list.push({ pi, joints, sStart, sEnd, flags });
    }
  }
  piecesCache.set(layout, all);
  return all;
}

/**
 * Drops interior cross-sections an edge would run back through: a junction's section set back
 * past the mitred section of a sharp bend just beyond it (the edge then doubles back, and the
 * area's boolean ops turn the fold into a notch in the kerb line).
 */
function unfoldJoints(joints: RibbonJoint[]): void {
  const back = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) =>
    (bx - ax) * (cx - bx) + (bz - az) * (cz - bz) < 0 && Math.hypot(bx - ax, bz - az) > 1e-3;
  // Only the side that folds (the inside of the bend) is drawn together, so the outside keeps
  // its full curve; the end sections stay where the junctions meet them
  for (let pass = 0; pass < 60; pass++) {
    let changed = false;
    for (let j = 1; j < joints.length - 1; j++) {
      const a = joints[j - 1];
      const b = joints[j];
      const c = joints[j + 1];
      const keepA = j === 1;
      const keepC = j === joints.length - 2;
      if (back(a.lx, a.lz, b.lx, b.lz, c.lx, c.lz)) {
        const to = keepC ? c : keepA ? a : null;
        const x = to ? to.lx : (b.lx + c.lx) / 2;
        const z = to ? to.lz : (b.lz + c.lz) / 2;
        b.lx = x;
        b.lz = z;
        if (!to) {
          c.lx = x;
          c.lz = z;
        }
        changed = true;
      }
      if (back(a.rx, a.rz, b.rx, b.rz, c.rx, c.rz)) {
        const to = keepC ? c : keepA ? a : null;
        const x = to ? to.rx : (b.rx + c.rx) / 2;
        const z = to ? to.rz : (b.rz + c.rz) / 2;
        b.rx = x;
        b.rz = z;
        if (!to) {
          c.rx = x;
          c.rz = z;
        }
        changed = true;
      }
    }
    if (!changed) return;
  }
  // Still folded: drop the sections that fold
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let j = 1; j < joints.length - 1; j++) {
      const a = joints[j - 1];
      const b = joints[j];
      const c = joints[j + 1];
      if (back(a.lx, a.lz, b.lx, b.lz, c.lx, c.lz) || back(a.rx, a.rz, b.rx, b.rz, c.rx, c.rz)) {
        joints.splice(j, 1);
        j--;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

/**
 * The drawn outline of a junction polygon. Where the arms' sections lie over each other (a
 * capped node) the boundary crosses itself; the area is then the union of its fan from the node
 * (as the old fan builder drew it), so no fold can cut a notch out of it.
 */
const outlineCache = new WeakMap<RoadNode, Array<[number, number]>>();
export function junctionOutline(node: RoadNode): Array<[number, number]> {
  const hit = outlineCache.get(node);
  if (hit) return hit;
  let out = node.boundary;
  if (!node.rawOutline && ringCrossesItself(out)) {
    const fan: Ring[][] = [];
    for (let j = 0; j < out.length; j++) {
      const a = out[j];
      const b = out[(j + 1) % out.length];
      if ((a[0] - node.x) * (b[1] - node.z) - (a[1] - node.z) * (b[0] - node.x) <= 1e-6) continue;
      fan.push([[[node.x, node.z], [a[0], a[1]], [b[0], b[1]], [node.x, node.z]]]);
    }
    try {
      const u = fan.length ? polygonClipping.union(fan[0], ...fan.slice(1)) : [];
      let best: Ring | null = null;
      let area = 0;
      for (const poly of u) {
        const r = poly[0];
        let s2 = 0;
        for (let i = 0, k = r.length - 1; i < r.length; k = i++) s2 += (r[k][0] + r[i][0]) * (r[k][1] - r[i][1]);
        if (Math.abs(s2) > area) {
          area = Math.abs(s2);
          best = r;
        }
      }
      if (best) out = best.slice(0, -1).map(([x, z]) => [x, z] as [number, number]);
    } catch {
      // keep the boundary
    }
  }
  if (!node.rawOutline && !node.onRing) out = withArmStubs(node, out);
  outlineCache.set(node, out);
  return out;
}

/**
 * Every arm's carriageway from the node to where its ribbon begins is asphalt. Where a corner had
 * no room (a capped node, a fork at a sharp angle) the polygon can miss part of it: added here.
 */
function withArmStubs(node: RoadNode, outline: Array<[number, number]>): Array<[number, number]> {
  const inside = (x: number, z: number): boolean => {
    let c = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [ax, az] = outline[i];
      const [bx, bz] = outline[j];
      if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) c = !c;
    }
    return c;
  };
  const stubs: Ring[][] = [];
  for (const arm of node.arms) {
    if (arm.setback < 1) continue;
    let short = false;
    for (let d = 0.3; d < arm.setback && !short; d += 0.7) {
      for (const f of [-0.9, 0, 0.9]) if (!inside(node.x + arm.ux * d - arm.uz * arm.h * f, node.z + arm.uz * d + arm.ux * arm.h * f)) short = true;
    }
    if (!short) continue;
    const r = armSectionPoint(node, arm, 0);
    const l = armSectionPoint(node, arm, 1);
    const ox = arm.uz * arm.h;
    const oz = -arm.ux * arm.h;
    const ring: Ring = [[node.x + ox, node.z + oz], r, l, [node.x - ox, node.z - oz]];
    ring.push(ring[0]);
    stubs.push([ring.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000] as [number, number])]);
  }
  if (stubs.length === 0 || outline.length < 3) return outline;
  try {
    const u = polygonClipping.union([outline.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000] as [number, number])], ...stubs);
    let best: Ring | null = null;
    let area = 0;
    for (const poly of u) {
      let s2 = 0;
      const r = poly[0];
      for (let i = 0, k = r.length - 1; i < r.length; k = i++) s2 += (r[k][0] + r[i][0]) * (r[k][1] - r[i][1]);
      if (Math.abs(s2) > area) {
        area = Math.abs(s2);
        best = r;
      }
    }
    return best ? best.slice(0, -1).map(([x, z]) => [x, z] as [number, number]) : outline;
  } catch {
    return outline;
  }
}

export function ringCrossesItself(b: ReadonlyArray<readonly [number, number] | readonly number[]>): boolean {
  for (let i = 0; i < b.length; i++) {
    const p1 = b[i];
    const p2 = b[(i + 1) % b.length];
    for (let j = i + 2; j < b.length; j++) {
      if (i === 0 && j === b.length - 1) continue;
      const q1 = b[j];
      const q2 = b[(j + 1) % b.length];
      const d1 = (q2[0] - q1[0]) * (p1[1] - q1[1]) - (q2[1] - q1[1]) * (p1[0] - q1[0]);
      const d2 = (q2[0] - q1[0]) * (p2[1] - q1[1]) - (q2[1] - q1[1]) * (p2[0] - q1[0]);
      const d3 = (p2[0] - p1[0]) * (q1[1] - p1[1]) - (p2[1] - p1[1]) * (q1[0] - p1[0]);
      const d4 = (p2[0] - p1[0]) * (q2[1] - p1[1]) - (p2[1] - p1[1]) * (q2[0] - p1[0]);
      if (d1 * d2 < -1e-9 && d3 * d4 < -1e-9) return true;
    }
  }
  return false;
}

/**
 * The pieces of a one-way carriageway that tapers out of a two-way road: cross-sections from
 * laneSection() (every 2 m within a taper, else at the centreline's vertices), the first one at
 * a split lying exactly on the two-way road's end section; cut where the hatched approach ends.
 */
function lanePieces(
  road: NetworkRoad,
  pi: number,
  line: Array<[number, number]>,
  cum: number[],
  a0: number,
  a1: number,
  sA: number,
  sB: number,
  nodeS: RoadNode | undefined,
  armS: RoadArm | undefined,
  nodeE: RoadNode | undefined,
  armE: RoadArm | undefined,
  gwS: boolean,
  gwE: boolean
): RibbonPiece[] {
  const lane = road.lane!;
  const hw = road.width / 2;
  const unit = (i: number) => segmentDirection(line, cum, i);
  // Sample positions: the ends, the vertices, every 2 m and the nose within a taper
  const ss: number[] = [sA, sB];
  for (let k = a0 + 1; k < a1; k++) ss.push(cum[k]);
  for (const t of lane.tapers) {
    const lo = t.dir > 0 ? -t.sigma0 : t.sigma0 - t.L;
    const hi = t.dir > 0 ? t.L - t.sigma0 : t.sigma0;
    for (let x = Math.max(sA, lo); x < Math.min(sB, hi); x += 2) ss.push(x);
    const nose = t.dir > 0 ? NOSE_AT * t.L - t.sigma0 : t.sigma0 - NOSE_AT * t.L;
    if (nose > sA && nose < sB) ss.push(nose);
  }
  ss.sort((p, q) => p - q);
  // Clear of a split's section: a short last segment there would fold the edge back on itself
  const clearS = nodeS?.kind === 'split' ? 2 : 0.05;
  const clearE = nodeE?.kind === 'split' ? 2 : 0.05;
  const inner = ss.filter((v) => v > sA + clearS && v < sB - clearE);
  const samples = [sA, ...inner.filter((v, i) => i === 0 || v - inner[i - 1] > 0.05), sB];

  const joints: RibbonJoint[] = [];
  const hatchAt: boolean[] = [];
  let seg = a0;
  const put = (c: [number, number], nx: number, nz: number, sec: LaneSection, at: number, outerIsL: boolean) => {
    const o: [number, number] = [c[0] + (outerIsL ? nx : -nx) * sec.ho, c[1] + (outerIsL ? nz : -nz) * sec.ho];
    const n: [number, number] = [c[0] - (outerIsL ? nx : -nx) * sec.ai, c[1] - (outerIsL ? nz : -nz) * sec.ai];
    const lw = Math.max(0.5, sec.ho + sec.li);
    const ui = (sec.ho + sec.ai) / lw;
    const [l, r] = outerIsL ? [o, n] : [n, o];
    joints.push({ lx: l[0], lz: l[1], rx: r[0], rz: r[1], cum: at, ul: outerIsL ? 0 : ui, ur: outerIsL ? ui : 0, lw });
  };
  samples.forEach((sv, idx) => {
    const first = idx === 0;
    const last = idx === samples.length - 1;
    const node = first ? nodeS : last ? nodeE : undefined;
    const arm = first ? armS : last ? armE : undefined;
    while (seg < a1 - 1 && cum[seg + 1] < sv - 1e-6) seg++;
    const segLen = cum[seg + 1] - cum[seg] || 1;
    const t = Math.max(0, Math.min(1, (sv - cum[seg]) / segLen));
    const c: [number, number] = [line[seg][0] + (line[seg + 1][0] - line[seg][0]) * t, line[seg][1] + (line[seg + 1][1] - line[seg][1]) * t];
    const [ux, uz] = unit(seg);
    const sec = laneSection(road, sv, c[0], c[1]);
    hatchAt.push(sec.hatch);
    if (node && arm && node.kind === 'split') {
      // On the two-way road's end section: its edge on the outer side, the middle on the inner
      const trunk = node.trunk!;
      const nCx = trunk.uz; // left normal of the continuation (-trunk.u)
      const nCz = -trunk.ux;
      const sg = arm.ux * nCx + arm.uz * nCz >= 0 ? 1 : -1;
      const W2 = trunk.h;
      const o: [number, number] = [node.x + nCx * sg * W2, node.z + nCz * sg * W2];
      const n: [number, number] = [node.x - nCx * sg * 0.15, node.z - nCz * sg * 0.15];
      const dx = first ? arm.ux : -arm.ux;
      const dz = first ? arm.uz : -arm.uz;
      const outerIsL = (o[0] - node.x) * -dz + (o[1] - node.z) * dx > 0;
      const lw = Math.max(0.5, W2);
      const ui = (W2 + 0.15) / lw;
      const [l, r] = outerIsL ? [o, n] : [n, o];
      joints.push({ lx: l[0], lz: l[1], rx: r[0], rz: r[1], cum: sv, ul: outerIsL ? 0 : ui, ur: outerIsL ? ui : 0, lw });
      return;
    }
    if (node && arm && node.kind === 'junction') {
      // Exactly the junction polygon's section points (outside any taper: symmetric)
      const pr = armSectionPoint(node, arm, 0);
      const pl = armSectionPoint(node, arm, 1);
      const [l, r] = first ? [pl, pr] : [pr, pl];
      const outerIsL = lane.outer === 1;
      joints.push({ lx: l[0], lz: l[1], rx: r[0], rz: r[1], cum: sv, ul: outerIsL ? 0 : 1, ur: outerIsL ? 1 : 0, lw: road.width });
      return;
    }
    let nx = -uz;
    let nz = ux;
    let scale = 1;
    if (node && arm && node.kind === 'mitre') {
      const sgn = node.cutX * -uz + node.cutZ * ux >= 0 ? 1 : -1;
      nx = node.cutX * sgn;
      nz = node.cutZ * sgn;
      scale = node.cutScale;
    } else if (!first && !last && Math.abs(sv - cum[seg]) < 1e-6 && seg > a0) {
      // At an interior vertex: mitred like every other ribbon
      const [u1x, u1z] = unit(seg - 1);
      const mx = -u1z - uz;
      const mz = u1x + ux;
      const ml = Math.hypot(mx, mz);
      if (ml > 1e-3) {
        nx = mx / ml;
        nz = mz / ml;
        scale = Math.min(2, 1 / Math.max(1e-3, nx * -u1z + nz * u1x));
      }
    } else if (!first && !last && Math.abs(sv - cum[seg + 1]) < 1e-6 && seg + 1 < a1) {
      const [u2x, u2z] = unit(seg + 1);
      const mx = -uz - u2z;
      const mz = ux + u2x;
      const ml = Math.hypot(mx, mz);
      if (ml > 1e-3) {
        nx = mx / ml;
        nz = mz / ml;
        scale = Math.min(2, 1 / Math.max(1e-3, nx * -uz + nz * ux));
      }
    }
    put(c, nx * scale, nz * scale, sec, sv, lane.outer === 1);
  });
  void hw;

  // Pieces: runs of segments that are (not) hatched, sharing their boundary cross-section
  const base = (road.painted ? ROAD_MARK_PAINTED : 0) | ROAD_MARK_ONEWAY;
  const out: RibbonPiece[] = [];
  let start = 0;
  const segHatch = (j: number) => hatchAt[j] && hatchAt[j + 1];
  for (let j = 1; j <= joints.length - 1; j++) {
    if (j < joints.length - 1 && segHatch(j) === segHatch(j - 1)) continue;
    const js = joints.slice(start, j + 1);
    const hatched = segHatch(start);
    let flags = base | (hatched ? ROAD_MARK_HATCH : 0);
    if (start === 0 && nodeS?.kind === 'junction') flags |= ROAD_MARK_START_JUNCTION | (gwS ? ROAD_MARK_GIVE_WAY_START : 0);
    if (j === joints.length - 1 && nodeE?.kind === 'junction') flags |= ROAD_MARK_END_JUNCTION | (gwE ? ROAD_MARK_GIVE_WAY_END : 0);
    const piece: RibbonPiece = { pi, joints: js, sStart: js[0].cum, sEnd: js[js.length - 1].cum, flags };
    if (hatched) {
      const mid = (js[0].cum + js[js.length - 1].cum) / 2;
      const c = laneSection(road, mid, (js[0].lx + js[0].rx) / 2, (js[0].lz + js[0].rz) / 2).taper;
      if (c) piece.vFrom = { sigma0: c.sigma0, dir: c.dir };
    }
    out.push(piece);
    start = j;
  }
  return out;
}

type VertexAttr = (x: number, z: number) => { u: number; v: number; mark: [number, number, number, number] };
const NONE_MARK: [number, number, number, number] = [0, 0, 0, 0];

/** uv and roadMark of a point on a junction polygon (the through road's lines on a T-junction). */
export function junctionAttr(layout: RoadLayout, roads: NetworkRoad[], node: RoadNode): VertexAttr {
  const pts = layout.centrelines;
  let attr: VertexAttr = () => ({ u: 0.5, v: 0, mark: NONE_MARK });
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
    attr = (x: number, z: number) => ({
      u: (x - p0x) * nx + (z - p0z) * nz,
      v: (sNode + (x - node.x) * fx + (z - node.z) * fz) / DASH_PERIOD,
      mark,
    });
  }
  return attr;
}

/**
 * buildRoadSurfaceGeometry() in slices for the streaming scheduler: a step per road and per
 * junction, the same vertices in the same order; the geometry is left in `out.geo`.
 */
export function* buildRoadSurfaceSteps(
  layout: RoadLayout,
  roads: NetworkRoad[],
  opts: SurfaceOptions,
  out: { geo: THREE.BufferGeometry | null },
  /** Add to this accumulator and leave it open (roadSurface.ts adds its areas to it). */
  into?: SurfaceAccumulator
): Generator<unknown, void, unknown> {
  const acc = into ?? new SurfaceAccumulator();
  const pieces = ribbonPieces(layout, roads);
  for (let pi = 0; pi < pieces.length; pi++) {
    const road = roads[pi];
    if (pieces[pi].length === 0 || road.render === false || (opts.includeRoad && !opts.includeRoad(pi))) continue;
    yield;
    const ground = opts.groundForRoad(pi);
    for (const { joints, sStart, sEnd, flags } of pieces[pi]) {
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
  for (const node of layout.nodes) {
    const boundary = node.boundary;
    if (node.kind !== 'junction' || boundary.length < 3 || (opts.includeNode && !opts.includeNode(node))) continue;
    yield;
    const ground = opts.groundForNode(node);
    const attr = junctionAttr(layout, roads, node);
    const vert = (x: number, z: number, seam = false) => {
      const a = attr(x, z);
      return acc.vertex(x, z, ground, a.u, a.v, a.mark, seam);
    };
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

  if (into) return;
  yield;
  out.geo = acc.vertexCount > 0 ? yield* acc.toGeometrySteps() : null;
}

/** Core road layout, computed once: RoadBuilder draws it, Vegetation keeps grass off it. */
let coreNet: { layout: RoadLayout; roads: NetworkRoad[] } | null = null;
export function coreRoadNetwork(): { layout: RoadLayout; roads: NetworkRoad[] } {
  if (coreNet) return coreNet;
  const roads = coreRoads();
  // The lane model may narrow one-way carriageways: the roads are kept with the layout
  coreNet = { layout: computeRoadLayout(roads), roads };
  return coreNet;
}

/** Fresh NetworkRoads of the core (roadCheck's legacy mode lays them out without the lane model). */
export function coreRoads(): NetworkRoad[] {
  return OSM_POLYLINES.map((p) => ({
    points: p.points,
    width: p.width,
    name: p.name,
    ring: isRingName(p.name),
    // Only ul. Beskidzka and ul. Piastowska are marked two-lane roads; every other street is
    // plain unpainted asphalt
    painted: /Beskidzka|Piastowska/.test(p.name),
  }));
}

/** A roundabout's ring way (RoundaboutBuilder draws it). */
export function isRingName(name: string): boolean {
  return /^(ul\.\s*)?rondo\b/i.test(name.trim());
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
 * markings). The surface is one area carved into disjoint regions (roadSurface.ts); each chunk
 * draws the part inside its square, so nothing is drawn twice.
 */
let basinNetwork: BasinRoadNetwork | null = null;
export function basinRoadNetwork(): BasinRoadNetwork {
  if (basinNetwork) return basinNetwork;
  const { roads, bridge, byKey } = basinRoads();
  basinNetwork = { layout: computeRoadLayout(roads), roads, bridge, byKey };
  // Every junction of the basin keeps trees and sign posts off it, whichever chunk draws it;
  // for the movers it becomes asphalt when the chunk that draws it goes live (WorldStreamer)
  for (const node of basinNetwork.layout.nodes) {
    for (const poly of junctionPolygons(node)) registerJunctionLayout(poly);
  }
  return basinNetwork;
}

/** Fresh NetworkRoads of the streamed basin (basinRoadIndex.json). */
export function basinRoads(): Omit<BasinRoadNetwork, 'layout'> {
  const index = basinRoadIndex as unknown as Array<[string, number, number[][], number?]>;
  const roads: NetworkRoad[] = [];
  const bridge: boolean[] = [];
  const byKey = new Map<string, number>();
  for (const [name, w, pts, flags = 0] of index) {
    byKey.set(roadShapeKey(pts), roads.length);
    const isBridge = (flags & 2) !== 0;
    roads.push({
      points: pts.map((p) => [p[0], p[1]] as [number, number]),
      width: widenForDrift(w),
      painted: (flags & 1) !== 0,
      name,
      ring: isRingName(name),
      ...(isBridge ? { bridge: true } : {}),
      ...((flags & 4) !== 0 ? { oneway: true, flow: 1 as const } : {}),
    });
    bridge.push(isBridge);
  }
  return { roads, bridge, byKey };
}
