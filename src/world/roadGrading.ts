/**
 * Graded road beds for every road on the map: the core's OSM streets and every chunk road of the
 * basin, the Przegibek corridor's side streets and the streets on the dam's LiDAR ground (the
 * Przegibek road itself keeps its own bed, przegibekCorridor.ts, and this one meets it).
 *
 * Real roads are built to a designed longitudinal profile, not laid on the ground as it is: the
 * terrain under a road drawn straight on the relief (25 m lattice, 5 m triangles) or on the 5 m
 * LiDAR cell means (kerbs, ditches and garden walls averaged into the road's cells) has bumps,
 * dips and "stairs" every few metres. Here every road gets one:
 *  1. one graph of all ways: vertices shared by ways (OSM junction nodes, 0.5 m) are shared
 *     nodes, a way that ends next to another (thinned or rounded data) is joined to it, and each
 *     stretch between shared vertices is resampled every ~5 m;
 *  2. each node starts at the natural ground; on a road bridge (the deck spans it) the bed runs
 *     straight between the bridge's ends instead of dipping into the channel;
 *  3. heat diffusion over the graph low-passes the heights (a Gaussian of σ 14 / 20 / 27 m by
 *     road class, about a 40 / 60 / 80 m window), so junctions share one height and every way
 *     that meets there bends smoothly into it;
 *  4. fixed heights: the Przegibek carriageway (and the dam crest) where a way meets it, and
 *     level crossings at the natural ground (the rails lie on it); ways side by side (a fork at a
 *     sharp angle, a slip road) are coupled to one height across (at most 5 %);
 *  5. the grade is capped by class (12 / 16 / 22 %) and every change of grade is spread into a
 *     vertical curve of at least the class's radius (400 / 250 / 150 m); at a junction the higher
 *     class holds and the side street bends to it.
 * computeTerrainHeight() then grades the ground to it: level across the carriageway (half width
 * plus 3 m of verge), easing back to the natural ground over a cut / fill slope (1:2 plus 3 m,
 * 4..30 m wide), the nearest point of each way pulling it (so a way stays level across its own
 * bends) and the nearest way by far the most. Everything that stands on the terrain follows: road
 * ribbons, junctions, pavements and street furniture, cars, bikes, the walker, trees and houses.
 * The result is baked into public/terrain/roadGrading.json (scripts/bake-road-grading.mjs); the
 * game computes it at boot only when that file is missing or was baked for other roads.
 *
 * This module has no dependency on mapData: mapData passes it the data and the natural ground.
 */

export interface GradedWay {
  points: ReadonlyArray<readonly number[]>;
  width: number;
  /** The way is a flyover's deck from end to end (FLYOVER_DECKS in mapData.ts): its bed is the deck. */
  deck?: boolean;
  /** That deck's measured bed height at (x, z), on the way's line heading (dx, dz). */
  deckY?: (x: number, z: number, dx: number, dz: number) => number | null;
  /** An expressway: a street beside its embankment or cutting keeps its own height. */
  apart?: boolean;
}

export interface RoadGradingInput {
  ways: GradedWay[];
  /** Terrain without any road bed. */
  natural: (x: number, z: number) => number;
  /** A height the bed must take at (x, z) (another bed, a level crossing), or null. */
  fixedAt: (x: number, z: number) => number | null;
  /** True where a road bridge deck carries the way at (x, z) heading (dx, dz) (unit). */
  onBridge: (x: number, z: number, dx: number, dz: number) => boolean;
  /** True in a lake: no bed there (data that runs a road into the water). */
  wet: (x: number, z: number) => boolean;
  /** Lowest bed height at (x, z) (above the water of the lake it lies by). */
  floor: (x: number, z: number) => number;
  /** 0..1 where the ground must stay open (the spillway under its bridge). */
  open: (x: number, z: number) => number;
  /** The baked bed, if there is one (used when it was baked for this graph). */
  baked?: BakedRoadGrading | null;
}

/** Node spacing along a way (m). */
const SPACING = 5;
/** Low-pass σ (m), grade cap, vertical curve radius and hierarchy tier by road width. */
function classOf(width: number): { cls: number; sigma: number; grade: number; radius: number } {
  if (width >= 8.5) return { cls: 2, sigma: 45, grade: 0.12, radius: 700 };
  if (width >= 6) return { cls: 1, sigma: 28, grade: 0.16, radius: 350 };
  return { cls: 0, sigma: 16, grade: 0.22, radius: 180 };
}
/**
 * Verge (m) the bed stays level across beyond the half width: the shoulders, and enough that the
 * 5 m terrain triangles under the carriageway never reach into the cut / fill slope.
 */
const VERGE = 5;
/** Cut / fill slope: blend width = 3 m + 2 x the height difference, clamped. */
const MIN_BLEND = 4;
const MAX_BLEND = 30;
/** Ground under a bridge stays at least this far under the bed (as the loop beds had it). */
export const UNDER_BRIDGE_DROP = 1.5;
/** Under-bridge ease from each bridge end (m), so abutments stay flush. */
const UNDER_EASE = 14;
const HASH_CELL = 32;
/**
 * Nodes of two ways closer than this (m), or than their carriageways' half widths plus
 * LATERAL_GAP (one 5 m terrain cell diagonal, so two roads sharing a terrain triangle cannot
 * diverge into a cliff that tilts the asphalt into sawtooth waves), are coupled across.
 */
const LATERAL_REACH = 7;
const LATERAL_GAP = 7.5;
const LATERAL_GRADE = 0.05;
/**
 * Past its level verge a road still has the ground to itself this far (m) against a flyover's deck or
 * its approach: with the verge, the reach of the 5 m terrain triangles under the carriageway's edge.
 */
