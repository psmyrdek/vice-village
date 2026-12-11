// Writes src/world/mtbTrails.json: the MTB downhill trails from Przełęcz Przegibek (see
// src/world/mtbTrails.ts for how the game reads them). Every line is laid over the game's own
// terrain (mapData.ts bundled with esbuild, as scripts/build-run-routes.mjs does), never drawn
// by hand:
//
//  - a search over a 5 m grid of the slope with the heading as part of the state, so each move
//    may turn only so far (a smooth line, or tight switchbacks on the technical trail);
//  - every move must go downhill within the trail's grade band (no climbs, no cliffs), and costs
//    more the further its grade is from the trail's target grade, the more it turns, and the
//    nearer it runs to a trail already laid; buildings, the summit pad and the road are out of
//    bounds except where a trail crosses the road or ends at it, square to the road, through
//    a straight run-in from the verge;
//  - the cells are then smoothed into a polyline (2 m spacing), checked again against the
//    terrain, and the built features placed from its shape: berms on the outside of tight
//    bends, rollers and tabletops on straight stretches, and the road crossings (where the
//    dirt stops at the verge).
//
// The trail surface itself (the level bench, its fill slope, the features' heights) is computed
// from this line at load time by src/world/mtbTrails.ts, from the same terrain. Run after a
// change to the terrain or the Przegibek road:
//   node scripts/build-mtb-trails.mjs [--png out.ppm]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const world = join(root, 'src/world');
const pngArg = process.argv.indexOf('--png');
const PNG_OUT = pngArg > 0 ? process.argv[pngArg + 1] : null;

const bundled = await build({
  stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'", resolveDir: root, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'error',
});
globalThis.__VV_ROOT = root;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

// ---------------------------------------------------------------- the slope as a grid
const CELL = 5;
const X0 = -3560;
const X1 = -1640;
const Z0 = -8960;
const Z1 = -7760;
const COLS = Math.round((X1 - X0) / CELL) + 1;
const ROWS = Math.round((Z1 - Z0) / CELL) + 1;
const N = COLS * ROWS;
const cx = (i) => X0 + (i % COLS) * CELL;
const cz = (i) => Z0 + Math.floor(i / COLS) * CELL;
const cellAt = (x, z) => Math.round((z - Z0) / CELL) * COLS + Math.round((x - X0) / CELL);

/** Natural ground: the trail surface never sits below it (see mtbTrails.ts). */
const H = new Float32Array(N);
for (let i = 0; i < N; i++) H[i] = M.getTerrainHeight(cx(i), cz(i));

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
for (let i = 0; i < N; i++) if (Math.hypot(cx(i) - SX, cz(i) - SZ) < M.SUMMIT_PAD_RADIUS + 6) blocked[i] = 1;

// ---------------------------------------------------------------- moves
const DIRS = [[1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1], [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1]];
const ND = DIRS.length;
const DIR_ANG = DIRS.map(([a, b]) => Math.atan2(b, a));
const dirOf = (dx, dz) => {
  const a = Math.atan2(dz, dx);
  let best = 0;
  for (let k = 1; k < ND; k++) if (Math.abs(wrap(DIR_ANG[k] - a)) < Math.abs(wrap(DIR_ANG[best] - a))) best = k;
  return best;
};
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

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
 * Cheapest line from (x, z) leaving in direction `dir0` to (gx, gz) arriving in a direction within
 * one step of `gdir` (or any, when null). Returns the cell centres.
 */
