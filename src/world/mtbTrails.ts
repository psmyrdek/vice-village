import TRAIL_DATA from './mtbTrails.json';
import { PRZEGIBEK_SUMMIT } from './przegibekCorridor';

/**
 * MTB downhill trails of Gibki Park (Przełęcz Przegibek) and Elektropark (Góra Żar): the lines
 * (laid over the terrain by scripts/build-mtb-trails.mjs, src/world/mtbTrails.json) and the ground
 * they make.
 *
 * Like przegibekCorridor.ts this module has no dependency on mapData, so mapData can use it:
 * mapData calls initTrailSurfaces() with its terrain query once the terrain exists, reports the
 * trail surface through getRaisedSurfaceLift() (so every mover, the run guidance and anything
 * draped stands on it) and widens the playable area by TRAIL_PLAY_HALF around every trail
 * (clampToPlayableArea()).
 *
 * The surface, at arc length s and lateral offset `lat` (+ = right of the way down):
 *  - a level bench TRAIL_HALF either side of the line: at each point the highest terrain across
 *    its width, smoothed along the trail and never below that (on a side slope it is built up
 *    on the downhill side, never dug into the hill, so the drawn terrain never covers it);
 *  - built features on the bench: rollers, tabletops (kicker, table, landing), small drops;
 *  - berms: the outside of a tight bend banked up and widened by BERM_WALL;
 *  - beyond the edge a fill slope falling FILL_SLOPE per metre until it meets the ground;
 *  - where the bench stands more than BRIDGE_MIN above the ground at the line, a timber bridge
 *    (deck only: no fill under it);
 *  - nothing on the road's carriageway where a trail crosses or meets it (`road` spans).
 */

export type TrailLevel = 'green' | 'blue' | 'red' | 'black';
export type TrailSurface = 'dirt' | 'wood';
export type TrailParkId = 'przegibek' | 'zar';

export interface MtbPark {
  id: TrailParkId;
  name: string;
  boardName: string;
  title: string;
  roadAnchor: [number, number];
  hub: [number, number];
  spawn: { x: number; z: number; heading: number };
  boardPos: [number, number];
  corridorId: 'przegibek' | 'zar';
}

export const MTB_PARKS: readonly MtbPark[] = [
  {
    id: 'przegibek',
    name: 'Gibki Park',
    boardName: 'GIBKI PARK',
    title: 'Gibki Park • Przełęcz Przegibek',
    roadAnchor: [PRZEGIBEK_SUMMIT[0], PRZEGIBEK_SUMMIT[1]],
    hub: [PRZEGIBEK_SUMMIT[0] + 20, PRZEGIBEK_SUMMIT[1] - 2],
    spawn: { x: PRZEGIBEK_SUMMIT[0] + 11, z: PRZEGIBEK_SUMMIT[1] - 2, heading: -Math.PI / 2 },
    boardPos: [PRZEGIBEK_SUMMIT[0] + 23, PRZEGIBEK_SUMMIT[1] - 15],
    corridorId: 'przegibek',
  },
  {
    id: 'zar',
    name: 'Elektropark',
    boardName: 'ELEKTROPARK',
    title: 'Elektropark • Góra Żar',
    roadAnchor: [3735, -7392],
    hub: [3735, -7380],
    spawn: { x: 3735, z: -7392, heading: Math.PI },
    boardPos: [3716, -7376],
    corridorId: 'zar',
  },
];

export function parkById(id: TrailParkId): MtbPark {
  return MTB_PARKS.find((p) => p.id === id) ?? MTB_PARKS[0];
}

interface RawFeature {
  kind: 'berm' | 'roller' | 'table' | 'drop';
  s?: number;
  s0?: number;
  s1?: number;
  side?: number;
  len?: number;
  h: number;
}

interface RawTrail {
  id: string;
  park?: TrailParkId;
  name: string;
  level: TrailLevel;
  length: number;
  drop: number;
  road: Array<[number, number]>;
  features: RawFeature[];
  points: Array<[number, number]>;
}

/** Half width of the riding surface (m). */
export const TRAIL_HALF = 0.85;
/** How far a berm widens the surface on the outside of its bend (m). */
export const BERM_WALL = 1.0;
/** Fill slope beyond the edge: drop per metre outward. */
const FILL_SLOPE = 0.7;
/** Furthest a fill slope reaches beyond the edge (m). */
const FILL_MAX = 5;
/** Bench above the ground at the line from which it is a timber bridge instead (m). */
const BRIDGE_MIN = 1.3;
/** Half width of the playable strip around every trail (m), see clampToPlayableArea(). */
export const TRAIL_PLAY_HALF = 32;
/** Profile resolution (m). */
const STEP = 0.5;