const OWN_GROUND = 2.5;
/** A road this much (m) above or below the expressway or a flyover's approach beside it is not coupled to it. */
const APART_STEP = 3;
const LATERAL_VERGE_SLOPE = 0.12;

interface WayRec {
  /** Node ids along the way and their arc length. */
  nodes: Int32Array;
  s: Float64Array;
  /** Carriageway half width. */
  half: number;
  halfFlat: number;
  /** Hierarchy class (2 = arterial, 1 = local, 0 = minor). */
  cls: number;
  /** Least vertical curve radius of its class (m). */
  radius: number;
  deck: boolean;
  deckY?: GradedWay['deckY'];
  apart: boolean;
}

interface SegRec {
  way: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  sa: number;
  sb: number;
  /** First index into the way's nodes at or before sa. */
  k0: number;
  reach: number;
}

const ways: WayRec[] = [];
const segs: SegRec[] = [];
const hash = new Map<number, number[]>();
const hashKey = (cx: number, cz: number) => cx * 100003 + cz;
let nodeY: Float32Array = new Float32Array(0);
let nodeUnder: Float32Array = new Float32Array(0);
let nodeWet: Uint8Array = new Uint8Array(0);
let openFn: (x: number, z: number) => number = () => 0;
let ready = false;
let bbMinX = Infinity;
let bbMaxX = -Infinity;
let bbMinZ = Infinity;
let bbMaxZ = -Infinity;

/** Stats of the last init (for the debug API). */
export const roadGradingStats = {
  ways: 0,
  nodes: 0,
  ms: 0,
  maxCut: 0,
  maxFill: 0,
  at: [0, 0] as [number, number],
  sig: 0,
  baked: false,
};

/** The bed as baked by scripts/bake-road-grading.mjs (public/terrain/roadGrading.json). */
export interface BakedRoadGrading {
  n: number;
  sig: number;
  /** Node heights in cm, zigzag varint deltas, base64. */
  y: string;
  /** Under-bridge ease 0..255 and wet 0/1 per node, base64. */
  under: string;
  wet: string;
  maxCut: number;
  maxFill: number;
  /** Buildings the cut / fill slopes stay out of: [x, z, w, d, rot] per footprint, in dm / mrad. */
  keep?: number[];
}

// ---- Buildings: the cut / fill slopes stop at their footprints -----------------------------
// A road is graded where it runs; the houses beside it were there first and stand on their own
// ground, so a cut or fill slope never runs under one (it ends at a retaining wall there). Each
// footprint, grown by KEEP_MARGIN, keeps its natural ground; the bed still levels the
// carriageway and its verge (kerb, pavement: the 5 m terrain cells under them stay level), easing in over KEEP_FROM .. KEEP_TO past the edge.
const KEEP_MARGIN = 1;
const KEEP_FADE = 2;
const KEEP_FROM = VERGE;
const KEEP_TO = VERGE + 3;
const KEEP_CELL = 32;
let keepRects: Float64Array = new Float64Array(0); // x, z, cos, sin, half w, half d
let keepPacked: number[] = [];
const keepHash = new Map<number, number[]>();
const keepKey = (gx: number, gz: number) => gx * 100003 + gz;

/** Footprints [x, z, w, d, rot] (local x along (cos rot, sin rot)) the slopes stay out of. */
export function setRoadGradingKeepOut(rects: ReadonlyArray<readonly [number, number, number, number, number]>): void {
  // Only those the bed reaches (a segment hash cell around them)
  const near = rects.filter(([x, z, w, d]) => {
    const r = Math.hypot(w, d) / 2 + KEEP_MARGIN + KEEP_FADE;
    for (let gx = Math.floor((x - r) / HASH_CELL); gx <= Math.floor((x + r) / HASH_CELL); gx++) {
      for (let gz = Math.floor((z - r) / HASH_CELL); gz <= Math.floor((z + r) / HASH_CELL); gz++) if (hash.has(hashKey(gx, gz))) return true;
    }
    return false;
  });
  keepPacked = [];
  for (const [x, z, w, d, rot] of near) keepPacked.push(Math.round(x * 10), Math.round(z * 10), Math.round(w * 10), Math.round(d * 10), Math.round(rot * 1000));
  loadKeep(keepPacked);
}

function loadKeep(packed: ReadonlyArray<number>): void {
  const n = Math.floor(packed.length / 5);
  keepRects = new Float64Array(n * 6);
  keepHash.clear();
  for (let i = 0; i < n; i++) {
    const x = packed[i * 5] / 10;
    const z = packed[i * 5 + 1] / 10;
    const hw = packed[i * 5 + 2] / 20;
    const hd = packed[i * 5 + 3] / 20;
    const rot = packed[i * 5 + 4] / 1000;
    keepRects.set([x, z, Math.cos(rot), Math.sin(rot), hw, hd], i * 6);
    const r = Math.hypot(hw, hd) + KEEP_MARGIN + KEEP_FADE;
    for (let gx = Math.floor((x - r) / KEEP_CELL); gx <= Math.floor((x + r) / KEEP_CELL); gx++) {
      for (let gz = Math.floor((z - r) / KEEP_CELL); gz <= Math.floor((z + r) / KEEP_CELL); gz++) {
        const k = keepKey(gx, gz);
        const l = keepHash.get(k);
        if (l) l.push(i);
        else keepHash.set(k, [i]);
      }
    }
  }
}