function plan(spec, x, z, dir0, gx, gz, gdir, goalR = 0, runIn = false, gTol = 3) {
  const start = cellAt(x, z);
  const goal = cellAt(gx, gz);
  const S = N * ND;
  const g = new Float32Array(S).fill(Infinity);
  const prev = new Int32Array(S).fill(-1);
  const heap = new Heap();
  // Leaving the start (or a road run-out) the line may bear up to three steps off `dir0`
  for (let t = -3; t <= 3; t++) {
    const s0 = start * ND + ((dir0 + t + ND) % ND);
    g[s0] = Math.abs(t) * 2;
    heap.push(g[s0], s0);
  }
  const ggx = goal % COLS;
  const ggz = Math.floor(goal / COLS);
  const hScale = 0.9;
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
    for (let t = -spec.maxTurn; t <= spec.maxTurn; t++) {
      const nd = (d + t + ND) % ND;
      const [dx, dz] = DIRS[nd];
      const nc2 = col + dx;
      const nr = row + dz;
      if (nc2 < 1 || nr < 1 || nc2 >= COLS - 1 || nr >= ROWS - 1) continue;
      const n = nr * COLS + nc2;
      if (n !== goal && (blocked[n] || roadD[n] < ROAD_HALF + 7)) continue;
      if (trailD[n] < spec.keepOff && n !== goal) continue;
      const L = Math.hypot(dx, dz) * CELL;
      const grade = (H[n] - H[c]) / L;
      // A turning move may pass the fall line steeper than the band: the bend is a built berm
      // (the surface through it is levelled up, see mtbTrails.ts), at a price
      const gLow = t !== 0 ? spec.gMin * spec.bermFactor : spec.gMin;
      if (grade > spec.gMax || grade < gLow) continue;
      const dev = (grade - spec.target) / spec.tol;
      let cost = L * (1 + spec.wg * dev * dev) + spec.turnCost * t * t;
      if (grade < spec.gMin) cost += L * 6;
      if (trailD[n] < 45) cost += L * 4 * (1 - trailD[n] / 45);
      if (roadD[n] < 60) cost += L * spec.roadShy * (1 - roadD[n] / 60) * 2;
      if (spec.steepBonus) {
        const sl = Math.hypot(H[n + 1] - H[n - 1], H[n + COLS] - H[n - COLS]) / (2 * CELL);
        cost += L * spec.steepBonus * Math.max(0, 1 - sl / 0.4);
      }
      const ns = n * ND + nd;
      const ng = gc + cost;
      if (ng < g[ns]) {
        g[ns] = ng;
        prev[ns] = st;
        const hx = (nc2 - ggx) * CELL;
        const hz = (nr - ggz) * CELL;
        heap.push(ng + Math.hypot(hx, hz) * hScale, ns);
      }
    }
  }
  if (found < 0) {
    let closest = Infinity;
    for (let st = 0; st < S; st++) if (g[st] < Infinity) closest = Math.min(closest, Math.hypot(cx((st / ND) | 0) - gx, cz((st / ND) | 0) - gz));
    throw new Error(`${spec.id}: no line from ${x},${z} to ${gx.toFixed(0)},${gz.toFixed(0)} (closest ${closest.toFixed(0)} m)`);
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
/** Laplacian smoothing with the ends (and `fixed` indices) held. */
function smooth(pts, iters, fixed) {
  let p = pts.map((q) => [q[0], q[1]]);
  for (let it = 0; it < iters; it++) {
    const n = p.map((q, i) => {
      if (i === 0 || i === p.length - 1 || fixed.has(i)) return q;
      return [(p[i - 1][0] + 2 * q[0] + p[i + 1][0]) / 4, (p[i - 1][1] + 2 * q[1] + p[i + 1][1]) / 4];
    });
    p = n;
  }
  return p;
}

/**
 * Adds natural bike-park S-bends / flow curves along the smoothed downhill line, fading
 * cleanly to zero at the start, finish, road crossings, and any building or road margin.
 */
function swirl(pts, cfg, existingLines) {
  if (!cfg) return pts;
  const n = pts.length;
  const S = [0];
  for (let i = 1; i < n; i++) S.push(S[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = S[n - 1];
  const nearRoadAt = pts.map(([x, z]) => nearestRoad(x, z).d < ROAD_HALF + 12);
  const safePoint = (x, z) => {
    if (Math.hypot(x - SX, z - SZ) < M.SUMMIT_PAD_RADIUS + 8) return false;
    if (nearestRoad(x, z).d < ROAD_HALF + 9) return false;
    for (const [bx, bz, br] of BUILDINGS) if (Math.hypot(x - bx, z - bz) < br + 5) return false;
    for (const other of existingLines) {
      for (let k = 0; k < other.length; k += 2) {
        const dx = x - other[k][0];
        const dz = z - other[k][1];
        if (dx * dx + dz * dz < 11 * 11) return false;
      }
    }
    return true;
  };
  const smooth01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  // Compute desired lateral offset per vertex, then attenuate smoothly where obstacles are near
  const offs = new Float32Array(n);
  const norms = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 3)];
    const b = pts[Math.min(n - 1, i + 3)];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    return [-dz / l, dx / l];
  });
  let prevH = M.getTerrainHeight(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const s = S[i];
    let env = smooth01((s - 45) / 35) * smooth01((total - s - 28) / 30);
    // Fade out near road crossings so run-ins stay straight & square to the road
    let dRoad = 1e9;
    for (let j = Math.max(0, i - 18); j <= Math.min(n - 1, i + 18); j++) {
      if (nearRoadAt[j]) dRoad = Math.min(dRoad, Math.abs(S[j] - s));
    }
    if (dRoad < 34) env *= smooth01((dRoad - 10) / 24);
    if (env <= 0) {
      prevH = Math.min(prevH, M.getTerrainHeight(pts[i][0], pts[i][1]));
      continue;
    }
    const [nx, nz] = norms[i];
    // Attenuate lateral swing on steep side-slopes so swirls stay flowing downhill (no uphill walls)
    const sideSlope =
      Math.abs(
        M.getTerrainHeight(pts[i][0] + nx * 10, pts[i][1] + nz * 10) -
          M.getTerrainHeight(pts[i][0] - nx * 10, pts[i][1] - nz * 10)
      ) / 20;
    const slopeScale = 1 / (1 + sideSlope * 4.5);
    const w1 = Math.sin((2 * Math.PI * s) / cfg.wave + cfg.phase);
    const w2 = Math.sin((2 * Math.PI * s) / cfg.wave2 + cfg.phase * 1.7);
    let target = env * slopeScale * (cfg.amp * w1 + cfg.amp2 * w2);
    // Step down amplitude if shifted point would touch a building, road, or climb uphill
    let chosen = 0;
    let chosenH = M.getTerrainHeight(pts[i][0], pts[i][1]);
    for (let scale = 1; scale >= 0; scale -= 0.1) {
      const o = target * scale;
      const sx = pts[i][0] + nx * o;
      const sz = pts[i][1] + nz * o;
      const sh = M.getTerrainHeight(sx, sz);
      if (safePoint(sx, sz) && sh <= prevH + 0.02) {
        chosen = o;
        chosenH = sh;
        break;
      }
    }
    offs[i] = chosen;
    prevH = Math.min(prevH, chosenH);
  }
  // Smooth the offset array so amplitude transitions around obstacles are silky
  for (let it = 0; it < 6; it++) {
    const next = new Float32Array(n);
    for (let i = 1; i < n - 1; i++) next[i] = (offs[i - 1] + 2 * offs[i] + offs[i + 1]) * 0.25;
    offs.set(next);
  }
  return pts.map(([x, z], i) => [x + norms[i][0] * offs[i], z + norms[i][1] * offs[i]]);
}