export interface MtbTrail {
  id: string;
  park: TrailParkId;
  name: string;
  level: TrailLevel;
  /** Difficulty colour as CSS. */
  css: string;
  xs: Float32Array;
  zs: Float32Array;
  cum: Float32Array;
  length: number;
  /** Height difference start to finish (m, from the planner). */
  drop: number;
  /** Arc length spans on a road's carriageway (no dirt there). */
  road: ReadonlyArray<readonly [number, number]>;
  features: readonly RawFeature[];
  /** Per STEP of arc length: bench height (after initTrailSurfaces), feature lift, berm height / side. */
  bench: Float32Array;
  feat: Float32Array;
  bermH: Float32Array;
  bermSide: Int8Array;
  /** 1 where the bench is a timber bridge. */
  bridge: Uint8Array;
}

export const LEVEL_CSS: Record<TrailLevel, string> = {
  green: '#16a34a',
  blue: '#2563eb',
  red: '#dc2626',
  black: '#111827',
};

const RAW = (TRAIL_DATA as unknown as { trails: RawTrail[] }).trails;

const smooth01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Feature lift along the bench at arc length s (rollers, tabletops, drops). */
function featureLift(f: RawFeature, s: number): number {
  if (f.kind === 'berm' || f.s === undefined) return 0;
  const len = f.len ?? 3;
  const d = s - f.s;
  if (f.kind === 'roller') {
    if (Math.abs(d) > len / 2) return 0;
    const c = Math.cos((d / len) * Math.PI);
    return f.h * c * c;
  }
  if (f.kind === 'table') {
    // Kicker 3.5 m up (steepening lip), table, landing 4.5 m down
    const up = 3.5;
    const down = 4.5;
    const top = len - up - down;
    const a = -len / 2;
    if (d < a || d > len / 2) return 0;
    if (d < a + up) {
      const t = (d - a) / up;
      return f.h * t * t * (1.6 - 0.6 * t);
    }
    if (d < a + up + top) return f.h;
    return f.h * smooth01(1 - (d - a - up - top) / down);
  }
  // Drop: a shelf built up gently over the run-up, falling off at the lip in 0.6 m
  const runUp = (f.len ?? 5) - 0.6;
  if (d < -runUp || d > 0.6) return 0;
  if (d <= 0) return f.h * smooth01((d + runUp) / runUp);
  return f.h * (1 - d / 0.6);
}

export const MTB_TRAILS: MtbTrail[] = RAW.map((t) => {
  const n = t.points.length;
  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  const cum = new Float32Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) {
    xs[i] = t.points[i][0];
    zs[i] = t.points[i][1];
    if (i > 0) s += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    cum[i] = s;
  }
  const m = Math.ceil(s / STEP) + 1;
  const feat = new Float32Array(m);
  const bermH = new Float32Array(m);
  const bermSide = new Int8Array(m);
  for (let k = 0; k < m; k++) {
    const sk = k * STEP;
    let lift = 0;
    for (const f of t.features) {
      if (f.kind === 'berm') {
        if (sk >= f.s0! && sk <= f.s1!) {
          // Ramp in and out over 4 m at the ends of the bend
          const w = smooth01(Math.min(sk - f.s0!, f.s1! - sk) / 4);
          if (f.h * w > bermH[k]) {
            bermH[k] = f.h * w;
            bermSide[k] = f.side! > 0 ? 1 : -1;
          }
        }
      } else lift = Math.max(lift, featureLift(f, sk));
    }
    feat[k] = lift;
  }
  return {
    id: t.id,
    park: t.park ?? 'przegibek',
    name: t.name,
    level: t.level,
    css: LEVEL_CSS[t.level],
    xs,
    zs,
    cum,
    length: s,
    drop: t.drop,
    road: t.road,
    features: t.features,
    bench: new Float32Array(m),
    feat,
    bermH,
    bermSide,
    bridge: new Uint8Array(m),
  };
});

// ---------------------------------------------------------------------------------------------
// Spatial hash of the trail segments (with the playable strip as margin)
// ---------------------------------------------------------------------------------------------