/** 1 on a footprint (grown by KEEP_MARGIN), fading to 0 over KEEP_FADE beyond it. */
function keepWeight(x: number, z: number): number {
  const list = keepHash.get(keepKey(Math.floor(x / KEEP_CELL), Math.floor(z / KEEP_CELL)));
  if (!list) return 0;
  let w = 0;
  for (const i of list) {
    const o = i * 6;
    const dx = x - keepRects[o];
    const dz = z - keepRects[o + 1];
    const u = Math.abs(dx * keepRects[o + 2] + dz * keepRects[o + 3]) - keepRects[o + 4] - KEEP_MARGIN;
    const v = Math.abs(-dx * keepRects[o + 3] + dz * keepRects[o + 2]) - keepRects[o + 5] - KEEP_MARGIN;
    const out = Math.hypot(Math.max(0, u), Math.max(0, v));
    if (out >= KEEP_FADE) continue;
    const q = 1 - out / KEEP_FADE;
    w = Math.max(w, q * q * (3 - 2 * q));
    if (w >= 1) return 1;
  }
  return w;
}

function b64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Uint8Array((globalThis as unknown as { Buffer: { from(s: string, e: string): Uint8Array } }).Buffer.from(b64, 'base64'));
}
function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
function unpackBytes(b64: string, n: number): Uint8Array {
  const b = b64ToBytes(b64);
  return b.length === n ? b : new Uint8Array(n);
}
function unpackHeights(b64: string, n: number): Float32Array {
  const b = b64ToBytes(b64);
  const out = new Float32Array(n);
  let p = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = b[p++];
      v += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    const d = v % 2 === 1 ? -(v + 1) / 2 : v / 2;
    prev += d;
    out[i] = prev / 100;
  }
  return out;
}

/** The computed bed, packed for public/terrain/roadGrading.json (scripts/bake-road-grading.mjs). */
export function packRoadGrading(): BakedRoadGrading {
  const n = nodeY.length;
  const bytes: number[] = [];
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const cm = Math.round(nodeY[i] * 100);
    const d = cm - prev;
    prev = cm;
    let v = d < 0 ? -2 * d - 1 : 2 * d;
    while (v >= 0x80) {
      bytes.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    bytes.push(v);
  }
  return {
    n,
    sig: roadGradingStats.sig,
    y: bytesToB64(Uint8Array.from(bytes)),
    under: bytesToB64(Uint8Array.from(nodeUnder, (v) => Math.round(v * 255))),
    wet: bytesToB64(nodeWet),
    maxCut: roadGradingStats.maxCut,
    maxFill: roadGradingStats.maxFill,
    keep: keepPacked,
  };
}

