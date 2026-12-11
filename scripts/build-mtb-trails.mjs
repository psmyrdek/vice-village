// Writes src/world/mtbTrails.json: the MTB downhill trails from Przełęcz Przegibek (see
// src/world/mtbTrails.ts for how the game reads them). Every line is laid over the game's own
// terrain (mapData.ts bundled with esbuild, as scripts/build-run-routes.mjs does), never drawn
// by hand.
//
// The trails are descents. A line is searched over a 5 m grid of the slope with the heading as
// part of the state (each move may turn only so far: sweeping bends on the flow trail, tight
// switchbacks on the technical one), and its cost rewards going down the fall line at the
// trail's own grade:
//  - every move must go downhill (a move that climbs is not allowed) and no steeper than the
//    trail's limit; a turning move may run steeper (it is the bermed apex of a switchback);
//  - its cost grows with the distance of its grade from the trail's target grade, and a move
//    that is near flat (under 4 % down) costs several times more, so the line only traverses
//    where it has to link two descents;
//  - side slope (a bench cut across a steep face needs fill), turning, nearness to a trail
//    already laid and to the road add to it; buildings, the summit pad and the road are out of
//    bounds except where a trail crosses the road or ends at it, square to the road, through a
//    straight run-in from its uphill verge;
//  - where the slope is steeper than the trail may go, the cheapest line zig-zags across it:
//    the switchbacks come from the search (a leg may be held to a strip down the slope,
//    `corridor`, and the technical trail may turn back on itself in one move, `hairpin`), and
//    their bends get berms below.
// The cells are smoothed into a polyline (2 m spacing; a point only moves where the ground under
// it stays between its neighbours', so smoothing never lifts the line onto a bump) and the built
// features placed from its
// shape: berms on the outside of tight bends, rollers, tabletops and drops on straight stretches,
// and the road crossings (where the dirt stops at the verge).
//
// Then every trail is measured on the surface the game builds from it (src/world/trailStats.ts,
// the same numbers as scripts/trail-report.mjs and __vv.trailStats()), and the script fails,
// leaving the previous file in place, if a trail climbs, has a near-flat stretch longer than
// MAX_FLAT m, or misses its own grade limits.
//
// The trail surface itself (the level bench, its fill slope, the features' heights) is computed
// from this line at load time by src/world/mtbTrails.ts, from the same terrain. Run after a
// change to the terrain or the Przegibek road:
//   node scripts/build-mtb-trails.mjs [--png out.ppm]
// Debugging: ORDER=a,b lays only those trails (never kept: the file needs all four), DUMP=f.json
// writes the result even when refused, REACH=f.ppm draws what a failing search could reach.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const world = join(root, 'src/world');
const pngArg = process.argv.indexOf('--png');
const PNG_OUT = pngArg > 0 ? process.argv[pngArg + 1] : null;

