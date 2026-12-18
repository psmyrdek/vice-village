import { OSM_POLYLINES, getStreamedRoadSegments, getStreamedRoadsRevision, pointToSegmentDistance } from './mapData';
import { closedToCars, trafficBoostCorridors } from './corridors';
import { basinRoadNetwork, coreRoadNetwork } from './roadNetwork';
import basinRoadIndex from './basinRoadIndex.json';

/**
 * The drivable road network NPC traffic routes over: the Zarzecze core (`coreRoadNetwork()`),
 * the streamed basin and the Przegibek corridor (`basinRoadNetwork()`, one layout for every
 * chunk) as ONE graph. Built once from the same smoothed centrelines the asphalt is drawn from,
 * so a lane follows the drawn road.
 *
 * - Nodes: every centreline vertex two or more ways share (junctions, plain way splits) and every
 *   way end. Edges: the centreline pieces between them.
 * - The core and the basin come from two datasets that share no vertex: a way of one that ends
 *   within a few metres of a way of the other is stitched to it (a T-junction).
 * - A closed ring (a roundabout) is one-way, counter-clockwise as on every Polish rondo.
 * - Each edge knows whether its asphalt is live (the core always; a basin way once the chunk that
 *   draws it has gone live, see `refreshLive()`), its road class and how busy it is in reality
 *   (cars per km, from the class and how built-up the area is).
 */

export interface TrafficNode {
  id: number;
  x: number;
  z: number;
  /** Edge ends meeting here. */
  ends: TrafficEdgeEnd[];
  /** Highest road class meeting here (give-way: a lower class yields). */
  rank: number;
  /** A real junction (three or more arms): cars take turns through it. */
  junction: boolean;
}

export interface TrafficEdgeEnd {
  edge: TrafficEdge;
  /** true: this node is the edge's `a` end (leaving it means driving a → b). */
  atA: boolean;
}

export interface TrafficLane {
  xs: number[];
  zs: number[];
  len: number;
  /** Centreline metres cut off at the start (where the lane begins along its edge). */
  trim0: number;
  /** Unit travel direction at the start / end. */
  sx: number;
  sz: number;
  ex: number;
  ez: number;
}

export interface TrafficEdge {
  id: number;
  a: TrafficNode;
  b: TrafficNode;
  /** Centreline a → b. */
  pts: Array<[number, number]>;
  len: number;
  /** Carriageway width (m, as drawn). */
  width: number;
  /** 0 service / living street, 1 residential, 2 unclassified, 3 tertiary, 4 secondary, 5 primary. */
  rank: number;
  /** Cars per km (both directions together) at a busy hour. */
  density: number;
  name: string;
  /** 0 two-way, 1 only a → b. */
  oneWay: 0 | 1;
  /** Closed to cars in reality (corridors.ts), or reached only over such a road: cyclists only. */
  noCars: boolean;
  /** Expressway carriageway or ramp (S1): higher speed & density, no cyclists. */
  expressway: boolean;
  /** Index into the basin's live table, or -1 for a core road (always live). */
  basinRoad: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Lane a → b and b → a, built on first use. */
  lanes: [TrafficLane | null, TrafficLane | null];
}

export interface TrafficGraph {
  nodes: TrafficNode[];
  edges: TrafficEdge[];
  /** Edges by 100 m cell. */
  grid: Map<number, TrafficEdge[]>;
}

export const EDGE_CELL = 100;
export const cellKey = (cx: number, cz: number): number => (cx + 4096) * 8192 + (cz + 4096);

/** Cars per km by road class at a busy hour (both directions). */
const CLASS_DENSITY = [0.6, 2.1, 2.9, 6.1, 8, 10];
const RANK_BY_HIGHWAY: Record<string, number> = {
  motorway: 5,
  motorway_link: 5,
  trunk: 5,
  trunk_link: 5,
  primary: 5,
  primary_link: 5,
  secondary: 4,
  secondary_link: 4,
  tertiary: 3,
  tertiary_link: 3,
  unclassified: 2,
  residential: 1,
  living_street: 0,
  service: 0,
};