// ---------------------------------------------------------------- the trails
/**
 * Each trail: a start just off the summit pad (and the direction it leaves in), the road points
 * it crosses (`via`, arc length along the Przegibek road) and the one it ends at (`end`).
 * Grade band and target are rise over run (negative: downhill).
 */
const TRAILS = [
  {
    // Blue: long sweeping traverse over the southern slope, the gentlest grade, tabletops. The
    // real (NMT) slope below its start is steeper than the old EU-DEM one: the band reaches -20 %
    // and it may pass the trails laid before it closer (4 m)
    id: 'maslo',
    name: 'Jak po Maśle',
    level: 'blue',
    start: [-3250, -8196],
    out: [1, 0.35],
    legs: [{ road: 9195, side: -1 }],
    gMin: -0.2, gMax: 0.015, target: -0.085, tol: 0.035, wg: 0.6, maxTurn: 2, turnCost: 3, keepOff: 4, roadShy: 3, smooth: 30, bermFactor: 1.8,
    swirl: { amp: 14, wave: 125, amp2: 4, wave2: 68, phase: 0.4 },
  },
  {
    // Black: across to the top of the steep face over the valley road (within 80 m of it), then
    // tight switchbacks
    id: 'agrafki',
    name: 'Agrafki Cioci Gieni',
    level: 'black',
    start: [-3248, -8213],
    out: [1, 0],
    legs: [{ wp: [-2330, -8085], r: 80 }, { road: 9330, side: -1 }],
    gMin: -0.2, gMax: 0.015, target: -0.13, tol: 0.05, wg: 0.5, maxTurn: 2, turnCost: 0.2, keepOff: 6, roadShy: 1.5, steepBonus: 1.5, smooth: 8, bermFactor: 2.5,
    swirl: { amp: 16, wave: 95, amp2: 4.5, wave2: 54, phase: 1.9 },
  },
  {
    // Red: straight down the fall line, the steepest grade, the biggest tabletops
    id: 'szus',
    name: 'Szus do Sołtysa',
    level: 'red',
    start: [-3250, -8230],
    out: [1, -0.3],
    legs: [{ road: 9420, side: -1 }],
    gMin: -0.32, gMax: 0.015, target: -0.2, tol: 0.06, wg: 0.4, maxTurn: 1, turnCost: 10, keepOff: 6, roadShy: 1.5, smooth: 30, bermFactor: 1,
    swirl: { amp: 14, wave: 135, amp2: 4, wave2: 75, phase: 3.1 },
  },
  {
    // Red: cuts the hairpins of the road. On the real (NMT) relief the road's upper loop is cut
    // into the hillside with its downhill side facing the summit (the hollow below the pass), so
    // a crossing there would climb onto the road and up its cutting on the far side. The line
    // instead runs down the valley between the upper hairpin legs and crosses the lower legs,
    // each from its uphill side: over the road at the hairpin below the valley, over it again on
    // the next leg down, and out onto the road further down
    id: 'listonosz',
    name: 'Skrót Listonosza',
    level: 'red',
    start: [-3256, -8250],
    out: [0.35, -1],
    legs: [{ wp: [-3045, -8385], r: 25 }, { road: 10060, side: -1 }, { road: 9800, side: 1 }, { road: 9550, side: -1 }],
    gMin: -0.25, gMax: 0.015, target: -0.11, tol: 0.045, wg: 0.5, maxTurn: 2, turnCost: 1.5, keepOff: 6, roadShy: 1.0, smooth: 30, bermFactor: 1.6,
    swirl: { amp: 12, wave: 105, amp2: 3.5, wave2: 58, phase: 5.0 },
  },
];