async function bundle(contents) {
  const out = await build({ stdin: { contents, resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
globalThis.__VV_ROOT = root;
const M = await bundle("import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'");

/** Longest near-flat stretch (|grade| < 4 % over 10 m) a trail may have (m). */
const MAX_FLAT = 60;
/** Most the ground at the line may rise over 10 m (m): micro-relief the bench fills, never a climb. */
const MAX_RISE = 0.6;

// ---------------------------------------------------------------- the slope as a grid
// The valley head below the pass: the only ground a rider reaches from the pass without
// climbing (the ridges either side of the pass stand higher than it), down to the valley road
const CELL = 5;
const X0 = -3420;
const X1 = -1880;
const Z0 = -8820;
const Z1 = -7940;
const COLS = Math.round((X1 - X0) / CELL) + 1;
const ROWS = Math.round((Z1 - Z0) / CELL) + 1;
const N = COLS * ROWS;
const cx = (i) => X0 + (i % COLS) * CELL;
const cz = (i) => Z0 + Math.floor(i / COLS) * CELL;
const cellAt = (x, z) => Math.round((z - Z0) / CELL) * COLS + Math.round((x - X0) / CELL);

/** Natural ground: the trail surface never sits below it (see mtbTrails.ts). */
const H = new Float32Array(N);
for (let i = 0; i < N; i++) H[i] = M.getTerrainHeight(cx(i), cz(i));
/** Steepest slope of the ground at each cell (rise over run). */
const SLOPE = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const c = i % COLS;
  const r = Math.floor(i / COLS);
  if (c < 1 || r < 1 || c >= COLS - 1 || r >= ROWS - 1) continue;
  SLOPE[i] = Math.hypot(H[i + 1] - H[i - 1], H[i + COLS] - H[i - COLS]) / (2 * CELL);
}

// The road (the Przegibek route) with its arc length, and the carriageway half width
const ROUTE = M.PRZEGIBEK_ROUTE;
const routeS = [0];
for (let i = 1; i < ROUTE.length; i++) routeS.push(routeS[i - 1] + Math.hypot(ROUTE[i][0] - ROUTE[i - 1][0], ROUTE[i][1] - ROUTE[i - 1][1]));
const ROAD_HALF = 5.5;
function nearestRoad(x, z) {
  let best = Infinity;
  let bs = 0;
  let bi = 0;
  for (let i = 0; i < ROUTE.length - 1; i++) {
    const [ax, az] = ROUTE[i];
    const [bx, bz] = ROUTE[i + 1];
    if (Math.min(ax, bx) > x + 400 || Math.max(ax, bx) < x - 400 || Math.min(az, bz) > z + 400 || Math.max(az, bz) < z - 400) continue;
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
    if (d < best) {
      best = d;
      bs = routeS[i] + t * Math.sqrt(l2);
      bi = i;
    }
  }
  return { d: best, s: bs, i: bi };
}
/** Point on the road at arc length s, with its unit direction (towards the pass). */
function roadAt(s) {
  for (let i = 0; i < ROUTE.length - 1; i++) {
    if (routeS[i + 1] >= s) {
      const l = routeS[i + 1] - routeS[i] || 1;
      const t = (s - routeS[i]) / l;
      const [ax, az] = ROUTE[i];
      const [bx, bz] = ROUTE[i + 1];
      return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, dx: (bx - ax) / l, dz: (bz - az) / l };
    }
  }
  const n = ROUTE.length - 1;
  return { x: ROUTE[n][0], z: ROUTE[n][1], dx: 0, dz: -1 };
}
const roadD = new Float32Array(N);
for (let i = 0; i < N; i++) roadD[i] = nearestRoad(cx(i), cz(i)).d;

// Buildings of the streamed chunks around the slope (with a margin), and the summit pad
const blocked = new Uint8Array(N);
const BUILDINGS = [];
for (const key of ['-5_-11', '-4_-11', '-3_-11', '-3_-10', '-2_-10', '-4_-12', '-5_-12', '-4_-10', '-5_-10', '-3_-12']) {
  let data = null;
  try {
    data = JSON.parse(readFileSync(join(root, `public/chunks/c_${key}.json`), 'utf8'));
  } catch {
    continue;
  }
  for (const b of data.buildings ?? []) {
    BUILDINGS.push([b.x, b.z, Math.hypot(b.w, b.d) * 0.5 + 4]);
    const r = Math.hypot(b.w, b.d) * 0.5 + 9;
    for (let i = 0; i < N; i++) if (Math.abs(cx(i) - b.x) < r && Math.abs(cz(i) - b.z) < r && Math.hypot(cx(i) - b.x, cz(i) - b.z) < r) blocked[i] = 1;
  }
}
const [SX, SZ] = M.PRZEGIBEK_SUMMIT;
const padD = new Float32Array(N);
for (let i = 0; i < N; i++) {
  padD[i] = Math.hypot(cx(i) - SX, cz(i) - SZ) - M.SUMMIT_PAD_RADIUS;
  if (padD[i] < 6) blocked[i] = 1;
}

// ---------------------------------------------------------------- moves
const DIRS = [[1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1], [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1]];
const ND = DIRS.length;
const DIR_ANG = DIRS.map(([a, b]) => Math.atan2(b, a));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const dirOf = (dx, dz) => {
  const a = Math.atan2(dz, dx);
  let best = 0;
  for (let k = 1; k < ND; k++) if (Math.abs(wrap(DIR_ANG[k] - a)) < Math.abs(wrap(DIR_ANG[best] - a))) best = k;
  return best;
};

/** Distance (m) from each cell to the trails already laid (so the next one keeps its own line). */
const trailD = new Float32Array(N).fill(1e9);
function markTrail(pts) {
  for (let i = 0; i < N; i++) {
    const x = cx(i);
    const z = cz(i);
    let best = trailD[i];
    for (let k = 0; k < pts.length - 1; k += 1) {
      const [ax, az] = pts[k];
      const [bx, bz] = pts[k + 1];
      if (Math.abs(ax - x) > 60 || Math.abs(az - z) > 60) continue;
      const d = M.pointToSegmentDistance(x, z, ax, az, bx, bz);
      if (d < best) best = d;
    }
    trailD[i] = best;
  }
}

class Heap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  push(key, val) {
    const k = this.k;
    const v = this.v;
    k.push(key);
    v.push(val);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop() {
    const k = this.k;
    const v = this.v;
    const top = v[0];
    const lk = k.pop();
    const lv = v.pop();
    if (k.length > 0) {
      k[0] = lk;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.k.length;
  }
}

/**
 * Cheapest descent from (x, z) leaving in direction `dir0` to (gx, gz) arriving in a direction
 * within `gTol` steps of `gdir` (or any, when null). Returns the cell centres.
 */
/** [ax, az, bx, bz, half]: the strip the current leg is held to (null: anywhere). */
let corridor = null;
function plan(spec, x, z, dir0, gx, gz, gdir, goalR = 0, runIn = false, gTol = 3, fan = 3) {
  const start = cellAt(x, z);
  const goal = cellAt(gx, gz);
  const S = N * ND;
  const g = new Float32Array(S).fill(Infinity);
  const prev = new Int32Array(S).fill(-1);
  const heap = new Heap();
  // Leaving the start (or a road run-out) the line may bear up to three steps off `dir0`
  for (let t = -fan; t <= fan; t++) {
    const s0 = start * ND + ((dir0 + t + ND) % ND);
    g[s0] = Math.abs(t) * 2;
    heap.push(g[s0], s0);
  }
  const ggx = goal % COLS;
  const ggz = Math.floor(goal / COLS);
  let found = -1;
  while (heap.size) {
    const st = heap.pop();
    const c = (st / ND) | 0;
    const d = st % ND;
    // Within goalR of the goal (before a road's run-in not below it: the straight run-in from
    // there to the verge must not climb)
    const atGoal = goalR > 0 ? Math.hypot(cx(c) - gx, cz(c) - gz) <= goalR && (!runIn || H[c] >= H[goal] - 0.3) : c === goal;
    if (atGoal && (gdir === null || Math.abs(((d - gdir + ND + ND / 2) % ND) - ND / 2) <= gTol)) {
      found = st;
      break;
    }
    const gc = g[st];
    const col = c % COLS;
    const row = (c / COLS) | 0;
    // A switchback's hairpin: the line turns back on itself (up to 135 degrees in one move) on a
    // levelled turn, where the technical trail asks for it (`hairpin`: its cost)
    const span = spec.hairpin ? 6 : spec.maxTurn;
    for (let t = -span; t <= span; t++) {
      const pin = Math.abs(t) > spec.maxTurn;
      const nd = (d + t + ND) % ND;
      const [dx, dz] = DIRS[nd];
      const nc2 = col + dx;
      const nr = row + dz;
      if (nc2 < 1 || nr < 1 || nc2 >= COLS - 1 || nr >= ROWS - 1) continue;
      const n = nr * COLS + nc2;
      const isGoal = n === goal;
      if (!isGoal && (blocked[n] || roadD[n] < ROAD_HALF + 7)) continue;
      // (the starts fan out from the pad's edge a few metres apart: there they may run close)
      if (!isGoal && trailD[n] < (padD[n] < 40 ? 3 : spec.keepOff)) continue;
      // A leg held to a strip down the slope (the technical trail's switchbacks: a strip
      // narrower than the line needs at its grade makes it zig-zag)
      if (corridor && M.pointToSegmentDistance(cx(n), cz(n), corridor[0], corridor[1], corridor[2], corridor[3]) > corridor[4]) continue;
      const L = Math.hypot(dx, dz) * CELL;
      const grade = (H[n] - H[c]) / L;
      // Never up (the ground's own wrinkles up to CLIMB_TOL the bench fills); never steeper than
      // the trail's limit, except a turning move: the bermed apex of a switchback, built up
      if (grade > CLIMB_TOL) continue;
      if (grade < (t !== 0 ? spec.steep * spec.bermFactor : spec.steep)) continue;
      const dev = (grade - spec.target) / spec.tol;
      let cost = L * (1 + spec.wg * dev * dev) + (pin ? spec.hairpin : spec.turnCost * t * t);
      // Near flat: a traverse, allowed only as a short link (MAX_FLAT checks it on the result)
      if (grade > -0.04) cost += L * spec.flatCost;
      // Side slope: a bench across a face steeper than the trail needs fill and a cut
      const side = Math.sqrt(Math.max(0, SLOPE[n] * SLOPE[n] - grade * grade));
      if (side > 0.35) cost += L * spec.sideCost * (side - 0.35);
      // A steep face is what the technical and the downhill lines look for
      if (spec.steepBonus) cost -= L * spec.steepBonus * Math.min(1, Math.max(0, SLOPE[n] - 0.25) / 0.25);
      if (trailD[n] < 40) cost += L * 3 * (1 - trailD[n] / 40);
      if (roadD[n] < 50) cost += L * spec.roadShy * (1 - roadD[n] / 50);
      const ns = n * ND + nd;
      const ng = gc + Math.max(L * 0.2, cost);
      if (ng < g[ns]) {
        g[ns] = ng;
        prev[ns] = st;
        const hx = (nc2 - ggx) * CELL;
        const hz = (nr - ggz) * CELL;
        heap.push(ng + Math.hypot(hx, hz) * spec.hScale, ns);
      }
    }
  }
  if (found < 0) {
    if (process.env.REACH) {
      const R = new Uint8Array(N);
      for (let st = 0; st < S; st++) if (g[st] < Infinity) R[(st / ND) | 0] = 1;
      const img = Buffer.alloc(N * 3);
      for (let i = 0; i < N; i++) {
        const v = Math.max(0, Math.min(255, (H[i] - 100) * 0.7));
        img.set(R[i] ? [255, 0, 255] : roadD[i] < ROAD_HALF ? [90, 90, 90] : blocked[i] ? [200, 60, 60] : trailD[i] < 4 ? [0, 0, 0] : [v * 0.5, v * 0.8, v * 0.5], i * 3);
      }
      writeFileSync(process.env.REACH, Buffer.concat([Buffer.from(`P6 ${COLS} ${ROWS} 255\n`), img]));
    }
    let closest = Infinity;
    for (let st = 0; st < S; st++) if (g[st] < Infinity) closest = Math.min(closest, Math.hypot(cx((st / ND) | 0) - gx, cz((st / ND) | 0) - gz));
    throw new Error(`${spec.id}: no descent from ${x},${z} to ${gx.toFixed(0)},${gz.toFixed(0)} (closest ${closest.toFixed(0)} m)`);
  }
  const cells = [];
  for (let s = found; s >= 0; s = prev[s]) cells.push((s / ND) | 0);
  cells.reverse();
  return { pts: cells.map((c) => [cx(c), cz(c)]), dir: found % ND };
}

// ---------------------------------------------------------------- polyline helpers
const len = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
function resample(pts, step) {
  const out = [[pts[0][0], pts[0][1]]];
  let s = 0;
  let next = step;
  for (let i = 1; i < pts.length; i++) {
    const [x0, z0] = pts[i - 1];
    const [x1, z1] = pts[i];
    const l = Math.hypot(x1 - x0, z1 - z0);
    while (next <= s + l) {
      const t = (next - s) / l;
      out.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t]);
      next += step;
    }
    s += l;
  }
  const last = pts[pts.length - 1];
  const q = out[out.length - 1];
  if (Math.hypot(last[0] - q[0], last[1] - q[1]) > step * 0.3) out.push([last[0], last[1]]);
  else out[out.length - 1] = [last[0], last[1]];
  return out;
}
/**
 * Laplacian smoothing with the ends (and `fixed` indices) held. A point only moves where the
 * ground under it stays between its neighbours' (within CLIMB_TOL): smoothing a corner must not
 * carry the line up onto a bump the search went round.
 */
function smooth(pts, iters, fixed) {
  let p = pts.map((q) => [q[0], q[1]]);
  const gh = (q) => M.getTerrainHeight(q[0], q[1]);
  let h = p.map(gh);
  for (let it = 0; it < iters; it++) {
    const nh = h.slice();
    const n = p.map((q, i) => {
      if (i === 0 || i === p.length - 1 || fixed.has(i)) return q;
      const c = [(p[i - 1][0] + 2 * q[0] + p[i + 1][0]) / 4, (p[i - 1][1] + 2 * q[1] + p[i + 1][1]) / 4];
      const y = gh(c);
      const da = Math.hypot(c[0] - p[i - 1][0], c[1] - p[i - 1][1]);
      const db = Math.hypot(c[0] - p[i + 1][0], c[1] - p[i + 1][1]);
      // Keep it where it was if the move would make the ground climb into it or out of it
      if (y > h[i - 1] + CLIMB_TOL * da + 0.05 && y > h[i] + 0.02) return q;
      if (y < h[i + 1] - CLIMB_TOL * db - 0.05 && y < h[i] - 0.02) return q;
      nh[i] = y;
      return c;
    });
    p = n;
    h = nh;
  }
  return p;
}

// ---------------------------------------------------------------- the trails
/** Rise a move may show on the ground (its wrinkles; the bench fills them), rise over run. */
const CLIMB_TOL = 0.01;
/**
 * Each trail: a start just off the summit pad (and the direction it leaves in), the points it
 * passes (`wp`), the road points it crosses and the one it ends at (`road`: arc length along the
 * Przegibek road, `side` the verge it comes from). Grades are rise over run (negative: down):
 * `target` the grade it seeks, `steep` the steepest it may go straight, `bermFactor` how much
 * steeper a turning move may be; `limits` are what the finished line must meet (share of the
 * length descending over 6 %, average grade band).
 */
const TRAILS = [
  {
    // Downhill: off the pad down the spur east of it and the valley head, steep and direct
    // (sections of 20-40 %), to the valley road below the hamlet
    id: 'szus',
    name: 'Szus do Sołtysa',
    level: 'black',
    start: [-3248, -8213],
    out: [1, 0.1],
    legs: [{ road: 9900, side: -1 }],
    target: -0.21, tol: 0.08, wg: 0.5, steep: -0.36, bermFactor: 1.15, flatCost: 6, sideCost: 3, maxTurn: 1, turnCost: 3, keepOff: 7, roadShy: 1, hScale: 0.5, steepBonus: 0.4, smooth: 20,
    limits: { avg: [-0.3, -0.15], over6: 85 },
  },
  {
    // Technical: switchbacks down the steep face just east of the pad (the first leg is held to
    // a strip down the fall line, so the line has to zig-zag, with hairpins), then tight bends
    // and drops down the valley head to the road
    id: 'agrafki',
    name: 'Agrafki Cioci Gieni',
    level: 'black',
    start: [-3253, -8244],
    out: [1, -0.3],
    legs: [{ wp: [-3085, -8256], r: 8, corridor: 32 }, { road: 9965, side: -1 }],
    target: -0.15, tol: 0.06, wg: 0.6, steep: -0.22, bermFactor: 1.3, flatCost: 6, sideCost: 1, maxTurn: 2, turnCost: 0.4, hairpin: 12, keepOff: 7, roadShy: 0.5, hScale: 0.5, steepBonus: 1.2, smooth: 8,
    limits: { avg: [-0.22, -0.11], over6: 80 },
  },
  {
    // All-mountain: the long way down, north along the pass ridge and high on the north side of
    // the valley under the road's upper loop, across the road's lower hairpin leg (s 10060) and
    // down the slope west of the hamlet to the valley road (its houses leave no descending line
    // further east)
    id: 'listonosz',
    name: 'Skrót Listonosza',
    level: 'red',
    start: [-3262, -8262],
    out: [0.3, -1],
    legs: [{ road: 10060, side: -1 }, { road: 9780, side: 1 }],
    target: -0.13, tol: 0.05, wg: 0.6, steep: -0.24, bermFactor: 1.4, flatCost: 6, sideCost: 2, maxTurn: 2, turnCost: 1.5, keepOff: 7, roadShy: 1.5, hScale: 0.5, smooth: 24,
    limits: { avg: [-0.18, -0.09], over6: 80 },
  },
  {
    // Flow: sweeping bermed bends down the pass massif's flank and the gully, then the stream's
    // south bank to the valley road (laid first: it is the line with the least room)
    id: 'maslo',
    name: 'Jak po Maśle',
    level: 'blue',
    start: [-3250, -8195],
    out: [1, 0.5],
    legs: [{ road: 9440, side: -1 }],
    target: -0.11, tol: 0.035, wg: 0.6, steep: -0.17, bermFactor: 1.6, flatCost: 6, sideCost: 2, maxTurn: 1, turnCost: 0.5, keepOff: 7, roadShy: 1.5, hScale: 0.5, smooth: 14,
    limits: { avg: [-0.16, -0.08], over6: 75 },
  },
];

/** Run-in at a road point: the verge point on each side, 14.5 m out, square to the road. */
function crossingAt(s, fromX, fromZ, side = 0) {
  const r = roadAt(s);
  // Normal to the road, pointing to the side the trail comes from (`side`: +1 / -1 picks it
  // relative to the road's left, 0 the side facing the trail's last point)
  let nx = -r.dz;
  let nz = r.dx;
  if (side ? side < 0 : (fromX - r.x) * nx + (fromZ - r.z) * nz < 0) {
    nx = -nx;
    nz = -nz;
  }
  const RUN = ROAD_HALF + 9;
  return { x: r.x, z: r.z, nx, nz, inX: r.x + nx * RUN, inZ: r.z + nz * RUN, outX: r.x - nx * RUN, outZ: r.z - nz * RUN, s };
}


const out = { version: 2, roadHalf: ROAD_HALF, trails: [] };
const lines = [];
// Laid in this order (each keeps off the ones before): the constrained lines first
const ORDER = process.env.ORDER ? process.env.ORDER.split(',') : ['maslo', 'agrafki', 'listonosz', 'szus'];
for (const spec of ORDER.map((id) => TRAILS.find((t) => t.id === id))) {
  let [x, z] = spec.start;
  let dir = dirOf(spec.out[0], spec.out[1]);
  const pts = [[x, z]];
  const fixedPts = [0];
  const crossings = [];
  const legs = spec.legs;
  for (let k = 0; k < legs.length; k++) {
    const last = k === legs.length - 1;
    if (legs[k].wp) {
      // A point the line passes on its way (any direction)
      const [wx, wz] = legs[k].wp;
      corridor = legs[k].corridor ? [x, z, wx, wz, legs[k].corridor] : null;
      const leg = plan(spec, x, z, dir, wx, wz, null, legs[k].r ?? 30);
      corridor = null;
      for (const p of leg.pts.slice(1)) pts.push(p);
      [x, z] = leg.pts[leg.pts.length - 1];
      dir = leg.dir;
      continue;
    }
    const c = crossingAt(legs[k].road, x, z, legs[k].side);
    // A trail meets the road from its uphill side: the run-in from the verge onto the graded
    // carriageway, and the run-out on the far side, never climb (a climb there becomes a raised
    // bench along the road: the surface is held non-increasing, mtbTrails.ts)
    {
      const yIn = M.getTerrainHeight(c.inX, c.inZ);
      const yRoad = M.getTerrainHeight(c.x, c.z);
      const yOut = M.getTerrainHeight(c.outX, c.outZ);
      if (yIn < yRoad - 0.3) throw new Error(`${spec.id}: run-in at road s ${legs[k].road} climbs ${(yRoad - yIn).toFixed(1)} m onto the road (side ${legs[k].side})`);
      if (!last && yOut > yRoad + 0.3) throw new Error(`${spec.id}: run-out at road s ${legs[k].road} climbs ${(yOut - yRoad).toFixed(1)} m off the road`);
    }
    // Search to the run-in on this side, square to the road. A crossing is reached in the
    // road's normal direction at a point LEAD m out from the run-in (22 m: a rider coming down at
    // speed lines up for the gap between the bollards well before it), an end within two steps
    // (45°) at 8 m; then the approach, the run-in and the gap at the verge are one straight line
    const gdir = legs[k].anyDir ? null : dirOf(-c.nx, -c.nz);
    const LEAD = last ? 8 : 22;
    const lead = !legs[k].anyDir;
    if (lead) {
      const yLead = M.getTerrainHeight(c.inX + c.nx * LEAD, c.inZ + c.nz * LEAD);
      if (yLead < M.getTerrainHeight(c.inX, c.inZ) - 0.3) throw new Error(`${spec.id}: approach to road s ${legs[k].road} climbs`);
    }
    const gx = lead ? c.inX + c.nx * LEAD : c.inX;
    const gz = lead ? c.inZ + c.nz * LEAD : c.inZ;
    // (off a road run-out the line keeps straight on for the first move)
    const leg = plan(spec, x, z, dir, gx, gz, gdir, last ? 4 : legs[k].r ?? 0, true, lead ? (last ? 2 : 0) : 3, k > 0 && !legs[k - 1].wp ? 1 : 3);
    for (const p of leg.pts.slice(1)) pts.push(p);
    if (lead) {
      fixedPts.push(pts.length - 1);
      pts.push([c.inX, c.inZ]);
    }
    // Straight run-in, over the road (a crossing) or onto its verge (the end)
    fixedPts.push(pts.length - 1);
    const vergeIn = [c.x + c.nx * (ROAD_HALF + 1), c.z + c.nz * (ROAD_HALF + 1)];
    pts.push(vergeIn);
    fixedPts.push(pts.length - 1);
    if (last) {
      pts.push([c.x + c.nx * (ROAD_HALF - 1.5), c.z + c.nz * (ROAD_HALF - 1.5)]);
      fixedPts.push(pts.length - 1);
      crossings.push({ s: legs[k].road, kind: 'end' });
      break;
    }
    pts.push([c.x - c.nx * (ROAD_HALF + 1), c.z - c.nz * (ROAD_HALF + 1)]);
    fixedPts.push(pts.length - 1);
    pts.push([c.outX, c.outZ]);
    fixedPts.push(pts.length - 1);
    crossings.push({ s: legs[k].road, kind: 'cross' });
    x = c.outX;
    z = c.outZ;
    dir = dirOf(-c.nx, -c.nz);
  }

  // Smooth the grid line (holding the start and the run-ins): a few passes only on the
  // technical trail, whose switchbacks must stay tight
  const fixed = new Set(fixedPts);
  let line = smooth(pts, spec.smooth, fixed);
  line = resample(line, 2);
  line = line.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]);
  markTrail(line);
  lines.push({ spec, line, crossings });
}