const HASH_CELL = 32;
const hash = new Map<number, number[]>(); // entries: trail index * 65536 + segment index
const hashKey = (cx: number, cz: number): number => cx * 100003 + cz;
export const TRAIL_BOUNDS = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
MTB_TRAILS.forEach((t, ti) => {
  const reach = TRAIL_PLAY_HALF + 2;
  for (let i = 0; i < t.xs.length - 1; i++) {
    const x0 = Math.min(t.xs[i], t.xs[i + 1]) - reach;
    const x1 = Math.max(t.xs[i], t.xs[i + 1]) + reach;
    const z0 = Math.min(t.zs[i], t.zs[i + 1]) - reach;
    const z1 = Math.max(t.zs[i], t.zs[i + 1]) + reach;
    TRAIL_BOUNDS.minX = Math.min(TRAIL_BOUNDS.minX, x0);
    TRAIL_BOUNDS.maxX = Math.max(TRAIL_BOUNDS.maxX, x1);
    TRAIL_BOUNDS.minZ = Math.min(TRAIL_BOUNDS.minZ, z0);
    TRAIL_BOUNDS.maxZ = Math.max(TRAIL_BOUNDS.maxZ, z1);
    for (let cx = Math.floor(x0 / HASH_CELL); cx <= Math.floor(x1 / HASH_CELL); cx++) {
      for (let cz = Math.floor(z0 / HASH_CELL); cz <= Math.floor(z1 / HASH_CELL); cz++) {
        const k = hashKey(cx, cz);
        let list = hash.get(k);
        if (!list) hash.set(k, (list = []));
        list.push(ti * 65536 + i);
      }
    }
  }
});

/** Result of a trail query (reused objects: read before the next call). */
export interface TrailHit {
  trail: MtbTrail | null;
  /** Arc length (m) and signed lateral offset (m, + = right of the way down) of the nearest point. */
  s: number;
  lat: number;
  /** Distance to the line (m). */
  d: number;
  /** Nearest point on the line. */
  x: number;
  z: number;
}

const hit: TrailHit = { trail: null, s: 0, lat: 0, d: Infinity, x: 0, z: 0 };

/**
 * Nearest trail point to (x, z) within `reach` m (at most TRAIL_PLAY_HALF + 2), or `trail: null`.
 * Returns a shared object.
 */
export function nearestTrail(x: number, z: number, reach: number): TrailHit {
  hit.trail = null;
  hit.d = Infinity;
  if (x < TRAIL_BOUNDS.minX || x > TRAIL_BOUNDS.maxX || z < TRAIL_BOUNDS.minZ || z > TRAIL_BOUNDS.maxZ) return hit;
  const list = hash.get(hashKey(Math.floor(x / HASH_CELL), Math.floor(z / HASH_CELL)));
  if (!list) return hit;
  let best = reach;
  for (const e of list) {
    const t = MTB_TRAILS[(e / 65536) | 0];
    const i = e & 0xffff;
    const ax = t.xs[i];
    const az = t.zs[i];
    const dx = t.xs[i + 1] - ax;
    const dz = t.zs[i + 1] - az;
    const l2 = dx * dx + dz * dz || 1;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    const px = ax + dx * u;
    const pz = az + dz * u;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) {
      best = d;
      const l = Math.sqrt(l2);
      hit.trail = t;
      hit.s = t.cum[i] + u * l;
      // Right of the direction of travel (dx, dz) is (-dz, dx)
      hit.lat = ((x - px) * -dz + (z - pz) * dx) / l;
      hit.d = d;
      hit.x = px;
      hit.z = pz;
    }
  }
  return hit;
}

/** Profile value at arc length s (linear between STEP samples). */
function profileAt(arr: Float32Array, s: number): number {
  const g = Math.max(0, Math.min(arr.length - 1, s / STEP));
  const i = Math.min(arr.length - 2, g | 0);
  const t = g - i;
  return arr[i] + (arr[i + 1] - arr[i]) * t;
}

function onRoadSpan(t: MtbTrail, s: number): boolean {
  for (const [a, b] of t.road) if (s >= a && s <= b) return true;
  return false;
}

let ready = false;

/**
 * Builds the bench profile of every trail from the terrain (called by mapData once its terrain
 * query works). `terrain` is the ground the movers stand on without any raised surface.
 */