export function initRoadGrading(input: RoadGradingInput): void {
  // Node scripts measuring the ungraded ground (the "before" of a road check) switch it off
  if (ready || (globalThis as { __VV_NO_GRADING?: boolean }).__VV_NO_GRADING) return;
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  openFn = input.open;

  // ---- 1. Graph -------------------------------------------------------------------------
  const nx: number[] = [];
  const nz: number[] = [];
  const nClass: number[] = [];
  const nGrade: number[] = [];
  /** Widest carriageway half width through each node. */
  const nHalf: number[] = [];
  const adj: number[][] = [];
  const addNode = (x: number, z: number, cls: number, grade: number): number => {
    nx.push(x);
    nz.push(z);
    nClass.push(cls);
    nGrade.push(grade);
    nHalf.push(0);
    adj.push([]);
    return nx.length - 1;
  };
  const link = (a: number, b: number) => {
    if (a === b || adj[a].includes(b)) return;
    adj[a].push(b);
    adj[b].push(a);
  };
  // Vertices used more than once (by several ways, or a way crossing itself) become shared nodes
  const vkey = (x: number, z: number) => `${Math.round(x * 2)},${Math.round(z * 2)}`;
  const uses = new Map<string, number>();
  for (const w of input.ways) {
    for (let i = 0; i < w.points.length; i++) {
      const k = vkey(w.points[i][0], w.points[i][1]);
      uses.set(k, (uses.get(k) ?? 0) + (i === 0 || i === w.points.length - 1 ? 2 : 1));
    }
  }
  const shared = new Map<string, number>();
  for (const w of input.ways) {
    const pts = w.points;
    if (pts.length < 2) continue;
    const cls = classOf(w.width);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[cum.length - 1];
    if (total < 1) continue;
    const ids: number[] = [];
    const ss: number[] = [];
    const sharedNode = (i: number): number => {
      const k = vkey(pts[i][0], pts[i][1]);
      let id = shared.get(k);
      if (id === undefined) {
        id = addNode(pts[i][0], pts[i][1], cls.cls, cls.grade);
        shared.set(k, id);
      } else {
        nClass[id] = Math.max(nClass[id], cls.cls);
        nGrade[id] = Math.min(nGrade[id], cls.grade);
      }
      return id;
    };
    const pointAt = (s: number): [number, number] => {
      let i = 0;
      while (i < cum.length - 2 && cum[i + 1] < s) i++;
      const t = (s - cum[i]) / (cum[i + 1] - cum[i] || 1);
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
    };
    // Anchors: the ends and every shared vertex
    const anchors: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      if (i === 0 || i === pts.length - 1 || (uses.get(vkey(pts[i][0], pts[i][1])) ?? 0) > 1) anchors.push(i);
    }
    for (let a = 0; a < anchors.length; a++) {
      const i = anchors[a];
      const id = sharedNode(i);
      if (ids.length && ids[ids.length - 1] === id) continue;
      if (ids.length) link(ids[ids.length - 1], id);
      ids.push(id);
      ss.push(cum[i]);
      if (a === anchors.length - 1) break;
      const s0 = cum[i];
      const s1 = cum[anchors[a + 1]];
      const n = Math.ceil((s1 - s0) / SPACING);
      for (let k = 1; k < n; k++) {
        const s = s0 + ((s1 - s0) * k) / n;
        const [x, z] = pointAt(s);
        const nid = addNode(x, z, cls.cls, cls.grade);
        link(ids[ids.length - 1], nid);
        ids.push(nid);
        ss.push(s);
      }
    }
    if (ids.length < 2) continue;
    for (const id of ids) nHalf[id] = Math.max(nHalf[id], w.width / 2);
    const wi = ways.length;
    ways.push({ nodes: Int32Array.from(ids), s: Float64Array.from(ss), half: w.width / 2, halfFlat: w.width / 2 + VERGE, cls: cls.cls, radius: cls.radius, deck: !!w.deck, deckY: w.deckY, apart: !!w.apart });
    for (let i = 0; i < pts.length - 1; i++) {
      if (cum[i + 1] - cum[i] < 0.01) continue;
      let k0 = 0;
      while (k0 < ss.length - 2 && ss[k0 + 1] <= cum[i]) k0++;
      segs.push({
        way: wi,
        ax: pts[i][0],
        az: pts[i][1],
        bx: pts[i + 1][0],
        bz: pts[i + 1][1],
        sa: cum[i],
        sb: cum[i + 1],
        k0,
        reach: w.width / 2 + VERGE + MAX_BLEND,
      });
    }
  }
  const N = nx.length;

  // Ways that end beside another way without sharing a vertex (thinned, rounded or clipped data)
  // join it at the nearest node, so both share one height there
  {
    const CELL = 16;
    const grid = new Map<number, number[]>();
    for (let i = 0; i < N; i++) {
      const k = hashKey(Math.floor(nx[i] / CELL), Math.floor(nz[i] / CELL));
      let l = grid.get(k);
      if (!l) grid.set(k, (l = []));
      l.push(i);
    }
    for (const w of ways) {
      for (const end of [w.nodes[0], w.nodes[w.nodes.length - 1]]) {
        if (adj[end].length !== 1) continue;
        let best = -1;
        let bestD = 4;
        const cx = Math.floor(nx[end] / CELL);
        const cz = Math.floor(nz[end] / CELL);
        for (let i = -1; i <= 1; i++) {
          for (let j = -1; j <= 1; j++) {
            for (const o of grid.get(hashKey(cx + i, cz + j)) ?? []) {
              if (o === end || adj[end].includes(o)) continue;
              const d = Math.hypot(nx[o] - nx[end], nz[o] - nz[end]);
              if (d < bestD) {
                bestD = d;
                best = o;
              }
            }
          }
        }
        if (best >= 0) link(end, best);
      }
    }
  }

  // A graph signature: a baked bed (public/terrain/roadGrading.json) is used only for this graph
  let sig = N;
  for (let i = 0; i < N; i++) sig = (Math.imul(sig, 31) + Math.round(nx[i] * 2) * 7 + Math.round(nz[i] * 2)) | 0;
  roadGradingStats.sig = sig;
  const baked = input.baked;
  if (baked && baked.n === N && baked.sig === sig) {
    nodeY = unpackHeights(baked.y, N);
    nodeUnder = Float32Array.from(unpackBytes(baked.under, N), (v) => v / 255);
    nodeWet = unpackBytes(baked.wet, N);
    roadGradingStats.maxCut = baked.maxCut;
    roadGradingStats.maxFill = baked.maxFill;
    roadGradingStats.baked = true;
    if (baked.keep) {
      keepPacked = baked.keep;
      loadKeep(baked.keep);
    }
    // The node list for roadGradingNodes() (natural ground and fixed flags are not baked)
    probe = { nx, nz, nat: new Float64Array(N).fill(NaN), fixed: new Uint8Array(N), free: Uint8Array.from(nodeUnder, (v) => (v > 0 ? 1 : 0)), adj };
  } else {
    if (baked) console.warn('roadGrading.json does not match the roads: run node scripts/bake-road-grading.mjs');
    // ---- 2. Natural heights, bridges, fixed heights -----------------------------------------
    const nat = new Float64Array(N);
    const h = new Float64Array(N);
    const fixed = new Uint8Array(N);
    const free = new Uint8Array(N);
    nodeWet = new Uint8Array(N);
    nodeUnder = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      nat[i] = input.natural(nx[i], nz[i]);
      h[i] = Math.max(nat[i], input.floor(nx[i], nz[i]));
      nodeWet[i] = input.wet(nx[i], nz[i]) ? 1 : 0;
      const f = input.fixedAt(nx[i], nz[i]);
      if (f !== null) {
        h[i] = f;
        fixed[i] = 1;
      }
    }
    // Flyovers: the whole way is in the air, and the ground comes up to the deck only where it lands
    // (not at a joint of two decks or where a ramp leaves it)
    const deckEdge = new Set<number>();
    for (const w of ways) {
      if (!w.deck) continue;
      for (let k = 0; k < w.nodes.length; k++) {
        if (k > 0) deckEdge.add(Math.min(w.nodes[k], w.nodes[k - 1]) * N + Math.max(w.nodes[k], w.nodes[k - 1]));
      }
    }
    const lands = (id: number): boolean => adj[id].some((o) => !deckEdge.has(Math.min(id, o) * N + Math.max(id, o)));
    for (const w of ways) {
      if (!w.deck) continue;
      const n = w.nodes.length;
      const len = w.s[n - 1];
      const ease = Math.max(1, Math.min(UNDER_EASE, len / 6));
      const a = lands(w.nodes[0]);
      const b = lands(w.nodes[n - 1]);
      for (let k = 0; k < n; k++) {
        const id = w.nodes[k];
        // Where the surface model has it, the deck stands at its real height, landings too
        const p = w.nodes[Math.max(0, k - 1)];
        const q = w.nodes[Math.min(n - 1, k + 1)];
        const l = Math.hypot(nx[q] - nx[p], nz[q] - nz[p]) || 1;
        const real = fixed[id] ? null : w.deckY?.(nx[id], nz[id], (nx[q] - nx[p]) / l, (nz[q] - nz[p]) / l) ?? null;
        if (real !== null) {
          h[id] = real;
          fixed[id] = 1;
        }
        // The landing keeps the road's own height there
        if (!fixed[id] && !((k === 0 && a) || (k === n - 1 && b))) free[id] = 1;
        const u = Math.min(1, a ? w.s[k] / ease : 1, b ? (len - w.s[k]) / ease : 1);
        nodeUnder[id] = Math.max(nodeUnder[id], u * u * (3 - 2 * u));
      }
    }
    for (const w of ways) {
      if (w.deck) continue;
      const n = w.nodes.length;
      const onB = new Uint8Array(n);
      for (let k = 0; k < n; k++) {
        const a = w.nodes[Math.max(0, k - 1)];
        const b = w.nodes[Math.min(n - 1, k + 1)];
        const dx = nx[b] - nx[a];
        const dz = nz[b] - nz[a];
        const l = Math.hypot(dx, dz) || 1;
        onB[k] = input.onBridge(nx[w.nodes[k]], nz[w.nodes[k]], dx / l, dz / l) ? 1 : 0;
      }
      // Runs of bridge nodes: the ground under them eases away from the deck from each end
      for (let k = 0; k < n; ) {
        if (!onB[k]) {
          k++;
          continue;
        }
        let e = k;
        while (e + 1 < n && onB[e + 1]) e++;
        const sA = w.s[Math.max(0, k - 1)];
        const sB = w.s[Math.min(n - 1, e + 1)];
        // A short deck (an overpass over one street) eases over a fraction of its length
        const ease = Math.max(1, Math.min(UNDER_EASE, (sB - sA) / 6));
        for (let j = k; j <= e; j++) {
          const id = w.nodes[j];
          if (!fixed[id]) free[id] = 1;
          const u = Math.min(1, Math.min(w.s[j] - sA, sB - w.s[j]) / ease);
          nodeUnder[id] = Math.max(nodeUnder[id], u * u * (3 - 2 * u));
        }
        k = e + 1;
      }
    }
    // Ways side by side (a fork at a sharp angle, a slip road, a lane beside a main road): nodes of
    // different stretches closer than their level beds reach are coupled, so the two carriageways
    // lie at one height across (at most LATERAL_GRADE between them) instead of a step the 5 m
    // terrain cells cannot draw. Never a deck and what passes under it, nor a road and the expressway
    // or a flyover's approach on an embankment beside it (APART_STEP up and more): that is a real slope.
    const apart = new Uint8Array(N);
    {
      let front: number[] = [];
      for (const w of ways) {
        if (!w.apart && !w.deck) continue;
        for (const id of w.nodes) {
          apart[id] = 1;
          if (w.deck) front.push(id);
        }
      }
      // About 40 m of the road past each landing
      for (let k = 0; k < 8; k++) {
        const next: number[] = [];
        for (const id of front) {
          for (const o of adj[id]) {
            if (!apart[o]) next.push(o);
            apart[o] = 1;
          }
        }
        front = next;
      }
    }
    const lat: number[][] = Array.from({ length: N }, () => []);
    {
      const CELL = 18;
      const grid = new Map<number, number[]>();
      for (let i = 0; i < N; i++) {
        const k = hashKey(Math.floor(nx[i] / CELL), Math.floor(nz[i] / CELL));
        let l = grid.get(k);
        if (!l) grid.set(k, (l = []));
        l.push(i);
      }
      const near2 = (a: number, b: number) => adj[a].includes(b) || adj[a].some((c) => adj[c].includes(b));
      for (let i = 0; i < N; i++) {
        if (free[i] || nodeUnder[i] > 0) continue;
        const cx = Math.floor(nx[i] / CELL);
        const cz = Math.floor(nz[i] / CELL);
        for (let a = -1; a <= 1; a++) {
          for (let b = -1; b <= 1; b++) {
            for (const j of grid.get(hashKey(cx + a, cz + b)) ?? []) {
              if (j <= i || free[j] || nodeUnder[j] > 0) continue;
              if ((apart[i] || apart[j]) && Math.abs(h[i] - h[j]) > APART_STEP) continue;
              if (Math.hypot(nx[i] - nx[j], nz[i] - nz[j]) > Math.max(LATERAL_REACH, nHalf[i] + nHalf[j] + LATERAL_GAP) || near2(i, j)) continue;
              lat[i].push(j);
              lat[j].push(i);
            }
          }
        }
      }
    }

    // Bridge nodes: harmonic fill from the deck's ends (straight along a chain), SOR Gauss-Seidel
    const freeList: number[] = [];
    for (let i = 0; i < N; i++) if (free[i]) freeList.push(i);
    for (const i of freeList) {
      let sum = 0;
      let cnt = 0;
      for (const j of adj[i]) {
        if (!free[j]) {
          sum += h[j];
          cnt++;
        }
      }
      if (cnt) h[i] = sum / cnt;
    }
    for (let it = 0; it < 600 && freeList.length; it++) {
      let delta = 0;
      for (const i of freeList) {
        if (!adj[i].length) continue;
        let sum = 0;
        for (const j of adj[i]) sum += h[j];
        const next = h[i] + 1.8 * (sum / adj[i].length - h[i]);
        delta = Math.max(delta, Math.abs(next - h[i]));
        h[i] = next;
      }
      if (delta < 0.002) break;
    }

    // ---- 3 & 4. Hierarchical low-pass, grade cap and vertical curves -------------------------
    // Solve top-down by road class (2 = main/arterial, 1 = local, 0 = minor): main roads smooth
    // their own longitudinal profile without being pulled up or down by steep side streets or
    // parallel alleys, then lock their nodes so lower-class streets bend smoothly into them.
    const off = new Int32Array(N + 1);
    for (let i = 0; i < N; i++) off[i + 1] = off[i] + adj[i].length + lat[i].length;
    const nbr = new Int32Array(off[N]);
    const nbrInvL2 = new Float64Array(off[N]);
    const nbrCap = new Float64Array(off[N]);
    for (let i = 0; i < N; i++) {
      let o = off[i];
      for (let n = 0; n < adj[i].length + lat[i].length; n++, o++) {
        const isAdj = n < adj[i].length;
        const j = isAdj ? adj[i][n] : lat[i][n - adj[i].length];
        const l = Math.hypot(nx[i] - nx[j], nz[i] - nz[j]);
        nbr[o] = j;
        nbrInvL2[o] = 1 / Math.max(9, l * l);
        if (isAdj) {
          nbrCap[o] = Math.min(nGrade[i], nGrade[j]) * l;
        } else {
          const gap = Math.max(0, l - nHalf[i] - nHalf[j]);
          nbrCap[o] = gap <= 2.5 ? LATERAL_GRADE * l : LATERAL_GRADE * (l - gap + 2.5) + LATERAL_VERGE_SLOPE * (gap - 2.5);
        }
      }
    }
    const locked = Uint8Array.from(fixed);
    const next = new Float64Array(N);
    const tierIter = [90, 160, 360];
    const tierSigma = [16, 28, 45];

    for (let tier = 2; tier >= 0; tier--) {
      const tierNodes: number[] = [];
      for (let i = 0; i < N; i++) if (nClass[i] === tier && !locked[i]) tierNodes.push(i);
      const tierWays = ways.filter((w) => w.cls === tier);

      // Low-pass: heat diffusion over edges of this tier and into already-locked higher tiers
      const ITER = tierIter[tier];
      const D = (tierSigma[tier] * tierSigma[tier]) / (2 * ITER);
      next.set(h);
      for (let it = 0; it < ITER; it++) {
        for (let k = 0; k < tierNodes.length; k++) {
          const i = tierNodes[k];
          const o0 = off[i];
          const o1 = off[i + 1];
          let wsum = 0;
          let acc = 0;
          const hi = h[i];
          for (let o = o0; o < o1; o++) {
            const j = nbr[o];
            if (nClass[j] < tier) continue;
            const w = D * nbrInvL2[o];
            wsum += w;
            acc += w * (h[j] - hi);
          }
          // Explicit diffusion is stable while the weights sum to at most 1/2
          next[i] = hi + (wsum > 0.5 ? (acc * 0.5) / wsum : acc);
        }
        for (let k = 0; k < tierNodes.length; k++) {
          const i = tierNodes[k];
          h[i] = next[i];
        }
      }
      for (let k = 0; k < tierNodes.length; k++) {
        const i = tierNodes[k];
        h[i] = Math.max(h[i], input.floor(nx[i], nz[i]));
      }

      // Grade cap and vertical curves for this tier (higher tiers and fixed nodes hold)
      const capGrades = (): number => {
        let worst = 0;
        for (let k = 0; k < tierNodes.length; k++) {
          const i = tierNodes[k];
          for (let o = off[i]; o < off[i + 1]; o++) {
            const j = nbr[o];
            if (nClass[j] < tier) continue;
            if (!locked[j] && j < i) continue;
            const d = h[i] - h[j];
            const excess = Math.abs(d) - nbrCap[o];
            if (excess <= 0) continue;
            if (excess > worst) worst = excess;
            const sign = d > 0 ? 1 : -1;
            if (locked[j]) h[i] -= sign * excess;
            else {
              h[i] -= (sign * excess) / 2;
              h[j] += (sign * excess) / 2;
            }
          }
        }
        return worst;
      };
      const roundCurves = (): number => {
        let worst = 0;
        for (const w of tierWays) {
          const ids = w.nodes;
          const ws = w.s;
          const R = w.radius;
          for (let k = 1; k < ids.length - 1; k++) {
            const i = ids[k];
            const a = ids[k - 1];
            const b = ids[k + 1];
            const la = Math.max(1, ws[k] - ws[k - 1]);
            const lb = Math.max(1, ws[k + 1] - ws[k]);
            const g2 = (h[b] - h[i]) / lb - (h[i] - h[a]) / la;
            const kMax = (la + lb) / 2 / R;
            const over = Math.abs(g2) - kMax;
            if (over <= 0) continue;
            const sg = g2 > 0 ? 1 : -1;
            if (!locked[i]) {
              if (over > worst) worst = over;
              const target = (h[b] / lb + h[a] / la - sg * kMax) / (1 / la + 1 / lb);
              h[i] += (target - h[i]) * 0.8;
              continue;
            }
            if (!locked[b] && locked[a]) {
              if (over > worst) worst = over;
              h[b] -= sg * over * lb * 0.8;
            } else if (!locked[a] && locked[b]) {
              if (over > worst) worst = over;
              h[a] -= sg * over * la * 0.8;
            }
          }
        }
        return worst;
      };
      capGrades();
      for (let pass = 0; pass < 160; pass++) {
        const curve = roundCurves();
        const grade = capGrades();
        if (curve < 0.001 && grade < 0.005) break;
      }

      for (let k = 0; k < tierNodes.length; k++) locked[tierNodes[k]] = 1;
    }

    nodeY = Float32Array.from(h);
    probe = { nx, nz, nat, fixed, free, adj };
    let maxCut = 0;
    let maxFill = 0;
    for (let i = 0; i < N; i++) {
      if (free[i] || nodeWet[i] || nodeUnder[i] > 0) continue;
      const d = h[i] - nat[i];
      if (d > maxFill) {
        maxFill = d;
        roadGradingStats.at = [Math.round(nx[i]), Math.round(nz[i])];
      }
      if (-d > maxCut) maxCut = -d;
    }

    roadGradingStats.maxCut = Math.round(maxCut * 100) / 100;
    roadGradingStats.maxFill = Math.round(maxFill * 100) / 100;
    roadGradingStats.baked = false;
  }

  // ---- 5. Spatial hash of the ways' segments -----------------------------------------------
  for (let i = 0; i < segs.length; i++) {
    const sg = segs[i];
    const x0 = Math.min(sg.ax, sg.bx) - sg.reach;
    const x1 = Math.max(sg.ax, sg.bx) + sg.reach;
    const z0 = Math.min(sg.az, sg.bz) - sg.reach;
    const z1 = Math.max(sg.az, sg.bz) + sg.reach;
    bbMinX = Math.min(bbMinX, x0);
    bbMaxX = Math.max(bbMaxX, x1);
    bbMinZ = Math.min(bbMinZ, z0);
    bbMaxZ = Math.max(bbMaxZ, z1);
    for (let cx = Math.floor(x0 / HASH_CELL); cx <= Math.floor(x1 / HASH_CELL); cx++) {
      for (let cz = Math.floor(z0 / HASH_CELL); cz <= Math.floor(z1 / HASH_CELL); cz++) {
        const k = hashKey(cx, cz);
        let l = hash.get(k);
        if (!l) hash.set(k, (l = []));
        l.push(i);
      }
    }
  }
  ready = true;
  roadGradingStats.ways = ways.length;
  roadGradingStats.nodes = N;
  roadGradingStats.ms = typeof performance !== 'undefined' ? Math.round(performance.now() - t0) : 0;
}

