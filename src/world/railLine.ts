import type * as THREE from 'three';
import {
  ColliderBox,
  LEVEL_CROSSINGS,
  OSM_RAILWAYS,
  RAIL_STATIONS,
  ROADS,
  getRailBedHeight,
  getTerrainHeight,
  pointToSegmentDistance,
} from './mapData';
import { BASIN_ROADS } from './roadClearance';

/**
 * Railway line 139 as one piece across the whole map (basinRailways.json, chained by
 * fetch-basin-rail.mjs; the core extract only when that file is missing): the track's centre
 * line with arc lengths, its level crossings with the road each one carries, and its stops.
 *
 * Shared by the track builder (RailroadBuilder.ts, streamed per 800 m cell), the train and the
 * crossings' controller (LevelCrossingTrain.ts), the chunk trees' clearance (WorldStreamer.ts)
 * and the minimap (OSM_RAILWAYS directly).
 */

/** Track profile (m): standard 1435 mm gauge, ballast shoulder and toe. */
export const RAIL_HALF_GAUGE = 0.72;
export const BALLAST_TOP_W = 1.65;
export const BALLAST_HALF_W = 2.35;
export const BALLAST_H = 0.16;
/** Rail top above the track bed (getRailBedHeight): ballast, sleeper, rail. */
export const RAIL_TOP = BALLAST_H + 0.145;
/** Contact wire height above the rail top (PKP 3 kV DC: 5.2-5.6 m). */
export const CONTACT_WIRE_H = 5.5;
/** Road surface lift at a crossing: the core's (0.10) and the streamed roads' (0.14) both stay under the panel. */
export const CROSSING_PANEL_TOP = 0.17;

export interface RailPath {
  pts: Array<[number, number]>;
  cum: number[];
  length: number;
}

function chainPolylines(lines: Array<Array<[number, number]>>): Array<[number, number]> {
  const parts = lines.map((p) => p.map((q): [number, number] => [q[0], q[1]]));
  if (parts.length === 0) return [];
  // The longest piece first, then whatever meets either end of the chain
  parts.sort((a, b) => b.length - a.length);
  const chain = parts.shift()!;
  const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2;
  let grew = true;
  while (grew && parts.length > 0) {
    grew = false;
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k];
      const head = chain[0];
      const tail = chain[chain.length - 1];
      if (near(p[0], tail)) chain.push(...p.slice(1));
      else if (near(p[p.length - 1], tail)) chain.push(...p.slice(0, -1).reverse());
      else if (near(p[p.length - 1], head)) chain.unshift(...p.slice(0, -1));
      else if (near(p[0], head)) chain.unshift(...p.slice(1).reverse());
      else continue;
      parts.splice(k, 1);
      grew = true;
      break;
    }
  }
  return chain;
}

function buildPath(): RailPath {
  const pts = chainPolylines(OSM_RAILWAYS.map((r) => r.points));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, length: cum[cum.length - 1] ?? 0 };
}

/** The line's centre, start to end (north-west → Żywiec in the shipped data). */
export const RAIL_PATH: RailPath = buildPath();

/** Point at arc length s; beyond either end the line carries straight on. */
export function railPointAt(s: number, out: [number, number] = [0, 0]): [number, number] {
  const { pts, cum, length } = RAIL_PATH;
  if (pts.length < 2) {
    out[0] = pts[0]?.[0] ?? 0;
    out[1] = pts[0]?.[1] ?? 0;
    return out;
  }
  let i: number;
  if (s >= length) i = pts.length - 2;
  else if (s <= 0) i = 0;
  else {
    // Binary search: the train asks this several times a frame
    let lo = 0;
    let hi = pts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    i = lo;
  }
  const seg = cum[i + 1] - cum[i] || 1;
  const t = (s - cum[i]) / seg;
  out[0] = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t;
  out[1] = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t;
  return out;
}

const tA: [number, number] = [0, 0];
const tB: [number, number] = [0, 0];
/** Unit direction of increasing s at arc length s. */
export function railTangentAt(s: number): [number, number] {
  railPointAt(s - 1, tA);
  railPointAt(s + 1, tB);
  const len = Math.hypot(tB[0] - tA[0], tB[1] - tA[1]) || 1;
  return [(tB[0] - tA[0]) / len, (tB[1] - tA[1]) / len];
}