/** Decodes the OSM road rank from basinRoadIndex flags (bits 4..6 when bit 7 is set). */
function rankFromIndex(flags: number, rawW: number): number {
  if ((flags & 128) !== 0) return (flags >> 4) & 7;
  if (rawW >= 9.5) return 5;
  if (rawW >= 9) return 4;
  if (rawW >= 8.5) return 3;
  if (rawW >= 6.5) return 2;
  if (rawW >= 6) return 1;
  return 0;
}

interface SourceRoad {
  pts: Array<[number, number]>;
  width: number;
  rank: number;
  name: string;
  basinRoad: number;
  net: 0 | 1;
  /** One carriageway of a pair round a splitter island (roadNetwork.ts lane model): +1 traffic flows along the points, -1 against them, 0 two-way. */
  flow: 0 | 1 | -1;
  expressway?: boolean;
}

let graph: TrafficGraph | null = null;

/** Raw first-segment key of each basin road (what the chunk registers): its asphalt is live when present. */
const basinFirstSegKey: string[] = [];
const basinLive: boolean[] = [];
let liveRevision = -1;
const segKey = (x1: number, z1: number, x2: number, z2: number): string => `${x1.toFixed(1)},${z1.toFixed(1)},${x2.toFixed(1)},${z2.toFixed(1)}`;

/** Re-reads which basin ways are live (their chunk's roads registered). Cheap when nothing changed. */
export function refreshLive(): boolean {
  const rev = getStreamedRoadsRevision();
  if (rev === liveRevision) return false;
  liveRevision = rev;
  const live = new Set<string>();
  for (const list of getStreamedRoadSegments()) for (const s of list) live.add(segKey(s.x1, s.z1, s.x2, s.z2));
  for (let i = 0; i < basinFirstSegKey.length; i++) basinLive[i] = live.has(basinFirstSegKey[i]);
  return true;
}

export function isEdgeLive(e: TrafficEdge): boolean {
  return e.basinRoad < 0 || basinLive[e.basinRoad] === true;
}