// ---------------------------------------------------------------- features from the shape
const head = (p, q) => Math.atan2(-(q[0] - p[0]), -(q[1] - p[1]));
for (const { spec, line, crossings } of lines) {
  const n = line.length;
  const S = [0];
  for (let i = 1; i < n; i++) S.push(S[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = S[n - 1];
  // Road spans (arc length intervals within the carriageway + 1 m): no dirt there
  const road = [];
  let inRoad = -1;
  for (let i = 0; i < n; i++) {
    const on = nearestRoad(line[i][0], line[i][1]).d < ROAD_HALF + 1.2;
    if (on && inRoad < 0) inRoad = i;
    if ((!on || i === n - 1) && inRoad >= 0) {
      road.push([Math.max(0, S[inRoad] - 1), Math.min(total, S[on ? i : i - 1] + 1)]);
      inRoad = -1;
    }
  }
  const nearRoad = (s, m) => road.some(([a, b]) => s > a - m && s < b + m);
  // Heading at each point (over ±4 m) and the turn per metre (+ = left)
  const hd = line.map((_, i) => head(line[Math.max(0, i - 2)], line[Math.min(n - 1, i + 2)]));
  const curv = line.map((_, i) => (i === 0 || i === n - 1 ? 0 : wrap(hd[i + 1] - hd[i - 1]) / Math.max(1, S[i + 1] - S[i - 1])));
  // Grade along the line (terrain)
  const y = line.map(([a, b]) => M.getTerrainHeight(a, b));
  const gradeAt = (k, half) => {
    const a = Math.max(0, k - half);
    const b = Math.min(n - 1, k + half);
    return (y[b] - y[a]) / Math.max(1, S[b] - S[a]);
  };
  const features = [];
  // Berms: every bend that turns 35 degrees or more at a radius under 45 m, away from the road;
  // built up on its outside, higher the tighter the bend
  let i = 1;
  while (i < n - 1) {
    if (Math.abs(curv[i]) < 1 / 52 || nearRoad(S[i], 14)) {
      i++;
      continue;
    }
    const sign = Math.sign(curv[i]);
    let j = i;
    let turn = 0;
    let peak = 0;
    while (j < n - 1 && Math.sign(curv[j]) === sign && Math.abs(curv[j]) >= 1 / 68) {
      turn += Math.abs(curv[j]) * (S[j + 1] - S[j]);
      peak = Math.max(peak, Math.abs(curv[j]));
      j++;
    }
    if (turn >= (28 * Math.PI) / 180 && !nearRoad(S[j], 14)) {
      // The outside of a left bend is the right-hand side (+1), and the other way round
      features.push({ kind: 'berm', s0: Math.round(S[i] - 4), s1: Math.round(S[j] + 4), side: sign > 0 ? 1 : -1, h: Math.round(Math.min(0.95, 0.38 + peak * 6.5) * 100) / 100 });
    }
    i = j + 1;
  }
  const clearOf = (s, m) =>
    !nearRoad(s, 30) && s > 40 && s < total - 40 &&
    !features.some((f) => (f.kind === 'berm' ? s > f.s0 - m && s < f.s1 + m : Math.abs(s - f.s) < m + f.len));
  const straightAt = (k, half) => {
    for (let q = Math.max(1, k - half); q < Math.min(n - 1, k + half); q++) if (Math.abs(curv[q]) > 1 / 48) return false;
    return true;
  };
  // Built features on straight stretches, spaced out along the trail (one every `gap` m at most):
  //  - tabletop (kicker, table, landing) on the flowing and the fast trails,
  //  - a set of three rollers where the grade is gentle,
  //  - a small drop (a step down off a rock or root shelf) on the technical one, where it is steep
  const KIND = { maslo: ['table', 'rollers'], szus: ['table', 'drop'], listonosz: ['table', 'rollers'], agrafki: ['drop', 'rollers'] }[spec.id];
  const GAP = { table: 170, rollers: 160, drop: 115 };
  let lastAt = { table: -1e9, rollers: -1e9, drop: -1e9 };
  for (let k = 2; k < n - 2; k++) {
    const s = S[k];
    const g = gradeAt(k, 6);
    for (const kind of KIND) {
      if (s - lastAt[kind] < GAP[kind]) continue;
      if (kind === 'table' && straightAt(k, 8) && g < -0.04 && g > -0.26 && clearOf(s, 14)) {
        features.push({ kind: 'table', s: Math.round(s), len: 11, h: spec.id === 'szus' ? 1.1 : 0.9 });
        lastAt.table = s;
        break;
      }
      if (kind === 'rollers' && straightAt(k, 8) && g < 0 && g > -0.14 && clearOf(s, 14)) {
        for (let r = 0; r < 3; r++) features.push({ kind: 'roller', s: Math.round(s - 6 + r * 6), len: 3.4, h: 0.42 });
        lastAt.rollers = s;
        break;
      }
      if (kind === 'drop' && straightAt(k, 5) && g < -0.1 && clearOf(s, 12)) {
        features.push({ kind: 'drop', s: Math.round(s), len: 5, h: 0.55 });
        lastAt.drop = s;
        break;
      }
    }
  }
  features.sort((p, q) => (p.s ?? p.s0) - (q.s ?? q.s0));
  out.trails.push({ id: spec.id, name: spec.name, level: spec.level, length: Math.round(total), drop: Math.round(y[0] - y[n - 1]), road: road.map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]), features, points: line });
}
// The order the game lists them in (the trailhead's arches, the board): as the specs
out.trails.sort((a, b) => TRAILS.findIndex((t) => t.id === a.id) - TRAILS.findIndex((t) => t.id === b.id));