/** Run-in at a road point: the verge point on each side, 12 m out, square to the road. */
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

const out = { version: 1, roadHalf: ROAD_HALF, trails: [] };
const lines = [];
// Laid in this order (each keeps off the ones before): the constrained lines first
const ORDER = ['listonosz', 'szus', 'agrafki', 'maslo'];
for (const spec of ORDER.map((id) => TRAILS.find((t) => t.id === id))) {
  let [x, z] = spec.start;
  let dir = dirOf(spec.out[0], spec.out[1]);
  const pts = [[x, z]];
  const fixedPts = [];
  const crossings = [];
  const legs = spec.legs;
  for (let k = 0; k < legs.length; k++) {
    const last = k === legs.length - 1;
    if (legs[k].wp) {
      // A point the line passes on its way (any direction)
      const [wx, wz] = legs[k].wp;
      const leg = plan(spec, x, z, dir, wx, wz, null, legs[k].r ?? 30);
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
    // Search to the run-in on this side: square to the road where the line crosses it, from any
    // direction where it ends there (the run-in then turns it onto the verge)
    const gdir = last || legs[k].anyDir ? null : dirOf(-c.nx, -c.nz);
    // A crossing is reached nearly square to the road (within one step, 22°) at a point LEAD m
    // out from the run-in, then runs straight in: the approach, the run-in and the gap between
    // the bollards at the verge are one straight line a rider holds
    const LEAD = 8;
    const lead = !last && !legs[k].anyDir;
    if (lead) {
      const yLead = M.getTerrainHeight(c.inX + c.nx * LEAD, c.inZ + c.nz * LEAD);
      if (yLead < M.getTerrainHeight(c.inX, c.inZ) - 0.3) throw new Error(`${spec.id}: approach to road s ${legs[k].road} climbs`);
    }
    const gx = lead ? c.inX + c.nx * LEAD : c.inX;
    const gz = lead ? c.inZ + c.nz * LEAD : c.inZ;
    const leg = plan(spec, x, z, dir, gx, gz, gdir, last ? 4 : legs[k].r ?? 0, true, lead ? 1 : 3);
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

  // Smooth the grid line (holding the run-ins), then mark it for subsequent trail planning
  const fixed = new Set(fixedPts);
  let line = smooth(pts, spec.smooth, fixed);
  line = resample(line, 2);
  markTrail(line);
  lines.push({ spec, line, crossings });
}

// Now add natural flow S-bends to every planned trail, keeping clear of each other, buildings & road
const swirled = [];
for (const entry of lines) {
  let line = swirl(entry.line, entry.spec.swirl, swirled);
  line = resample(line, 2);
  line = smooth(line, 4, new Set([0, line.length - 1]));
  line = resample(line, 2);
  line = line.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]);
  entry.line = line;
  swirled.push(line);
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
  const KIND = { maslo: ['table', 'rollers'], szus: ['table', 'rollers'], listonosz: ['table', 'rollers'], agrafki: ['drop', 'rollers'] }[spec.id];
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
  // Report
  let minG = 0;
  let maxG = -1;
  let climb = 0;
  for (let k = 5; k < n; k += 5) {
    const gr = (y[k] - y[k - 5]) / (S[k] - S[k - 5]);
    minG = Math.min(minG, gr);
    maxG = Math.max(maxG, gr);
    if (y[k] > y[k - 5]) climb += y[k] - y[k - 5];
  }
  console.log(
    `${spec.id.padEnd(10)} ${spec.level.padEnd(5)} ${(total / 1000).toFixed(2)} km  drop ${(y[0] - y[n - 1]).toFixed(0)} m  grade ${(minG * 100).toFixed(0)}..${(maxG * 100).toFixed(0)} %  climb ${climb.toFixed(1)} m  ` +
      `berms ${features.filter((f) => f.kind === 'berm').length} tables ${features.filter((f) => f.kind === 'table').length} rollers ${features.filter((f) => f.kind === 'roller').length} drops ${features.filter((f) => f.kind === 'drop').length} road ${road.length}`
  );
  out.trails.push({ id: spec.id, name: spec.name, level: spec.level, length: Math.round(total), drop: Math.round(y[0] - y[n - 1]), road: road.map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]), features, points: line });
}

// Buildings within 60 m of a trail: the forest along the trails keeps clear of them
out.keepOut = BUILDINGS.filter(([bx, bz]) => out.trails.some((t) => t.points.some(([x, z]) => Math.hypot(x - bx, z - bz) < 60))).map(([x, z, r]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round(r * 10) / 10]);
writeFileSync(join(world, 'mtbTrails.json'), JSON.stringify(out));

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