export function initTrailSurfaces(terrain: (x: number, z: number) => number): void {
  if (ready) return;
  for (const t of MTB_TRAILS) {
    const m = t.bench.length;
    const across = new Float32Array(m); // highest ground across the bench
    const centre = new Float32Array(m);
    const p = { x: 0, z: 0, nx: 0, nz: 0 };
    for (let k = 0; k < m; k++) {
      pointOnTrail(t, k * STEP, p);
      let hi = -Infinity;
      for (const f of [-1, -0.5, 0, 0.5, 1]) hi = Math.max(hi, terrain(p.x + p.nx * f * (TRAIL_HALF + 0.15), p.z + p.nz * f * (TRAIL_HALF + 0.15)));
      across[k] = hi;
      centre[k] = terrain(p.x, p.z);
    }
    // Smooth along the trail (±3 m), never below the ground across it; twice, so raising a
    // sample back up does not leave a kink
    let b = Float32Array.from(across);
    for (let pass = 0; pass < 2; pass++) {
      const src = b;
      b = new Float32Array(m);
      const W = 6;
      for (let k = 0; k < m; k++) {
        let sum = 0;
        let ws = 0;
        for (let j = -W; j <= W; j++) {
          const w = W + 1 - Math.abs(j);
          sum += src[Math.min(m - 1, Math.max(0, k + j))] * w;
          ws += w;
        }
        b[k] = Math.max(across[k], sum / ws);
      }
    }
    // Enforce strictly non-increasing (downhill or flat at worst) bench profile so no micro-dip
    // or side-slope ever turns into an uphill wall; raising only keeps the bench above terrain.
    for (let k = m - 2; k >= 0; k--) {
      if (b[k] < b[k + 1]) b[k] = b[k + 1];
    }
    t.bench.set(b);
    // Timber bridges where the bench stands high over the ground at the line (at least 4 m long)
    let run = -1;
    for (let k = 0; k <= m; k++) {
      const high = k < m && b[k] - centre[k] > BRIDGE_MIN && !onRoadSpan(t, k * STEP);
      if (high && run < 0) run = k;
      if (!high && run >= 0) {
        if ((k - run) * STEP >= 4) for (let j = Math.max(0, run - 2); j < Math.min(m, k + 2); j++) t.bridge[j] = 1;
        run = -1;
      }
    }
  }
  ready = true;
}

/** Point at arc length s with the unit right-hand normal (reused `out`). */
export function pointOnTrail(t: MtbTrail, s: number, out: { x: number; z: number; nx: number; nz: number }): void {
  const c = t.cum;
  const s0 = Math.max(0, Math.min(t.length, s));
  let lo = 0;
  let hi = c.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c[mid] <= s0) lo = mid;
    else hi = mid - 1;
  }
  const l = c[lo + 1] - c[lo] || 1;
  const u = (s0 - c[lo]) / l;
  const dx = (t.xs[lo + 1] - t.xs[lo]) / l;
  const dz = (t.zs[lo + 1] - t.zs[lo]) / l;
  out.x = t.xs[lo] + dx * l * u;
  out.z = t.zs[lo] + dz * l * u;
  out.nx = -dz;
  out.nz = dx;
}

/** What a trail makes of the ground at a point (reused object). */
export interface TrailGround {
  /** Surface height (world y), or -Infinity where the trail adds nothing. */
  y: number;
  /** The riding surface itself ('dirt' / 'wood'), or null on its fill slope or off it. */
  surface: TrailSurface | null;
  trail: MtbTrail | null;
}
const ground: TrailGround = { y: -Infinity, surface: null, trail: null };

/** Half width of the surface on side `sideSign` (+1 right / -1 left) at profile index k. */
function halfAt(t: MtbTrail, k: number, sideSign: number): number {
  return TRAIL_HALF + (t.bermSide[k] === sideSign ? (t.bermH[k] / 0.9) * BERM_WALL : 0);
}

/**
 * The trail surface at (x, z): its height (bench, features, berm bank, fill slope, bridge deck)
 * and kind. Returns a shared object.
 */
