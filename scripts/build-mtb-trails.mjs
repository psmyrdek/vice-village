// Writes src/world/mtbTrails.json: the MTB downhill trails of Gibki Park (Przełęcz Przegibek),
// Elektropark (Góra Żar) and Skrzyczne MTB — see src/world/mtbTrails.ts for how the game reads them. Every line
// is laid over the game's own terrain (mapData.ts bundled with esbuild, as scripts/build-run-routes.mjs
// does), never drawn by hand.
//
// Usage: node scripts/build-mtb-trails.mjs
// Debugging: ORDER=a,b lays only those trails (never kept), DUMP=f.json writes the result even when
// refused, REACH=f.ppm draws what a failing search could reach.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const world = join(root, 'src/world');

async function bundle(contents) {
  const out = await build({ stdin: { contents, resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
globalThis.__VV_ROOT = root;
const M = await bundle("import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'; export * from './src/world/corridors.ts'; export * from './src/world/upperReservoir.ts'; export * from './src/world/summitFootprints.ts';");

/** Longest near-flat stretch (|grade| < 4 % over 10 m) a trail may have (m). */
const MAX_FLAT = 60;
/** Most the ground at the line may rise over 10 m (m): micro-relief the bench fills, never a climb. */
const MAX_RISE = 0.6;
/** Rise a move may show on the ground (its wrinkles; the bench fills them), rise over run. */
const CLIMB_TOL = 0.01;
const ROAD_HALF = 5.5;
const CELL = 5;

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
const head = (p, q) => Math.atan2(-(q[0] - p[0]), -(q[1] - p[1]));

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

const PARKS = [
  {
    id: 'przegibek',
    name: 'Gibki Park',
    boardName: 'GIBKI PARK',
    title: 'Gibki Park • Przełęcz Przegibek',
    corridorId: 'przegibek',
    roadAnchor: [M.PRZEGIBEK_SUMMIT[0], M.PRZEGIBEK_SUMMIT[1]],
    hub: [M.PRZEGIBEK_SUMMIT[0] + 20, M.PRZEGIBEK_SUMMIT[1] - 2],
    spawn: { x: M.PRZEGIBEK_SUMMIT[0] + 11, z: M.PRZEGIBEK_SUMMIT[1] - 2, heading: -Math.PI / 2 },
    boardPos: [M.PRZEGIBEK_SUMMIT[0] + 23, M.PRZEGIBEK_SUMMIT[1] - 15],
    grid: { X0: -3420, X1: -1880, Z0: -8820, Z1: -7940 },
    route: M.PRZEGIBEK_ROUTE,
    chunks: ['-5_-11', '-4_-11', '-3_-11', '-3_-10', '-2_-10', '-4_-12', '-5_-12', '-4_-10', '-5_-10', '-3_-12'],
    pad: { x: M.PRZEGIBEK_SUMMIT[0], z: M.PRZEGIBEK_SUMMIT[1], r: M.SUMMIT_PAD_RADIUS + 6 },
    order: ['maslo', 'agrafki', 'listonosz', 'szus'],
    trails: [
      {
        id: 'szus',
        name: 'Szus do Sołtysa',
        level: 'black',
        kinds: ['table', 'drop'],
        tableH: 1.1,
        start: [-3248, -8213],
        out: [1, 0.1],
        legs: [{ road: 9900, side: -1 }],
        target: -0.21, tol: 0.08, wg: 0.5, steep: -0.36, bermFactor: 1.15, flatCost: 6, sideCost: 3, maxTurn: 1, turnCost: 3, keepOff: 7, roadShy: 1, hScale: 0.5, steepBonus: 0.4, smooth: 20,
        limits: { avg: [-0.3, -0.15], over6: 85 },
      },
      {
        id: 'agrafki',
        name: 'Agrafki Cioci Gieni',
        level: 'black',
        kinds: ['drop', 'rollers'],
        start: [-3253, -8244],
        out: [1, -0.3],
        legs: [{ wp: [-3085, -8256], r: 8, corridor: 32 }, { road: 9965, side: -1 }],
        target: -0.15, tol: 0.06, wg: 0.6, steep: -0.22, bermFactor: 1.3, flatCost: 6, sideCost: 1, maxTurn: 2, turnCost: 0.4, hairpin: 12, keepOff: 7, roadShy: 0.5, hScale: 0.5, steepBonus: 1.2, smooth: 8,
        limits: { avg: [-0.22, -0.11], over6: 80 },
      },
      {
        id: 'listonosz',
        name: 'Skrót Listonosza',
        level: 'red',
        kinds: ['table', 'rollers'],
        start: [-3262, -8262],
        out: [0.3, -1],
        legs: [{ road: 10060, side: -1 }, { road: 9780, side: 1 }],
        target: -0.13, tol: 0.05, wg: 0.6, steep: -0.24, bermFactor: 1.4, flatCost: 6, sideCost: 2, maxTurn: 2, turnCost: 1.5, keepOff: 7, roadShy: 1.5, hScale: 0.5, smooth: 24,
        limits: { avg: [-0.18, -0.09], over6: 80 },
      },
      {
        id: 'maslo',
        name: 'Jak po Maśle',
        level: 'blue',
        kinds: ['table', 'rollers'],
        start: [-3250, -8195],
        out: [1, 0.5],
        legs: [{ road: 9440, side: -1 }],
        target: -0.11, tol: 0.035, wg: 0.6, steep: -0.17, bermFactor: 1.6, flatCost: 6, sideCost: 2, maxTurn: 1, turnCost: 0.5, keepOff: 7, roadShy: 1.5, hScale: 0.5, smooth: 14,
        limits: { avg: [-0.16, -0.08], over6: 75 },
      },
    ],
  },
  {
    id: 'zar',
    name: 'Elektropark',
    boardName: 'ELEKTROPARK',
    title: 'Elektropark • Góra Żar',
    corridorId: 'zar',
    roadAnchor: [3735, -7392],
    hub: [3735, -7380],
    spawn: { x: 3735, z: -7392, heading: Math.PI },
    boardPos: [3716, -7376],
    grid: { X0: 3420, X1: 4220, Z0: -7430, Z1: -6440 },
    route: M.corridorById('zar').route,
    chunks: ['4_-10', '4_-9', '4_-8', '5_-10', '5_-9', '5_-8'],
    pad: { x: 3735, z: -7392, r: 10 },
    extraBlock: (x, z) => {
      // Stay well south of the upper reservoir and clear of funicular / summit scenery
      if (M.signedUpperReservoirDistance(x, z) > -24) return true;
      if (M.isOnSummitScenery(x, z, 12)) return true;
      return false;
    },
    order: ['iskra', 'wolty', 'turbina', 'zwarcie'],
    trails: [
      {
        // Black downhill: direct, steep fall-line descent from the reservoir trailhead down to ul. Górska
        id: 'zwarcie',
        name: 'Zwarcie',
        level: 'black',
        kinds: ['table', 'drop'],
        tableH: 1.1,
        start: [3705, -7368],
        out: [-0.25, 1],
        legs: [{ road: 3800, side: -1, anyDir: true }],
        target: -0.24, tol: 0.08, wg: 0.5, steep: -0.38, bermFactor: 1.15, flatCost: 6, sideCost: 2.5, maxTurn: 1, turnCost: 2.5, keepOff: 8, roadShy: 1, hScale: 0.5, steepBonus: 0.5, smooth: 18,
        limits: { avg: [-0.34, -0.16], over6: 85 },
      },
      {
        // Red technical: tight switchbacks and drops down the steep central face
        id: 'wolty',
        name: 'Wolty',
        level: 'red',
        kinds: ['drop', 'rollers'],
        start: [3725, -7368],
        out: [-0.1, 1],
        legs: [{ wp: [3665, -7040], r: 14, corridor: 42 }, { road: 3900, side: -1 }],
        target: -0.18, tol: 0.06, wg: 0.6, steep: -0.26, bermFactor: 1.35, flatCost: 6, sideCost: 1, maxTurn: 2, turnCost: 0.4, hairpin: 10, keepOff: 8, roadShy: 0.8, hScale: 0.5, steepBonus: 1.0, smooth: 8,
        limits: { avg: [-0.26, -0.12], over6: 80 },
      },
      {
        // Blue flow: sweeping bermed bends and tabletops down the broad central-east slope
        id: 'turbina',
        name: 'Turbina',
        level: 'blue',
        kinds: ['table', 'rollers'],
        start: [3745, -7368],
        out: [0.25, 1],
        legs: [{ wp: [3835, -7000], r: 24 }, { road: 4100, side: -1 }],
        target: -0.15, tol: 0.05, wg: 0.6, steep: -0.24, bermFactor: 1.5, flatCost: 6, sideCost: 2, maxTurn: 1, turnCost: 0.8, keepOff: 8, roadShy: 1.2, hScale: 0.5, smooth: 16,
        limits: { avg: [-0.22, -0.1], over6: 80 },
      },
      {
        // Green flow: wider, gentler traverse across the eastern flank to the upper bend of ul. Górska
        id: 'iskra',
        name: 'Iskra',
        level: 'green',
        kinds: ['rollers', 'table'],
        start: [3765, -7368],
        out: [0.65, 0.75],
        legs: [{ wp: [4010, -7060], r: 30 }, { road: 4900, side: -1 }],
        target: -0.11, tol: 0.04, wg: 0.7, steep: -0.19, bermFactor: 1.5, flatCost: 6, sideCost: 2, maxTurn: 1, turnCost: 0.6, keepOff: 8, roadShy: 1.2, hScale: 0.5, smooth: 18,
        limits: { avg: [-0.18, -0.07], over6: 75 },
      },
    ],
  },
  {
    id: 'skrzyczne',
    name: 'Skrzyczne MTB',
    boardName: 'SKRZYCZNE MTB',
    title: 'Skrzyczne MTB • Dolina Zimnika',
    corridorId: 'skrzyczne',
    roadAnchor: [-10377, 3874],
    hub: [-10410, 3925],
    spawn: { x: -10410, z: 3903, heading: Math.PI },
    boardPos: [-10416, 3925],
    grid: { X0: -10600, X1: -10000, Z0: 3800, Z1: 4500 },
    route: M.corridorById('skrzyczne').route,
    // Measure the exits from the bend at the start of OSM way 98445680,
    // independently of the 18 km approach through Zimnik.
    roadOrigin: [-10705.2, 4629.6],
    chunks: ['-14_4', '-14_5', '-13_4', '-13_5'],
    pad: { x: -10409, z: 3914, r: 10 },
    extraBlock: (x, z) => M.isOnSummitScenery(x, z, 12),
    order: ['maszt', 'malinowa', 'zakosy'],
    trails: [
      {
        id: 'maszt',
        name: 'Pod Masztem',
        level: 'black',
        kinds: ['table', 'drop'],
        tableH: 1.1,
        start: [-10430, 3940],
        out: [-0.3, 1],
        legs: [{ road: 246.15, anyDir: true }],
        target: -0.26, tol: 0.1, wg: 0.3, steep: -0.42, bermFactor: 1.15, flatCost: 6, sideCost: 2, maxTurn: 1, turnCost: 8, keepOff: 10, roadShy: 1, hScale: 0.5, smooth: 36,
        limits: { avg: [-0.34, -0.16], over6: 85 },
      },
      {
        id: 'zakosy',
        name: 'Zakosy',
        level: 'red',
        kinds: ['drop', 'rollers'],
        start: [-10410, 3940],
        out: [0, 1],
        legs: [{ road: 430.15 }],
        target: -0.17, tol: 0.05, wg: 0.7, steep: -0.26, bermFactor: 1.35, flatCost: 6, sideCost: 1, maxTurn: 2, turnCost: 0.4, hairpin: 10, keepOff: 9, roadShy: 0.8, hScale: 0.5, smooth: 10,
        limits: { avg: [-0.26, -0.12], over6: 80 },
      },
      {
        id: 'malinowa',
        name: 'Malinowa',
        level: 'blue',
        kinds: ['table', 'rollers'],
        start: [-10390, 3940],
        out: [0.6, 1],
        legs: [{ wp: [-10245, 4110], r: 24 }, { road: 560.15, anyDir: true }],
        target: -0.13, tol: 0.045, wg: 0.6, steep: -0.21, bermFactor: 1.5, flatCost: 6, sideCost: 2, maxTurn: 1, turnCost: 0.8, keepOff: 9, roadShy: 1.2, hScale: 0.5, smooth: 16,
        limits: { avg: [-0.2, -0.09], over6: 75 },
      },
    ],
  },
];

const allSpecs = PARKS.flatMap((p) => p.trails);
const out = {
  version: 2,
  roadHalf: ROAD_HALF,
  parks: PARKS.map((p) => ({
    id: p.id,
    name: p.name,
    boardName: p.boardName,
    title: p.title,
    roadAnchor: p.roadAnchor,
    hub: p.hub,
    spawn: p.spawn,
    boardPos: p.boardPos,
    corridorId: p.corridorId,
  })),
  trails: [],
  keepOut: [],
};

for (const park of PARKS) {
  const { X0, X1, Z0, Z1 } = park.grid;
  const COLS = Math.round((X1 - X0) / CELL) + 1;
  const ROWS = Math.round((Z1 - Z0) / CELL) + 1;
  const N = COLS * ROWS;
  const cx = (i) => X0 + (i % COLS) * CELL;
  const cz = (i) => Z0 + Math.floor(i / COLS) * CELL;
  const cellAt = (x, z) => Math.round((z - Z0) / CELL) * COLS + Math.round((x - X0) / CELL);

  const H = new Float32Array(N);
  for (let i = 0; i < N; i++) H[i] = M.getTerrainHeight(cx(i), cz(i));
  const SLOPE = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const c = i % COLS;
    const r = Math.floor(i / COLS);
    if (c < 1 || r < 1 || c >= COLS - 1 || r >= ROWS - 1) continue;
    SLOPE[i] = Math.hypot(H[i + 1] - H[i - 1], H[i + COLS] - H[i - COLS]) / (2 * CELL);
  }

  const ROUTE = park.route;
  const routeS = [0];
  for (let i = 1; i < ROUTE.length; i++) routeS.push(routeS[i - 1] + Math.hypot(ROUTE[i][0] - ROUTE[i - 1][0], ROUTE[i][1] - ROUTE[i - 1][1]));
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
      if (d < best) { best = d; bs = routeS[i] + t * Math.sqrt(l2); bi = i; }
    }
    return { d: best, s: bs, i: bi };
  }
  const originS = park.roadOrigin ? nearestRoad(...park.roadOrigin).s : 0;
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

  const blocked = new Uint8Array(N);
  const BUILDINGS = [];
  for (const key of park.chunks) {
    let data = null;
    try { data = JSON.parse(readFileSync(join(root, `public/chunks/c_${key}.json`), 'utf8')); } catch { continue; }
    for (const b of data.buildings ?? []) {
      BUILDINGS.push([b.x, b.z, Math.hypot(b.w, b.d) * 0.5 + 4]);
      const r = Math.hypot(b.w, b.d) * 0.5 + 9;
      for (let i = 0; i < N; i++) if (Math.abs(cx(i) - b.x) < r && Math.abs(cz(i) - b.z) < r && Math.hypot(cx(i) - b.x, cz(i) - b.z) < r) blocked[i] = 1;
    }
  }
  const padD = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    padD[i] = Math.hypot(cx(i) - park.pad.x, cz(i) - park.pad.z) - (park.pad.r - 6);
    if (padD[i] < 6) blocked[i] = 1;
    if (park.extraBlock && park.extraBlock(cx(i), cz(i))) blocked[i] = 1;
  }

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

  let corridor = null;
  function plan(spec, x, z, dir0, gx, gz, gdir, goalR = 0, runIn = false, gTol = 3, fan = 3) {
    const start = cellAt(x, z);
    const goal = cellAt(gx, gz);
    const S = N * ND;
    const g = new Float32Array(S).fill(Infinity);
    const prev = new Int32Array(S).fill(-1);
    const heap = new Heap();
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
      const atGoal = goalR > 0 ? Math.hypot(cx(c) - gx, cz(c) - gz) <= goalR && (!runIn || H[c] >= H[goal] - 0.3) : c === goal;
      if (atGoal && (gdir === null || Math.abs(((d - gdir + ND + ND / 2) % ND) - ND / 2) <= gTol)) {
        found = st;
        break;
      }
      const gc = g[st];
      const col = c % COLS;
      const row = (c / COLS) | 0;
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
        if (!isGoal && trailD[n] < (padD[n] < 40 ? 3 : spec.keepOff)) continue;
        if (corridor && M.pointToSegmentDistance(cx(n), cz(n), corridor[0], corridor[1], corridor[2], corridor[3]) > corridor[4]) continue;
        const L = Math.hypot(dx, dz) * CELL;
        const grade = (H[n] - H[c]) / L;
        if (grade > CLIMB_TOL) continue;
        if (grade < (t !== 0 ? spec.steep * spec.bermFactor : spec.steep)) continue;
        const dev = (grade - spec.target) / spec.tol;
        let cost = L * (1 + spec.wg * dev * dev) + (pin ? spec.hairpin : spec.turnCost * t * t);
        if (grade > -0.04) cost += L * spec.flatCost;
        const side = Math.sqrt(Math.max(0, SLOPE[n] * SLOPE[n] - grade * grade));
        if (side > 0.35) cost += L * spec.sideCost * (side - 0.35);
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
      let closest = Infinity;
      for (let st = 0; st < S; st++) if (g[st] < Infinity) closest = Math.min(closest, Math.hypot(cx((st / ND) | 0) - gx, cz((st / ND) | 0) - gz));
      throw new Error(`${spec.id}: no descent from ${x},${z} to ${gx.toFixed(0)},${gz.toFixed(0)} (closest ${closest.toFixed(0)} m)`);
    }
    const cells = [];
    for (let s = found; s >= 0; s = prev[s]) cells.push((s / ND) | 0);
    cells.reverse();
    return { pts: cells.map((c) => [cx(c), cz(c)]), dir: found % ND };
  }

  function crossingAt(s, fromX, fromZ, side = 0) {
    const r = roadAt(originS + s);
    let nx = -r.dz;
    let nz = r.dx;
    if (side ? side < 0 : (fromX - r.x) * nx + (fromZ - r.z) * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const RUN = ROAD_HALF + 9;
    return { x: r.x, z: r.z, nx, nz, inX: r.x + nx * RUN, inZ: r.z + nz * RUN, outX: r.x - nx * RUN, outZ: r.z - nz * RUN, s };
  }

  const lines = [];
  const wanted = process.env.ORDER ? process.env.ORDER.split(',').filter((id) => park.trails.some((t) => t.id === id)) : park.order;
  for (const spec of wanted.map((id) => park.trails.find((t) => t.id === id))) {
    let [x, z] = spec.start;
    let dir = dirOf(spec.out[0], spec.out[1]);
    const pts = [[x, z]];
    const fixedPts = [0];
    const crossings = [];
    const legs = spec.legs;
    for (let k = 0; k < legs.length; k++) {
      const last = k === legs.length - 1;
      if (legs[k].wp) {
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
      {
        const yIn = M.getTerrainHeight(c.inX, c.inZ);
        const yRoad = M.getTerrainHeight(c.x, c.z);
        const yOut = M.getTerrainHeight(c.outX, c.outZ);
        if (yIn < yRoad - 0.3) throw new Error(`${spec.id}: run-in at road s ${legs[k].road} climbs ${(yRoad - yIn).toFixed(1)} m onto the road (side ${legs[k].side})`);
        if (!last && yOut > yRoad + 0.3) throw new Error(`${spec.id}: run-out at road s ${legs[k].road} climbs ${(yOut - yRoad).toFixed(1)} m off the road`);
      }
      const gdir = legs[k].anyDir ? null : dirOf(-c.nx, -c.nz);
      const LEAD = last ? 8 : 22;
      const lead = !legs[k].anyDir;
      if (lead) {
        const yLead = M.getTerrainHeight(c.inX + c.nx * LEAD, c.inZ + c.nz * LEAD);
        if (yLead < M.getTerrainHeight(c.inX, c.inZ) - 0.3) throw new Error(`${spec.id}: approach to road s ${legs[k].road} climbs`);
      }
      const gx = lead ? c.inX + c.nx * LEAD : c.inX;
      const gz = lead ? c.inZ + c.nz * LEAD : c.inZ;
      const leg = plan(spec, x, z, dir, gx, gz, gdir, last ? 4 : legs[k].r ?? 0, true, lead ? (last ? 2 : 0) : 3, k > 0 && !legs[k - 1].wp ? 1 : 3);
      for (const p of leg.pts.slice(1)) pts.push(p);
      if (lead) {
        fixedPts.push(pts.length - 1);
        pts.push([c.inX, c.inZ]);
      }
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

    const fixed = new Set(fixedPts);
    let line = smooth(pts, spec.smooth, fixed);
    line = resample(line, 2);
    line = line.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100]);
    markTrail(line);
    lines.push({ spec, line, crossings });
  }

  const parkTrails = [];
  for (const { spec, line } of lines) {
    const n = line.length;
    const S = [0];
    for (let i = 1; i < n; i++) S.push(S[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const total = S[n - 1];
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
    const hd = line.map((_, i) => head(line[Math.max(0, i - 2)], line[Math.min(n - 1, i + 2)]));
    const curv = line.map((_, i) => (i === 0 || i === n - 1 ? 0 : wrap(hd[i + 1] - hd[i - 1]) / Math.max(1, S[i + 1] - S[i - 1])));
    const y = line.map(([a, b]) => M.getTerrainHeight(a, b));
    const gradeAt = (k, half) => {
      const a = Math.max(0, k - half);
      const b = Math.min(n - 1, k + half);
      return (y[b] - y[a]) / Math.max(1, S[b] - S[a]);
    };
    const features = [];
    let i = 1;
    while (i < n - 1) {
      if (Math.abs(curv[i]) < 1 / 52 || nearRoad(S[i], 14)) { i++; continue; }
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
    const KIND = spec.kinds;
    const GAP = { table: 170, rollers: 160, drop: 115 };
    let lastAt = { table: -1e9, rollers: -1e9, drop: -1e9 };
    for (let k = 2; k < n - 2; k++) {
      const s = S[k];
      const g = gradeAt(k, 6);
      for (const kind of KIND) {
        if (s - lastAt[kind] < GAP[kind]) continue;
        if (kind === 'table' && straightAt(k, 8) && g < -0.04 && g > -0.26 && clearOf(s, 14)) {
          features.push({ kind: 'table', s: Math.round(s), len: 11, h: spec.tableH ?? 0.9 });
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
    parkTrails.push({ id: spec.id, park: park.id, name: spec.name, level: spec.level, length: Math.round(total), drop: Math.round(y[0] - y[n - 1]), road: road.map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]), features, points: line });
  }
  parkTrails.sort((a, b) => park.trails.findIndex((t) => t.id === a.id) - park.trails.findIndex((t) => t.id === b.id));
  out.trails.push(...parkTrails);
  out.keepOut.push(
    ...BUILDINGS.filter(([bx, bz]) => parkTrails.some((t) => t.points.some(([x, z]) => Math.hypot(x - bx, z - bz) < 60))).map(([x, z, r]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round(r * 10) / 10])
  );
}

// ---------------------------------------------------------------- measure, then keep or refuse
const FILE = join(world, 'mtbTrails.json');
const previous = readFileSync(FILE, 'utf8');
writeFileSync(FILE, JSON.stringify(out));
if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(out));
const T = await bundle("import './scripts/terrain-data-node.mjs'; import { getTerrainHeight } from './src/world/mapData.ts'; import { allTrailStats } from './src/world/trailStats.ts'; export const stats = allTrailStats(getTerrainHeight);");
const problems = [];
console.log('trail      park       level  length  drop   avg %  >6 %  >12 %  >20 %  flat %  longest flat  steepest %  ground rise  fill   berms tables rollers drops');
for (const st of T.stats) {
  const spec = allSpecs.find((t) => t.id === st.id);
  const tr = out.trails.find((t) => t.id === st.id);
  const count = (k) => tr.features.filter((f) => f.kind === k).length;
  console.log(
    `${st.id.padEnd(10)} ${tr.park.padEnd(10)} ${spec.level.padEnd(6)} ${String(st.length).padStart(5)} m ${st.drop.toFixed(0).padStart(4)} m ${st.avgGrade.toFixed(1).padStart(6)} ${st.over6.toFixed(0).padStart(5)} ${st.over12.toFixed(0).padStart(6)} ${st.over20.toFixed(0).padStart(6)} ${st.flat.toFixed(0).padStart(7)} ` +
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