/** Arc length of the point on the line nearest (x, z), and how far (x, z) lies from it. */
export function railProject(x: number, z: number): { s: number; d: number; side: number } {
  const { pts, cum } = RAIL_PATH;
  let best = { s: 0, d: Infinity, side: 1 };
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
    const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best.d) {
      // side: +1 left of travel with increasing s ((-dz, dx) in x, z), -1 right
      const cross = dx * (z - az) - dz * (x - ax);
      best = { s: cum[i] + Math.sqrt(len2) * t, d, side: cross >= 0 ? 1 : -1 };
    }
  }
  return best;
}

/** Calls fn for every segment of the line (tree and post clearance, like forEachTrailSegment). */
export function forEachRailSegment(fn: (ax: number, az: number, bx: number, bz: number) => void): void {
  const { pts } = RAIL_PATH;
  for (let i = 0; i < pts.length - 1; i++) fn(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
}

// ---------------------------------------------------------------------------------------------
// Level crossings
// ---------------------------------------------------------------------------------------------

/**
 * Polish crossing categories, chosen from the OSM tags: 'full' (A/B with full barriers), 'half'
 * (B: half barriers on each entry lane, the line 139 standard on ul. Beskidzka), 'lights' (C:
 * flashing lights and bell, no barriers), 'signs' (D: St Andrew's crosses and a STOP sign).
 */
export type CrossingKind = 'full' | 'half' | 'lights' | 'signs';

export interface RailCrossing {
  id: string;
  x: number;
  z: number;
  /** Arc length along RAIL_PATH. */
  s: number;
  kind: CrossingKind;
  /** Unit direction of the road through the crossing, and the road's (drift-widened) width. */
  roadDirX: number;
  roadDirZ: number;
  roadWidth: number;
  roadName: string;
  /** Unit direction of the track there. */
  railDirX: number;
  railDirZ: number;
  /** Half length (m) along the track that the road panel covers. */
  panelHalf: number;
  /** Distance from the track centre to each barrier along the road (the traffic gate). */
  gateHalf: number;
  /** Solid while the booms are down: boxes along each boom. */
  barrierBoxes: ColliderBox[];
}

export const BARRIER_OFFSET = 4.8;

function crossingKind(barrier: string | undefined, lights: string | null | undefined, highway: string | undefined): CrossingKind {
  if (barrier === 'full' || barrier === 'yes' || barrier === 'double_half') return 'full';
  if (barrier === 'half') return 'half';
  if (barrier === 'no') return lights === 'yes' ? 'lights' : 'signs';
  // Not tagged: what PKP builds by road class (arterials guarded, field and access roads not)
  if (lights === 'yes') return 'lights';
  return /^(trunk|primary|secondary|tertiary)/.test(highway ?? '') ? 'half' : 'signs';
}

/** The game road nearest (x, z) within `maxD`: its direction, width and name. */
function roadAt(x: number, z: number, maxD: number): { dx: number; dz: number; width: number; name: string } | null {
  let best: { dx: number; dz: number; width: number; name: string } | null = null;
  let bestD = maxD;
  const consider = (x1: number, z1: number, x2: number, z2: number, width: number, name: string) => {
    const d = pointToSegmentDistance(x, z, x1, z1, x2, z2);
    if (d >= bestD) return;
    const len = Math.hypot(x2 - x1, z2 - z1) || 1;
    bestD = d;
    best = { dx: (x2 - x1) / len, dz: (z2 - z1) / len, width, name };
  };
  for (const r of ROADS) consider(r.x1, r.z1, r.x2, r.z2, r.width, r.name);
  for (const r of BASIN_ROADS) {
    if (x < r.minX - maxD || x > r.maxX + maxD || z < r.minZ - maxD || z > r.maxZ + maxD) continue;
    for (let i = 0; i < r.points.length - 1; i++) consider(r.points[i][0], r.points[i][1], r.points[i + 1][0], r.points[i + 1][1], r.width, r.name);
  }
  return best;
}

function buildCrossings(): RailCrossing[] {
  const out: RailCrossing[] = [];
  for (const lc of LEVEL_CROSSINGS) {
    const p = railProject(lc.x, lc.z);
    if (p.d > 4) continue;
    // A crossing only where the game has the road (one past the map's edge has none)
    const road = roadAt(lc.x, lc.z, 12);
    if (!road) continue;
    const r = road as { dx: number; dz: number; width: number; name: string };
    const [tx, tz] = railTangentAt(p.s);
    const kind = crossingKind(lc.barrier, lc.lights, lc.highway);
    // The panel spans the road where it crosses the track (a skewed road spans more track)
    const sin = Math.max(0.35, Math.abs(r.dx * tz - r.dz * tx));
    const c: RailCrossing = {
      id: lc.id,
      x: lc.x,
      z: lc.z,
      s: p.s,
      kind,
      roadDirX: r.dx,
      roadDirZ: r.dz,
      roadWidth: r.width,
      roadName: r.name,
      railDirX: tx,
      railDirZ: tz,
      panelHalf: r.width / 2 / sin + 0.6,
      gateHalf: BARRIER_OFFSET,
      barrierBoxes: [],
    };
    if (kind === 'full' || kind === 'half') {
      for (const side of [-1, 1]) {
        const b = barrierLayout(c, side);
        const count = Math.ceil(b.len / 1.0);
        for (let i = 0; i < count; i++) {
          const along = ((i + 0.5) * b.len) / count;
          const bx = b.px + b.bx * along;
          const bz = b.pz + b.bz * along;
          c.barrierBoxes.push({ minX: bx - 0.55, maxX: bx + 0.55, minZ: bz - 0.55, maxZ: bz + 0.55, label: 'barrier' });
        }
      }
    }
    out.push(c);
  }
  return out;
}

/**
 * Where the barrier for traffic approaching from `side` (−1 / +1 along the road direction)
 * stands: post on the driver's right, boom reaching across the entry lane ('half') or the whole
 * road ('full'). (bx, bz) is the boom's direction from the post.
 */
export function barrierLayout(c: RailCrossing, side: number): { px: number; pz: number; bx: number; bz: number; len: number } {
  const dx = c.roadDirX;
  const dz = c.roadDirZ;
  // Right-hand side of someone travelling along +dir
  const rx = -dz;
  const rz = dx;
  const postOut = c.roadWidth / 2 + 1.1;
  const px = c.x + dx * BARRIER_OFFSET * side - rx * side * postOut;
  const pz = c.z + dz * BARRIER_OFFSET * side - rz * side * postOut;
  const len = c.kind === 'half' ? postOut + 0.15 : c.roadWidth + 1.6;
  return { px, pz, bx: rx * side, bz: rz * side, len };
}

export const RAIL_CROSSINGS: RailCrossing[] = buildCrossings();

/** How far the track sinks (m) at arc length s so its rails are flush with a crossing's road panel. */
export function crossingDropAt(s: number, bed: number, terrain: number): number {
  for (const c of RAIL_CROSSINGS) {
    const d = Math.abs(s - c.s);
    if (d > c.panelHalf + 4) continue;
    const k = d <= c.panelHalf ? 1 : 1 - (d - c.panelHalf) / 4;
    const want = terrain + CROSSING_PANEL_TOP + 0.005; // rail top flush with the panel
    return Math.max(0, bed + RAIL_TOP - want) * k * k * (3 - 2 * k);
  }
  return 0;
}

/** True within a crossing's road panel (no sleepers, no catenary mast there). */
export function inCrossingPanel(s: number, pad = 0): boolean {
  return RAIL_CROSSINGS.some((c) => Math.abs(s - c.s) <= c.panelHalf + pad);
}

// ---------------------------------------------------------------------------------------------
// Stations and halts
// ---------------------------------------------------------------------------------------------

export interface RailStop {
  id: string;
  name: string;
  kind: 'station' | 'halt';
  s: number;
  /** Which side of the track the platform is on (+1 left of increasing s). */
  side: number;
  /** Platform length (m). */
  length: number;
}

export const RAIL_STOPS: RailStop[] = RAIL_STATIONS.map((st) => {
  const p = railProject(st.x, st.z);
  return { id: st.id, name: st.name, kind: st.kind, s: p.s, side: p.d > 1 ? p.side : 1, length: 72, d: p.d };
})
  .filter((st) => st.d < 60 && st.s > 50 && st.s < RAIL_PATH.length - 50)
  .map(({ d: _d, ...st }) => st);

// ---------------------------------------------------------------------------------------------
// Crossing visuals, mounted and dropped with the track's streamed cells (RailroadBuilder.ts);
// the controller (LevelCrossingTrain.ts) owns the state and applies it to whichever are mounted.
// ---------------------------------------------------------------------------------------------

export interface CrossingVisual {
  /** Boom pivots: rotation.z = angle (0 down, BOOM_UP up). */
  booms: THREE.Object3D[];
  /** Pairs of red lamps that flash alternately. */
  lampPairs: Array<[THREE.MeshStandardMaterial, THREE.MeshStandardMaterial]>;
}

export const crossingVisuals = new Map<string, CrossingVisual>();
/** Boom angle of each crossing now (written by the controller), so a cell built mid-cycle starts right. */
export const crossingBoomAngles = new Map<string, number>();
/** Booms up (rad). */
export const BOOM_UP = 1.42;
