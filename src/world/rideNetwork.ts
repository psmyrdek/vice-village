import { clampToPlayableArea } from './mapData';
import { MTB_PARKS, MTB_TRAILS, TRAIL_HALF } from './mtbTrails';
import { trafficGraph } from './trafficNetwork';

/**
 * Everything a bike on the turbo trainer can follow, as one graph: the roads NPC traffic drives
 * (`trafficGraph()`: core, streamed basin, the mountain road corridors) cut to the playable area, plus the
 * MTB trails, joined to the road at the pass and where each of them comes out. The trails are for
 * the MTB only and one-way, downhill. Built once, on first use.
 */

export type Pt = [number, number];

export interface RideNode {
  x: number;
  z: number;
  ends: RideEnd[];
}

export interface RideEnd {
  path: RidePath;
  /** true: leaving the node means riding the path a → b. */
  forward: boolean;
}

export interface RidePath {
  pts: Pt[];
  len: number;
  width: number;
  name: string;
  a: RideNode;
  b: RideNode;
  oneWay: boolean;
  trail: boolean;
  /** Metres at the start that are a plain link to the trail proper (bends there get rounded). */
  link: number;
}

/** One way out of a junction: the paths to ride, through a rondo or a short link if need be. */
export interface RideExit {
  ends: RideEnd[];
  name: string;
  /** Turn against the way in (radians, + = left). */
  angle: number;
}

export interface RideSpot {
  path: RidePath;
  forward: boolean;
  /** Arc length in the direction of travel (m). */
  s: number;
  dist: number;
  x: number;
  z: number;
  heading: number;
}

/** A piece between two junctions this short is part of one bigger junction. */
const LINK_LEN = 12;
/** A dead end shorter than this is a driveway mouth, not a way to go. */
const STUB_LEN = 25;

const isRing = (p: RidePath): boolean => p.oneWay && /^(ul\.\s*)?rondo\b/i.test(p.name.trim());
export const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export function lengthOf(pts: readonly Pt[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
}

const directed = (end: RideEnd): readonly Pt[] => (end.forward ? end.path.pts : end.path.pts.slice().reverse());
export const endNode = (end: RideEnd): RideNode => (end.forward ? end.path.b : end.path.a);

/** The path of `end` in its riding direction with a point every metre or so (both ends kept). */
export function ridePoints(end: RideEnd): Pt[] {
  return resample(directed(end), 1);
}

function resample(pts: readonly Pt[], step: number): Pt[] {
  const total = lengthOf(pts);
  const n = Math.max(1, Math.round(total / step));
  const out: Pt[] = [[pts[0][0], pts[0][1]]];
  let i = 1;
  let acc = 0;
  for (let k = 1; k < n; k++) {
    const s = (total * k) / n;
    let l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    while (acc + l < s && i < pts.length - 1) {
      acc += l;
      i++;
      l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    const t = l > 0 ? (s - acc) / l : 0;
    out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]);
  }
  const last = pts[pts.length - 1];
  out.push([last[0], last[1]]);
  return out;
}

let paths: RidePath[] | null = null;

function connect(p: RidePath): void {
  p.a.ends.push({ path: p, forward: true });
  p.b.ends.push({ path: p, forward: false });
}

function disconnect(p: RidePath): void {
  p.a.ends = p.a.ends.filter((e) => e.path !== p);
  p.b.ends = p.b.ends.filter((e) => e.path !== p);
}