export function trafficGraph(): TrafficGraph {
  if (graph) return graph;

  // ---- source roads: the smoothed centrelines the asphalt is drawn from
  const sources: SourceRoad[] = [];
  const core = coreRoadNetwork();
  core.layout.centrelines.forEach((pts, i) => {
    const poly = OSM_POLYLINES[i];
    if (pts.length < 2) return;
    const r = core.roads[i];
    sources.push({ pts, width: r.width, rank: RANK_BY_HIGHWAY[poly.highway] ?? 1, name: poly.name, basinRoad: -1, net: 0, flow: r.oneway ? (r.flow ?? 1) : 0 });
  });
  const basin = basinRoadNetwork();
  const index = basinRoadIndex as unknown as Array<[string, number, number[][], number?]>;
  basin.layout.centrelines.forEach((pts, i) => {
    const [name, rawW, raw, flags = 0] = index[i];
    basinFirstSegKey[i] = segKey(raw[0][0], raw[0][1], raw[1][0], raw[1][1]);
    basinLive[i] = false;
    if (pts.length < 2) return;
    const r = basin.roads[i];
    const expressway = (flags & 8) !== 0;
    const flow: 0 | 1 | -1 = (flags & 4) !== 0 ? 1 : r.oneway ? (r.flow ?? 1) : 0;
    // The expressway's ramps one rank under its carriageways: a slip road gives way where it joins
    sources.push({ pts, width: r.width, rank: expressway ? (rawW >= 8 ? 5 : 4) : rankFromIndex(flags, rawW), name, basinRoad: i, net: 1, flow, expressway });
  });

  // ---- nodes: shared vertices and way ends
  const vkey = (x: number, z: number): string => `${Math.round(x * 10)},${Math.round(z * 10)}`;
  const shared = new Map<string, number>();
  // A vertex met twice (two ways, or one way crossing itself) is a node; way ends always are
  for (const s of sources) for (const [x, z] of s.pts) shared.set(vkey(x, z), (shared.get(vkey(x, z)) ?? 0) + 1);
  const nodes: TrafficNode[] = [];
  const nodeGrid = new Map<number, TrafficNode[]>();
  const nodeAt = (x: number, z: number): TrafficNode => {
    const cx = Math.floor(x / 4);
    const cz = Math.floor(z / 4);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const n of nodeGrid.get(cellKey(cx + dx, cz + dz)) ?? []) {
          if (Math.abs(n.x - x) < 0.6 && Math.abs(n.z - z) < 0.6) return n;
        }
      }
    }
    const n: TrafficNode = { id: nodes.length, x, z, ends: [], rank: 0, junction: false };
    nodes.push(n);
    const k = cellKey(cx, cz);
    const list = nodeGrid.get(k);
    if (list) list.push(n);
    else nodeGrid.set(k, [n]);
    return n;
  };

  const edges: TrafficEdge[] = [];
  const makeEdge = (s: SourceRoad, pts: Array<[number, number]>, a: TrafficNode, b: TrafficNode, oneWay: 0 | 1): TrafficEdge => {
    let len = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      minX = Math.min(minX, pts[i][0]);
      maxX = Math.max(maxX, pts[i][0]);
      minZ = Math.min(minZ, pts[i][1]);
      maxZ = Math.max(maxZ, pts[i][1]);
    }
    return {
      id: edges.length, a, b, pts, len, width: s.width, rank: s.rank, density: CLASS_DENSITY[s.rank], name: s.name,
      oneWay, noCars: false, expressway: Boolean(s.expressway), basinRoad: s.basinRoad, minX, maxX, minZ, maxZ, lanes: [null, null],
    };
  };
  const netOf: number[] = [];
  // A rondo's ring may come in pieces (named "Rondo ..."): their common centre gives the turning sense
  const ringName = (name: string): boolean => /^(ul\.\s*)?rondo\b/i.test(name.trim());
  const ringCentre = new Map<string, [number, number, number]>();
  for (const s of sources) {
    if (!ringName(s.name)) continue;
    const c = ringCentre.get(s.name) ?? [0, 0, 0];
    for (const [x, z] of s.pts) {
      c[0] += x;
      c[1] += z;
      c[2]++;
    }
    ringCentre.set(s.name, c);
  }
  for (const s of sources) {
    const first = s.pts[0];
    const last = s.pts[s.pts.length - 1];
    const ring = Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.6 && s.pts.length > 3;
    const named = ringName(s.name);
    // One-way: a roundabout, or one carriageway of a pair round a splitter island (its own lane,
    // driven in its flow direction only; the lane runs along its centreline, never over the island)
    const closed = ring || named || s.flow !== 0;
    // Rondo: one-way counter-clockwise on the map (north up: x east, -z north)
    let ccwReversed = false;
    if (s.flow !== 0) {
      ccwReversed = s.flow === -1;
    } else if (ring) {
      let area = 0;
      for (let i = 0; i < s.pts.length - 1; i++) area += s.pts[i][0] * -s.pts[i + 1][1] - s.pts[i + 1][0] * -s.pts[i][1];
      ccwReversed = area < 0;
    } else if (named) {
      const c = ringCentre.get(s.name)!;
      const cx = c[0] / c[2];
      const cz = c[1] / c[2];
      let turn = 0;
      for (let i = 0; i < s.pts.length - 1; i++) {
        const dx = s.pts[i + 1][0] - s.pts[i][0];
        const dz = s.pts[i + 1][1] - s.pts[i][1];
        turn += (s.pts[i][1] - cz) * dx - (s.pts[i][0] - cx) * dz;
      }
      ccwReversed = turn < 0;
    }
    let start = 0;
    for (let vi = 1; vi < s.pts.length; vi++) {
      const end = vi === s.pts.length - 1;
      if (!end && (shared.get(vkey(s.pts[vi][0], s.pts[vi][1])) ?? 0) < 2) continue;
      let piece = s.pts.slice(start, vi + 1).map((p) => [p[0], p[1]] as [number, number]);
      if (piece.length >= 2) {
        if (ccwReversed) piece = piece.reverse();
        const a = nodeAt(piece[0][0], piece[0][1]);
        const b = nodeAt(piece[piece.length - 1][0], piece[piece.length - 1][1]);
        const e = makeEdge(s, piece, a, b, closed ? 1 : 0);
        if (e.len > 0.5) {
          edges.push(e);
          netOf.push(s.net);
        }
      }
      start = vi;
    }
  }
  const link = (): void => {
    for (const n of nodes) n.ends.length = 0;
    for (const e of edges) {
      e.a.ends.push({ edge: e, atA: true });
      e.b.ends.push({ edge: e, atA: false });
    }
  };
  link();

  // ---- stitch the core to the basin where a way of one ends on a way of the other
  const STITCH = 8;
  const edgeGridTmp = new Map<number, TrafficEdge[]>();
  for (const e of edges) {
    for (let cx = Math.floor((e.minX - STITCH) / 50); cx <= Math.floor((e.maxX + STITCH) / 50); cx++) {
      for (let cz = Math.floor((e.minZ - STITCH) / 50); cz <= Math.floor((e.maxZ + STITCH) / 50); cz++) {
        const k = cellKey(cx, cz);
        const list = edgeGridTmp.get(k);
        if (list) list.push(e);
        else edgeGridTmp.set(k, [e]);
      }
    }
  }
  const deadEnds = nodes.filter((n) => n.ends.length === 1);
  for (const n of deadEnds) {
    if (n.ends.length !== 1) continue;
    const own = n.ends[0].edge;
    const ownNet = netOf[own.id];
    let best: { e: TrafficEdge; seg: number; t: number; d: number; x: number; z: number } | null = null;
    for (const e of edgeGridTmp.get(cellKey(Math.floor(n.x / 50), Math.floor(n.z / 50))) ?? []) {
      if (netOf[e.id] === ownNet || e.oneWay) continue;
      for (let i = 0; i < e.pts.length - 1; i++) {
        const [x1, z1] = e.pts[i];
        const [x2, z2] = e.pts[i + 1];
        const dx = x2 - x1;
        const dz = z2 - z1;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((n.x - x1) * dx + (n.z - z1) * dz) / l2));
        const px = x1 + dx * t;
        const pz = z1 + dz * t;
        const d = Math.hypot(px - n.x, pz - n.z);
        if (d < STITCH && (!best || d < best.d)) best = { e, seg: i, t, d, x: px, z: pz };
      }
    }
    if (!best) continue;
    const e = best.e;
    // Onto an end node of that edge, or split the edge there
    let target: TrafficNode;
    if (Math.hypot(best.x - e.a.x, best.z - e.a.z) < 2) target = e.a;
    else if (Math.hypot(best.x - e.b.x, best.z - e.b.z) < 2) target = e.b;
    else {
      target = { id: nodes.length, x: best.x, z: best.z, ends: [], rank: 0, junction: false };
      nodes.push(target);
      const head = e.pts.slice(0, best.seg + 1);
      head.push([best.x, best.z]);
      const tail: Array<[number, number]> = [[best.x, best.z], ...e.pts.slice(best.seg + 1)];
      const src: SourceRoad = { pts: [], width: e.width, rank: e.rank, name: e.name, basinRoad: e.basinRoad, net: netOf[e.id] as 0 | 1, flow: 0 };
      const e2 = makeEdge(src, tail, target, e.b, 0);
      const e1 = makeEdge(src, head, e.a, target, 0);
      e1.id = e.id;
      edges[e.id] = e1;
      edges.push(e2);
      netOf.push(netOf[e.id]);
      for (const k of [e1, e2]) {
        for (let cx = Math.floor((k.minX - STITCH) / 50); cx <= Math.floor((k.maxX + STITCH) / 50); cx++) {
          for (let cz = Math.floor((k.minZ - STITCH) / 50); cz <= Math.floor((k.maxZ + STITCH) / 50); cz++) {
            const key = cellKey(cx, cz);
            const list = (edgeGridTmp.get(key) ?? []).filter((x) => x !== e);
            list.push(k);
            edgeGridTmp.set(key, list);
          }
        }
      }
    }
    // The dead end's way now ends exactly on the target node
    if (own.a === n) {
      own.a = target;
      own.pts[0] = [target.x, target.z];
    } else {
      own.b = target;
      own.pts[own.pts.length - 1] = [target.x, target.z];
    }
    own.len = 0;
    for (let i = 1; i < own.pts.length; i++) own.len += Math.hypot(own.pts[i][0] - own.pts[i - 1][0], own.pts[i][1] - own.pts[i - 1][1]);
    link();
  }

  // ---- node class, and how busy each road is in reality
  for (const n of nodes) {
    n.rank = 0;
    for (const end of n.ends) n.rank = Math.max(n.rank, end.edge.rank);
    n.junction = n.ends.length >= 3;
  }
  const grid = new Map<number, TrafficEdge[]>();
  const live = edges.filter((e) => e.len > 0.5);
  live.forEach((e, i) => (e.id = i));
  for (const e of live) {
    for (let cx = Math.floor(e.minX / EDGE_CELL); cx <= Math.floor(e.maxX / EDGE_CELL); cx++) {
      for (let cz = Math.floor(e.minZ / EDGE_CELL); cz <= Math.floor(e.maxZ / EDGE_CELL); cz++) {
        const k = cellKey(cx, cz);
        const list = grid.get(k);
        if (list) list.push(e);
        else grid.set(k, [e]);
      }
    }
  }
  // Built-up: metres of street within ~300 m of the edge. Main roads through a town (Żywiec,
  // the village centres) carry more cars than the same class across open country.
  for (const e of live) {
    const mid = e.pts[Math.floor(e.pts.length / 2)];
    const seen = new Set<TrafficEdge>();
    let street = 0;
    const c0x = Math.floor((mid[0] - 300) / EDGE_CELL);
    const c0z = Math.floor((mid[1] - 300) / EDGE_CELL);
    for (let cx = c0x; cx <= c0x + 6; cx++) {
      for (let cz = c0z; cz <= c0z + 6; cz++) {
        for (const o of grid.get(cellKey(cx, cz)) ?? []) {
          if (seen.has(o)) continue;
          seen.add(o);
          const om = o.pts[Math.floor(o.pts.length / 2)];
          if (Math.hypot(om[0] - mid[0], om[1] - mid[1]) < 300) street += o.len;
        }
      }
    }
    const town = Math.max(0, Math.min(1, (street - 2500) / 5000));
    if (e.rank >= 3) e.density *= 0.65 + 0.7 * town;
    else e.density *= 0.8 + 0.4 * town;
  }
  // Arterial corridors configured with boosted NPC traffic (e.g. ul. Żywiecka to Bielsko-Biała)
  for (const { corridor, boost } of trafficBoostCorridors()) {
    const route = corridor.route;
    const onRoute = (x: number, z: number): boolean => {
      for (let i = 1; i < route.length; i++) {
        if (pointToSegmentDistance(x, z, route[i - 1][0], route[i - 1][1], route[i][0], route[i][1]) < 14) return true;
      }
      return false;
    };
    for (const e of live) {
      if ((boost.roadName ? e.name !== boost.roadName : true) && e.rank < boost.minRank) continue;
      const mid = e.pts[Math.floor(e.pts.length / 2)];
      if (!onRoute(mid[0], mid[1]) || !onRoute(e.a.x, e.a.z) || !onRoute(e.b.x, e.b.z)) continue;
      if (e.rank < boost.minRank) {
        e.rank = boost.minRank;
        e.a.rank = Math.max(e.a.rank, boost.minRank);
        e.b.rank = Math.max(e.b.rank, boost.minRank);
      }
      e.density = Math.max(e.density * boost.scale, boost.minDensity);
    }
  }
  // Expressway S1: busy fast arterial (~22 cars/km per one-way carriageway, ~12 on ramps)
  for (const e of live) {
    if (!e.expressway) continue;
    e.density = e.width >= 7 ? 22 : 12;
  }
  for (const n of nodes) n.ends = n.ends.filter((end) => end.edge.len > 0.5);
  markClosedToCars(live);

  graph = { nodes: nodes.filter((n) => n.ends.length > 0), edges: live, grid };
  refreshLive();
  return graph;
}