/**
 * The bed of the way through (x, z) heading (dx, dz) (unit, either way): on a flyover the height its
 * deck is built at. Null where no way runs there in that direction.
 */
export function gradedBedAlong(x: number, z: number, dx: number, dz: number): number | null {
  let best: number | null = null;
  let bestD = 3;
  for (const n of hash.get(hashKey(Math.floor(x / HASH_CELL), Math.floor(z / HASH_CELL))) ?? []) {
    const sg = segs[n];
    const ex = sg.bx - sg.ax;
    const ez = sg.bz - sg.az;
    const l = Math.hypot(ex, ez) || 1;
    if (Math.abs(ex * dx + ez * dz) / l < 0.9) continue;
    const t = Math.max(0, Math.min(1, ((x - sg.ax) * ex + (z - sg.az) * ez) / (l * l)));
    const d = Math.hypot(x - sg.ax - t * ex, z - sg.az - t * ez);
    if (d >= bestD) continue;
    const w = ways[sg.way];
    const s = sg.sa + (sg.sb - sg.sa) * t;
    let k = sg.k0;
    while (k < w.s.length - 2 && w.s[k + 1] < s) k++;
    const u = Math.max(0, Math.min(1, (s - w.s[k]) / (w.s[k + 1] - w.s[k] || 1)));
    bestD = d;
    best = nodeY[w.nodes[k]] + (nodeY[w.nodes[k + 1]] - nodeY[w.nodes[k]]) * u;
  }
  return best;
}