// Buildings within 60 m of a trail: the forest along the trails keeps clear of them
out.keepOut = BUILDINGS.filter(([bx, bz]) => out.trails.some((t) => t.points.some(([x, z]) => Math.hypot(x - bx, z - bz) < 60))).map(([x, z, r]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round(r * 10) / 10]);

// ---------------------------------------------------------------- measure, then keep or refuse
// The surface the game builds from the lines (mtbTrails.ts) is measured by trailStats.ts on the
// file just written; a trail that fails puts the previous file back
const FILE = join(world, 'mtbTrails.json');
const previous = readFileSync(FILE, 'utf8');
writeFileSync(FILE, JSON.stringify(out));
if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(out));
const T = await bundle("import './scripts/terrain-data-node.mjs'; import { getTerrainHeight } from './src/world/mapData.ts'; import { allTrailStats } from './src/world/trailStats.ts'; export const stats = allTrailStats(getTerrainHeight);");
const problems = [];
console.log('trail      level  length  drop   avg %  >6 %  >12 %  >20 %  flat %  longest flat  steepest %  ground rise  fill   berms tables rollers drops');
for (const st of T.stats) {
  const spec = TRAILS.find((t) => t.id === st.id);
  const tr = out.trails.find((t) => t.id === st.id);
  const count = (k) => tr.features.filter((f) => f.kind === k).length;
  console.log(
    `${st.id.padEnd(10)} ${spec.level.padEnd(6)} ${String(st.length).padStart(5)} m ${st.drop.toFixed(0).padStart(4)} m ${st.avgGrade.toFixed(1).padStart(6)} ${st.over6.toFixed(0).padStart(5)} ${st.over12.toFixed(0).padStart(6)} ${st.over20.toFixed(0).padStart(6)} ${st.flat.toFixed(0).padStart(7)} ` +
      `${String(st.longestFlat).padStart(9)} m ${st.steepest.toFixed(0).padStart(11)} ${st.groundMaxRise.toFixed(1).padStart(10)} % ${st.maxFill.toFixed(1).padStart(5)} ${String(count('berm')).padStart(7)} ${String(count('table')).padStart(6)} ${String(count('roller')).padStart(7)} ${String(count('drop')).padStart(5)}`
  );
  if (st.longestFlat > MAX_FLAT) problems.push(`${st.id}: near-flat stretch of ${st.longestFlat} m at ${st.longestFlatAt} m (cap ${MAX_FLAT} m)`);
  if (st.groundMaxRise * 0.1 > MAX_RISE) problems.push(`${st.id}: the ground at the line climbs ${(st.groundMaxRise * 0.1).toFixed(2)} m over 10 m at ${st.groundMaxRiseAt} m`);
  const [lo, hi] = spec.limits.avg;
  if (-st.avgGrade / 100 < lo || -st.avgGrade / 100 > hi) problems.push(`${st.id}: average grade ${st.avgGrade} % outside ${-hi * 100}..${-lo * 100} %`);
  if (st.over6 < spec.limits.over6) problems.push(`${st.id}: only ${st.over6} % of it descends over 6 % (at least ${spec.limits.over6} %)`);
}
if (process.env.ORDER) problems.push('ORDER lays only some of the trails');
if (problems.length) {
  writeFileSync(FILE, previous);
  console.error('\nRefused (the previous mtbTrails.json is kept):\n  ' + problems.join('\n  '));
  process.exitCode = 1;
}