/** Sets `noCars` along the stretches closed to cars and on whatever can only be reached over them. */
function markClosedToCars(edges: TrafficEdge[]): void {
  const lines = closedToCars();
  if (!lines.length) return;
  const onLine = (x: number, z: number): boolean =>
    lines.some((l) => l.some((p, i) => i > 0 && pointToSegmentDistance(x, z, l[i - 1][0], l[i - 1][1], p[0], p[1]) < 4));
  const gates = new Set<TrafficNode>();
  for (const e of edges) {
    const at = [0.2, 0.5, 0.8].map((t) => e.pts[Math.round(t * (e.pts.length - 1))]);
    if (!at.every(([x, z]) => onLine(x, z)) || !onLine(e.a.x, e.a.z) || !onLine(e.b.x, e.b.z)) continue;
    e.noCars = true;
    gates.add(e.a).add(e.b);
  }
  // What hangs on it: a piece of the network without another way out (under 3 km of road)
  for (const gate of gates) {
    const seen = new Set<TrafficEdge>();
    const todo = [gate];
    let len = 0;
    while (todo.length && len < 3000) {
      for (const { edge } of todo.pop()!.ends) {
        if (edge.noCars || seen.has(edge)) continue;
        seen.add(edge);
        len += edge.len;
        todo.push(edge.a, edge.b);
      }
    }
    if (len < 3000) for (const e of seen) e.noCars = true;
  }
}