export function rideNetwork(): readonly RidePath[] {
  if (paths) return paths;
  const list: RidePath[] = [];
  const nodeOf = new Map<object, RideNode>();
  const node = (key: object, x: number, z: number): RideNode => {
    let n = nodeOf.get(key);
    if (!n) nodeOf.set(key, (n = { x, z, ends: [] }));
    return n;
  };
  const add = (p: Omit<RidePath, 'len'>): RidePath => {
    const path = { ...p, len: lengthOf(p.pts) };
    list.push(path);
    connect(path);
    return path;
  };

  // ---- roads, each cut where it leaves the playable area
  const c = { x: 0, z: 0 };
  const inside = ([x, z]: Pt): boolean => {
    clampToPlayableArea(x, z, c);
    return Math.hypot(c.x - x, c.z - z) < 0.01;
  };
  for (const e of trafficGraph().edges) {
    if (e.expressway) continue;
    const a = node(e.a, e.a.x, e.a.z);
    const b = node(e.b, e.b.x, e.b.z);
    const common = { width: e.width, name: e.name, oneWay: e.oneWay === 1, trail: false, link: 0 };
    const fine = resample(e.pts, 4);
    if (fine.every(inside)) {
      add({ ...common, pts: e.pts.map((p) => [p[0], p[1]]), a, b });
      continue;
    }
    let from = -1;
    for (let i = 0; i <= fine.length; i++) {
      const ok = i < fine.length && inside(fine[i]);
      if (ok && from < 0) from = i;
      if (ok || from < 0) continue;
      const pts = fine.slice(from, i);
      if (pts.length > 1) {
        add({
          ...common,
          pts,
          a: from === 0 ? a : node({}, pts[0][0], pts[0][1]),
          b: i === fine.length ? b : node({}, pts[pts.length - 1][0], pts[pts.length - 1][1]),
        });
      }
      from = -1;
    }
  }

  // ---- the trails: all start from one spot on the pass, each ends on a road
  /** The road node nearest to (x, z), made by splitting the road there when it has none. */
  const joinRoad = (x: number, z: number): RideNode => {
    const at = nearestOn(list.filter((p) => !p.trail), x, z)!;
    const { path } = at;
    for (const n of [path.a, path.b]) if (Math.hypot(n.x - at.x, n.z - at.z) < 4) return n;
    const mid: RideNode = { x: at.x, z: at.z, ends: [] };
    disconnect(path);
    list.splice(list.indexOf(path), 1);
    const common = { width: path.width, name: path.name, oneWay: path.oneWay, trail: false, link: 0 };
    add({ ...common, pts: [...path.pts.slice(0, at.seg + 1), [at.x, at.z]], a: path.a, b: mid });
    add({ ...common, pts: [[at.x, at.z], ...path.pts.slice(at.seg + 1)], a: mid, b: path.b });
    return mid;
  };
  // Each park's start area lies just off its corridor road, between the road and the start arches
  const trail = { width: TRAIL_HALF * 2, trail: true };
  for (const park of MTB_PARKS) {
    const hub: RideNode = { x: park.hub[0], z: park.hub[1], ends: [] };
    const gate = joinRoad(park.roadAnchor[0], park.roadAnchor[1]);
    add({ ...trail, name: park.name, oneWay: false, link: Infinity, a: gate, b: hub, pts: [[gate.x, gate.z], [hub.x, hub.z]] });
    for (const t of MTB_TRAILS) {
      if (t.park !== park.id) continue;
      const n = t.xs.length;
      const end = joinRoad(t.xs[n - 1], t.zs[n - 1]);
      const pts: Pt[] = [[hub.x, hub.z]];
      for (let i = 0; i < n; i++) pts.push([t.xs[i], t.zs[i]]);
      pts.push([end.x, end.z]);
      add({ ...trail, name: t.name, oneWay: true, link: Math.hypot(t.xs[0] - hub.x, t.zs[0] - hub.z), a: hub, b: end, pts });
    }
  }
  return (paths = list);
}