// ---------------------------------------------------------------- optional picture (PPM)
if (PNG_OUT) {
  const sc = 2; // px per cell
  const w = COLS * sc;
  const h = ROWS * sc;
  const img = Buffer.alloc(w * h * 3);
  const set = (px, py, r, g, b) => {
    if (px < 0 || py < 0 || px >= w || py >= h) return;
    const o = (py * w + px) * 3;
    img[o] = r;
    img[o + 1] = g;
    img[o + 2] = b;
  };
  for (let i = 0; i < N; i++) {
    const v = Math.max(0, Math.min(255, (H[i] - 100) * 0.7));
    const contour = Math.floor(H[i] / 10) !== Math.floor(H[Math.min(N - 1, i + 1)] / 10) ? 40 : 0;
    const c = (i % COLS) * sc;
    const r = Math.floor(i / COLS) * sc;
    for (let a = 0; a < sc; a++) for (let b = 0; b < sc; b++) {
      if (roadD[i] < ROAD_HALF) set(c + a, r + b, 90, 90, 90);
      else if (blocked[i]) set(c + a, r + b, 200, 60, 60);
      else set(c + a, r + b, v * 0.5 + contour, v * 0.8, v * 0.5);
    }
  }
  const col = { blue: [40, 90, 255], red: [255, 40, 40], black: [10, 10, 10], green: [40, 200, 40] };
  for (const t of out.trails) {
    const [r, g, b] = col[t.level];
    for (const [x, z] of t.points) set(Math.round(((x - X0) / CELL) * sc), Math.round(((z - Z0) / CELL) * sc), r, g, b);
    for (const f of t.features) {
      const k = Math.round(((f.s ?? f.s0) / t.length) * (t.points.length - 1));
      const [x, z] = t.points[Math.min(t.points.length - 1, k)];
      const c = f.kind === 'table' ? [255, 255, 0] : f.kind === 'berm' ? [255, 140, 0] : [0, 255, 255];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) set(Math.round(((x - X0) / CELL) * sc) + a, Math.round(((z - Z0) / CELL) * sc) + b, ...c);
    }
  }
  writeFileSync(PNG_OUT, Buffer.concat([Buffer.from(`P6 ${w} ${h} 255\n`), img]));
}