export function trailGroundAt(x: number, z: number): TrailGround {
  ground.y = -Infinity;
  ground.surface = null;
  ground.trail = null;
  if (!ready) return ground;
  const h = nearestTrail(x, z, TRAIL_HALF + BERM_WALL + FILL_MAX);
  const t = h.trail;
  if (!t || onRoadSpan(t, h.s)) return ground;
  // Past the ends the trail stops (the start just off the summit pad, the finish on the verge)
  if (h.s <= 0.01 || h.s >= t.length - 0.01) {
    if (h.d > TRAIL_HALF) return ground;
  }
  const k = Math.min(t.bench.length - 1, Math.round(h.s / STEP));
  const side = h.lat >= 0 ? 1 : -1;
  const half = halfAt(t, k, side);
  const al = Math.abs(h.lat);
  const deck = profileAt(t.bench, h.s) + profileAt(t.feat, h.s);
  // Berm bank: rises towards the outside of the bend across the widened surface
  let bank = 0;
  const bh = t.bermH[k];
  if (bh > 0) {
    const outward = h.lat * t.bermSide[k];
    const span = 2 * TRAIL_HALF + (bh / 0.9) * BERM_WALL;
    const q = Math.max(0, Math.min(1, (outward + TRAIL_HALF) / span));
    bank = bh * q * q;
  }
  if (al <= half) {
    ground.y = deck + bank;
    ground.surface = t.bridge[k] ? 'wood' : 'dirt';
    ground.trail = t;
    return ground;
  }
  // Off the edge of a bridge there is nothing; off a dirt bench its fill slope runs down
  if (t.bridge[k]) return ground;
  const edgeY = deck + (bh > 0 && t.bermSide[k] === side ? bh : 0);
  ground.y = edgeY - (al - half) * FILL_SLOPE;
  ground.trail = t;
  return ground;
}

/**
 * Lift of the trail surface above the terrain at (x, z) (0 where the trail adds nothing).
 * `terrain` is the terrain query (only called near a trail).
 */
export function trailLiftAt(x: number, z: number, terrain: (x: number, z: number) => number): number {
  if (x < TRAIL_BOUNDS.minX || x > TRAIL_BOUNDS.maxX || z < TRAIL_BOUNDS.minZ || z > TRAIL_BOUNDS.maxZ) return 0;
  const g = trailGroundAt(x, z);
  if (g.y === -Infinity) return 0;
  const t = terrain(x, z);
  return g.y > t ? g.y - t : 0;
}

/** The riding surface kind at (x, z) ('dirt' / 'wood'), or null off the trails. */
export function trailSurfaceAt(x: number, z: number): TrailSurface | null {
  if (x < TRAIL_BOUNDS.minX || x > TRAIL_BOUNDS.maxX || z < TRAIL_BOUNDS.minZ || z > TRAIL_BOUNDS.maxZ) return null;
  return trailGroundAt(x, z).surface;
}

/** Jump lips (where a mover at speed leaves the ground): the top of every kicker and every drop. */
export const TRAIL_LIPS: Array<{ x: number; z: number; radius: number; trail: string }> = (() => {
  const out: Array<{ x: number; z: number; radius: number; trail: string }> = [];
  const p = { x: 0, z: 0, nx: 0, nz: 0 };
  for (const t of MTB_TRAILS) {
    for (const f of t.features) {
      if (f.s === undefined) continue;
      if (f.kind === 'table') pointOnTrail(t, f.s - (f.len ?? 12) / 2 + 3.4, p);
      else if (f.kind === 'drop') pointOnTrail(t, f.s, p);
      else continue;
      out.push({ x: p.x, z: p.z, radius: TRAIL_HALF + 0.3, trail: t.id });
    }
  }
  return out;
})();

/**
 * Segments to keep scenery off (streamed chunk trees and the like): the trail line with the
 * width it needs, berms and fill slopes included.
 */
export function forEachTrailSegment(fn: (ax: number, az: number, bx: number, bz: number, clear: number) => void): void {
  for (const t of MTB_TRAILS) {
    for (let i = 0; i < t.xs.length - 1; i++) fn(t.xs[i], t.zs[i], t.xs[i + 1], t.zs[i + 1], TRAIL_HALF + BERM_WALL + 3);
  }
}

/** The trail park containing (x, z) (its trails' playable strip or within 90 m of its trailhead), or null. */
export function parkAt(x: number, z: number): MtbPark | null {
  const hit = nearestTrail(x, z, TRAIL_PLAY_HALF);
  if (hit.trail) return parkById(hit.trail.park);
  for (const p of MTB_PARKS) {
    if (Math.hypot(p.spawn.x - x, p.spawn.z - z) < 90) return p;
  }
  for (const t of MTB_TRAILS) {
    if (Math.hypot(t.xs[0] - x, t.zs[0] - z) < 90) return parkById(t.park);
  }
  return null;
}

/** True on or beside any park's trails (their playable strip) or at its trailhead (Backspace there goes back up). */
export function isInTrailArea(x: number, z: number): boolean {
  return parkAt(x, z) !== null;
}