let probe: { nx: number[]; nz: number[]; nat: Float64Array; fixed: Uint8Array; free: Uint8Array; adj: number[][] } | null = null;

/** Bed nodes within r m of (x, z): position, natural ground, bed, fixed / bridge / wet flags, degree. */
export function roadGradingNodes(x: number, z: number, r = 20): Array<Record<string, number>> {
  const out: Array<Record<string, number>> = [];
  if (!probe) return out;
  const p = probe;
  for (let i = 0; i < p.nx.length; i++) {
    if (Math.abs(p.nx[i] - x) > r || Math.abs(p.nz[i] - z) > r) continue;
    const rd = (v: number) => Math.round(v * 100) / 100;
    out.push({
      i, x: rd(p.nx[i]), z: rd(p.nz[i]), nat: rd(p.nat[i]), bed: rd(nodeY[i]), fixed: p.fixed[i], bridge: p.free[i], wet: nodeWet[i],
      under: rd(nodeUnder[i]), deg: p.adj[i].length,
    });
  }
  return out;
}


/**
 * Graded ground at (x, z) given the natural ground `h` there: the bed of every way within reach
 * pulls it, the nearest by far the most (so where two ways at different heights are equally
 * near, inside a junction, the ground does not step).
 */
const MAX_CAND = 64;
const candWay = new Int32Array(MAX_CAND);
const candSeg = new Int32Array(MAX_CAND);
const candS = new Float64Array(MAX_CAND);
const candT = new Float64Array(MAX_CAND);
const candD2 = new Float64Array(MAX_CAND);