/** Nearest point of any of the paths to (x, z). */
function nearestOn(from: readonly RidePath[], x: number, z: number, score?: (path: RidePath, heading: number, d: number) => number) {
  let best: { path: RidePath; seg: number; s: number; d: number; x: number; z: number; heading: number } | null = null;
  let bestScore = Infinity;
  for (const path of from) {
    let s = 0;
    for (let i = 0; i < path.pts.length - 1; i++) {
      const [x1, z1] = path.pts[i];
      const dx = path.pts[i + 1][0] - x1;
      const dz = path.pts[i + 1][1] - z1;
      const l = Math.hypot(dx, dz);
      if (l < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (l * l)));
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      const d = Math.hypot(px - x, pz - z);
      if (d < bestScore) {
        const heading = Math.atan2(-dx, -dz);
        const sc = score ? score(path, heading, d) : d;
        if (sc < bestScore) {
          bestScore = sc;
          best = { path, seg: i, s: s + t * l, d, x: px, z: pz, heading };
        }
      }
      s += l;
    }
  }
  return best;
}

/** The path and direction a bike at (x, z) facing `heading` would take up. */
export function findRideSpot(x: number, z: number, heading: number, mtb: boolean, reach = Infinity): RideSpot | null {
  const forwardOn = (p: RidePath, h: number): boolean => p.oneWay || Math.cos(h - heading) >= 0;
  const net = rideNetwork();
  const at = nearestOn(mtb ? net : net.filter((p) => !p.trail), x, z, (p, h, d) => {
    const along = Math.cos(h - heading) * (forwardOn(p, h) ? 1 : -1);
    return d + 3 * (1 - along); // two paths side by side: the one pointing the way the bike faces
  });
  if (!at || at.d > reach) return null;
  const forward = forwardOn(at.path, at.heading);
  return {
    path: at.path,
    forward,
    s: forward ? at.s : at.path.len - at.s,
    dist: at.d,
    x: at.x,
    z: at.z,
    heading: forward ? at.heading : wrapAngle(at.heading + Math.PI),
  };
}

/** Heading over the first (or last) `span` metres of a path in its riding direction. */
function headingOf(end: RideEnd, last: boolean, span = 14): number {
  const pts = last ? directed(end).slice().reverse() : directed(end);
  let left = span;
  let i = 1;
  while (i < pts.length - 1 && left > 0) {
    left -= Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (left > 0) i++;
  }
  const dx = pts[i][0] - pts[0][0];
  const dz = pts[i][1] - pts[0][1];
  return last ? Math.atan2(dx, dz) : Math.atan2(-dx, -dz);
}

/**
 * The ways on from the end of `arrival`, left to right. A rondo counts as one junction, and so
 * does a pair of junctions a few metres apart. The way back is never among them: an empty list
 * is a dead end.
 */
export function rideExits(arrival: RideEnd, mtb: boolean): RideExit[] {
  const way = headingOf(arrival, true);
  const found = new Map<string, { exit: RideExit; len: number }>();
  const ids = new Map<RidePath, number>();
  const key = (e: RideEnd): string => {
    if (!ids.has(e.path)) ids.set(e.path, ids.size);
    return `${ids.get(e.path)}${e.forward ? '+' : '-'}`;
  };
  const walk = (from: RideEnd, via: RideEnd[], len: number): void => {
    for (const end of endNode(from).ends) {
      const { path } = end;
      if (path === arrival.path || path === from.path || via.some((v) => v.path === path)) continue;
      if ((path.oneWay && !end.forward) || (path.trail && !mtb)) continue;
      const ends = [...via, end];
      const linkLike = !path.trail && path.len < LINK_LEN && endNode(end).ends.length > 2;
      if ((isRing(path) || linkLike) && via.length < 14) {
        walk(end, ends, len + path.len);
        continue;
      }
      const known = found.get(key(end));
      if (known && known.len <= len) continue;
      found.set(key(end), { len, exit: { ends, name: path.name, angle: wrapAngle(headingOf(end, false) - way) } });
    }
  };
  walk(arrival, [], 0);
  const all = [...found.values()].map((f) => f.exit);
  const real = all.filter((e) => {
    const last = e.ends[e.ends.length - 1];
    const stub = last.path.len < STUB_LEN && endNode(last).ends.length === 1;
    return Math.abs(e.angle) < 2.65 && !stub;
  });
  return (real.length > 0 ? real : all).sort((p, q) => q.angle - p.angle);
}