/** Lane offset from the centreline (m): the middle of the right-hand half. */
export function laneOffset(e: TrafficEdge): number {
  if (e.oneWay) return Math.min(1.2, e.width * 0.15);
  return Math.min(2.1, Math.max(1.4, e.width * 0.27));
}

/** Where a lane stops short of a node: room for the crossing traffic, a little for a plain bend. */
function trimAt(node: TrafficNode, e: TrafficEdge): number {
  if (node.ends.length === 1) return 1.5;
  if (node.ends.length === 2) return Math.min(3, e.len * 0.3);
  let w = 0;
  for (const end of node.ends) if (end.edge !== e) w = Math.max(w, end.edge.width * 0.5);
  return w + 1.6;
}

/** The lane along `e` in one direction (forward = a → b), trimmed at both nodes and offset to the right. */
export function laneOf(e: TrafficEdge, forward: boolean): TrafficLane {
  const slot = forward ? 0 : 1;
  const cached = e.lanes[slot];
  if (cached) return cached;
  const src = forward ? e.pts : e.pts.slice().reverse();
  const from = forward ? e.a : e.b;
  const to = forward ? e.b : e.a;
  let t0 = trimAt(from, e);
  let t1 = trimAt(to, e);
  const maxTrim = e.len * 0.45;
  if (t0 + t1 > e.len - 1) {
    const k = Math.max(0.05, e.len - 1) / Math.max(1e-3, t0 + t1);
    t0 = Math.min(maxTrim, t0 * k);
    t1 = Math.min(maxTrim, t1 * k);
  }
  const cut = cutPolyline(src, t0, e.len - t1);
  const off = laneOffset(e);
  const n = cut.length;
  const xs: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < n; i++) {
    let tx = 0;
    let tz = 0;
    if (i > 0) {
      const dx = cut[i][0] - cut[i - 1][0];
      const dz = cut[i][1] - cut[i - 1][1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l;
      tz += dz / l;
    }
    if (i < n - 1) {
      const dx = cut[i + 1][0] - cut[i][0];
      const dz = cut[i + 1][1] - cut[i][1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l;
      tz += dz / l;
    }
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    let mitre = 1;
    if (i > 0 && i < n - 1) {
      const dx = cut[i][0] - cut[i - 1][0];
      const dz = cut[i][1] - cut[i - 1][1];
      mitre = 1 / Math.max(0.6, (dx * tx + dz * tz) / (Math.hypot(dx, dz) || 1));
    }
    // right of travel = (-tz, tx)
    xs.push(cut[i][0] - tz * off * mitre);
    zs.push(cut[i][1] + tx * off * mitre);
  }
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
  const dir = (i: number, j: number): [number, number] => {
    const dx = xs[j] - xs[i];
    const dz = zs[j] - zs[i];
    const l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  };
  const [sx, sz] = dir(0, 1);
  const [ex, ez] = dir(n - 2, n - 1);
  const lane: TrafficLane = { xs, zs, len, trim0: t0, sx, sz, ex, ez };
  e.lanes[slot] = lane;
  return lane;
}

function cutPolyline(pts: Array<[number, number]>, from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[i + 1];
    const l = Math.hypot(x2 - x1, z2 - z1);
    const s0 = acc;
    const s1 = acc + l;
    acc = s1;
    if (s1 < from || s0 > to || l < 1e-6) continue;
    const a = Math.max(0, (from - s0) / l);
    const b = Math.min(1, (to - s0) / l);
    if (out.length === 0) out.push([x1 + (x2 - x1) * a, z1 + (z2 - z1) * a]);
    out.push([x1 + (x2 - x1) * b, z1 + (z2 - z1) * b]);
  }
  if (out.length < 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    return [a, b];
  }
  return out;
}