export function applyRoadGrading(x: number, z: number, h: number): number {
  if (!ready || x < bbMinX || x > bbMaxX || z < bbMinZ || z > bbMaxZ) return h;
  const list = hash.get(hashKey(Math.floor(x / HASH_CELL), Math.floor(z / HASH_CELL)));
  if (!list) return h;
  // One candidate per way (its nearest point), so the bed is level across a way where it bends
  // (blending a way's own segments tilted it by their different arc lengths); a second only on
  // another leg of the same way (a hairpin), far along it although near in space
  let nc = 0;
  for (let n = 0; n < list.length; n++) {
    const sg = segs[list[n]];
    const dx = sg.bx - sg.ax;
    const dz = sg.bz - sg.az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - sg.ax) * dx + (z - sg.az) * dz) / l2));
    const px = x - (sg.ax + t * dx);
    const pz = z - (sg.az + t * dz);
    const d2 = px * px + pz * pz;
    if (d2 >= sg.reach * sg.reach) continue;
    const s = sg.sa + (sg.sb - sg.sa) * t;
    let c = 0;
    for (; c < nc; c++) {
      if (candWay[c] !== sg.way) continue;
      if (Math.abs(candS[c] - s) < 30 + 2 * (Math.sqrt(d2) + Math.sqrt(candD2[c]))) break;
    }
    if (c === nc) {
      if (nc === MAX_CAND) continue;
      nc++;
    } else if (candD2[c] <= d2) continue;
    candWay[c] = sg.way;
    candSeg[c] = list[n];
    candS[c] = s;
    candT[c] = t;
    candD2[c] = d2;
  }
  let maxW = 0;
  let sumW = 0;
  let sumY = 0;
  let ng = 0;
  let topCls = -1;
  let topY = 0;
  let onGround = false;
  let minEdge = Infinity;
  for (let c = 0; c < nc; c++) {
    const sg = segs[candSeg[c]];
    const d2 = candD2[c];
    const s = candS[c];
    // Bed height at arc length s along the way
    const w = ways[sg.way];
    let k = sg.k0;
    const last = w.s.length - 2;
    while (k < last && w.s[k + 1] < s) k++;
    const span = w.s[k + 1] - w.s[k] || 1;
    const u = Math.max(0, Math.min(1, (s - w.s[k]) / span));
    const a = w.nodes[k];
    const b = w.nodes[k + 1];
    const wet = nodeWet[a] + (nodeWet[b] - nodeWet[a]) * u;
    if (wet >= 1) continue;
    const y = nodeY[a] + (nodeY[b] - nodeY[a]) * u;
    const d = Math.sqrt(d2);
    minEdge = Math.min(minEdge, d - w.half);
    // On steep cuttings / embankments, widen the flat verge to 7.5 m (> 5 m terrain cell diagonal
    // 7.07 m) so the 5 m terrain triangles under the carriageway never tilt into sawtooth waves
    const dh = Math.abs(y - h);
    const steepT = dh <= 1.5 ? 0 : dh >= 3.0 ? 1 : (dh - 1.5) / 1.5;
    const halfFlat = w.halfFlat + 2.5 * steepT * steepT * (3 - 2 * steepT);
    let f = 1;
    if (d > halfFlat) {
      const blend = Math.max(MIN_BLEND, Math.min(MAX_BLEND, 3 + 2 * dh));
      const q = (d - halfFlat) / blend;
      if (q >= 1) continue;
      f = 1 - q * q * (3 - 2 * q);
    }
    f *= 1 - wet;
    if (f <= 0) continue;
    if (f > maxW) maxW = f;
    // Weighted by the distance from the way's carriageway edge: on a carriageway its own way
    // wins outright (a neighbour's bed reaching over it would tilt it across), and where two
    // carriageways overlap (a junction) they share. Beyond the carriageway edge (on the verge),
    // higher-class roads hold priority so a steep side street on an adjacent bank does not pull
    // a main road's 5 m terrain triangles up into sawtooth wedges.
    const de = Math.max(0, d - w.half);
    const de2 = de * de + 0.1;
    const classW = de > 0.25 && d <= w.halfFlat ? (w.cls === 2 ? 32 : w.cls === 1 ? 4 : 1) : 1;
    const wt = (f * classW) / (de2 * de2);
    // Under a bridge the bed only keeps the ground below the deck: the channel (or the road
    // passing under it) stays as it is
    const under = nodeUnder[a] + (nodeUnder[b] - nodeUnder[a]) * u;
    if (w.deck) {
      const yu = y + (Math.min(h, y - UNDER_BRIDGE_DROP) - y) * under;
      sumW += wt;
      sumY += wt * yu;
      continue;
    }
    const yw = under > 0 ? y + (Math.min(h, y - UNDER_BRIDGE_DROP) - y) * under : y;
    if (d <= w.halfFlat + OWN_GROUND) {
      onGround = true;
      if (w.cls > topCls) {
        topCls = w.cls;
        topY = yw;
      }
    }
    sumW += wt;
    sumY += wt * yw;
    candD2[ng] = wt; // (the candidate lists are done with: reused for the ground roads' weight, height and class)
    candS[ng] = yw;
    candWay[ng++] = w.cls;
  }
  if (onGround) {
    // ... and beside a road of a higher class, a lesser one on an embankment above it
    // (the approach of a street's viaduct over the expressway) ends at a wall, not on its verge
    let groundW = 0;
    let groundY = 0;
    for (let c = 0; c < ng; c++) {
      if (candWay[c] < topCls && candS[c] - topY > APART_STEP) continue;
      groundW += candD2[c];
      groundY += candD2[c] * candS[c];
    }
    if (groundW > 0) {
      sumW = groundW;
      sumY = groundY;
    }
  }
  if (maxW <= 0 || sumW <= 0) return h;
  const o = openFn(x, z);
  if (o >= 1) return h;
  // A building's footprint keeps its own ground (outside the carriageway and its pavement strip)
  let keep = 0;
  if (keepRects.length && minEdge > KEEP_FROM) {
    keep = keepWeight(x, z);
    if (keep > 0 && minEdge < KEEP_TO) {
      const t = (minEdge - KEEP_FROM) / (KEEP_TO - KEEP_FROM);
      keep *= t * t * (3 - 2 * t);
    }
  }
  return h + (sumY / sumW - h) * maxW * (1 - o) * (1 - keep);
}
