import { buildPolygonDistanceGrid, samplePolyDistGrid, SHORE_DIST_CLAMP } from './shoreDistance';
import lakeBasinMeta from './lakeBasinMeta.json';
import przegibekData from './przegibekElevation.json';
import { damNmtWeight, spillwayOpenWeight } from './tresnaNmt';

/**
 * The Przegibek corridor: the one playable road outside the Jezioro Żywieckie basin rectangle.
 * It runs from Zapora w Tresnej along DW 948 (Soła valley, Jezioro Międzybrodzkie) and up
 * ul. Bielska to Przełęcz Przegibek, and ends at the pass.
 *
 * Data comes from scripts/fetch-basin-osm.mjs (route polyline, Jezioro Międzybrodzkie) and
 * scripts/fetch-basin-elevation.mjs (25 m corridor DEM, smoothed route height profile, lower
 * lake level). This module has no dependency on mapData so mapData and elevation can use it.
 *
 * Road bed: a mountain road draped over a 25 m DEM would lean sideways across the slope and
 * step at every DEM cell. Instead the terrain itself is graded around the route: within
 * FLAT_HALF of the centreline it is exactly the route profile height (level across the
 * carriageway, smooth along it), then it eases back to the natural ground over BLEND metres
 * (cuttings on the uphill side, embankments on the downhill side). Roads, cars, trees and
 * buildings all read the same terrain, so they agree with the graded surface automatically.
 */

interface PrzegibekMeta {
  route: number[][];
  summit: number[];
  lowerLakePolygon: number[][];
}

interface CorridorDem {
  minX: number;
  minZ: number;
  cell: number;
  cols: number;
  rows: number;
  runs: Array<[number, number, number[], number[]]>;
}

const META = (lakeBasinMeta as unknown as { przegibek: PrzegibekMeta }).przegibek;
const DATA = przegibekData as unknown as {
  lowerLakeLevel: number;
  corridor: CorridorDem;
  profile: { step: number; length: number; heights: number[] };
};

export const PRZEGIBEK_ROUTE: Array<[number, number]> = META.route.map((p): [number, number] => [p[0], p[1]]);
export const PRZEGIBEK_SUMMIT: [number, number] = [META.summit[0], META.summit[1]];
/** Jezioro Międzybrodzkie outline (closed ring, world x/z). */
export const LOWER_LAKE_POLYGON: Array<[number, number]> = META.lowerLakePolygon.map(
  (p): [number, number] => [p[0], p[1]]
);
/** Jezioro Międzybrodzkie water level, metres relative to Jezioro Żywieckie (negative: lower). */
export const LOWER_LAKE_LEVEL: number = DATA.lowerLakeLevel;

/** Max distance (m) from the route centreline the player may go outside the basin rectangle. */
export const CORRIDOR_HALF_WIDTH = 150;
/** Radius (m) of the level, paved turnaround at the pass. */
export const SUMMIT_PAD_RADIUS = 17;

// ---------------------------------------------------------------------------------------------
// 25 m corridor DEM, blended over the coarse basin DEM (see elevation.ts)
// ---------------------------------------------------------------------------------------------

const C = DATA.corridor;
const corridorW = new Float32Array(C.cols * C.rows);
const corridorWH = new Float32Array(C.cols * C.rows);
for (const [r, c0, hs, ws] of C.runs) {
  for (let k = 0; k < hs.length; k++) {
    const i = r * C.cols + c0 + k;
    corridorW[i] = ws[k];
    corridorWH[i] = ws[k] * hs[k];
  }
}

/**
 * Blends the fine corridor DEM into `base` (the coarse basin DEM height at x, z). Weights fade to
 * zero at the corridor's outer edge, so interpolating weight and weight*height separately stays
 * continuous even where grid points are missing.
 */
export function blendCorridorDem(x: number, z: number, base: number): number {
  const gx = (x - C.minX) / C.cell;
  const gz = (z - C.minZ) / C.cell;
  if (gx < 0 || gz < 0 || gx >= C.cols - 1 || gz >= C.rows - 1) return base;
  const c = gx | 0;
  const r = gz | 0;
  const tx = gx - c;
  const tz = gz - r;
  const i = r * C.cols + c;
  const j = i + C.cols;
  const w =
    (corridorW[i] * (1 - tx) + corridorW[i + 1] * tx) * (1 - tz) +
    (corridorW[j] * (1 - tx) + corridorW[j + 1] * tx) * tz;
  if (w <= 0) return base;
  const wh =
    (corridorWH[i] * (1 - tx) + corridorWH[i + 1] * tx) * (1 - tz) +
    (corridorWH[j] * (1 - tx) + corridorWH[j + 1] * tx) * tz;
  return base * (1 - w) + wh;
}

// ---------------------------------------------------------------------------------------------
// Zapora w Tresnej: the downstream edge of the dam separates the two water levels
// ---------------------------------------------------------------------------------------------

// Downstream (north) face of the dam from the OSM dam polygon, extended along the spillway bridge
const DAM_LINE: Array<[number, number]> = [
  [1900, -3118],
  [2154, -3115.6],
  [2277, -3102.6],
  [2391, -3091.2],
  [2418, -3076],
  [2436, -3043],
  [2468, -2984],
  [2700, -2984],
];

/** World z of the dam's downstream edge at x (north of it, z smaller, is the Soła valley). */
export function damLineZ(x: number): number {
  if (x <= DAM_LINE[0][0]) return DAM_LINE[0][1];
  for (let i = 0; i < DAM_LINE.length - 1; i++) {
    const [x0, z0] = DAM_LINE[i];
    const [x1, z1] = DAM_LINE[i + 1];
    if (x <= x1) return z0 + ((z1 - z0) * (x - x0)) / (x1 - x0);
  }
  return DAM_LINE[DAM_LINE.length - 1][1];
}

/** True below Zapora w Tresnej, where the ground may lie lower than Jezioro Żywieckie. */
export function isBelowDam(x: number, z: number): boolean {
  return z < damLineZ(x) - 1;
}

// ---------------------------------------------------------------------------------------------
// Keep the reservoir lattice anchored to its original north-west corner.
// The narrower Soła needs the terrain's 5 m spacing, down to the outlet at
// Tresna. Blend the two grids across the open water north of Beskidzka.
const xs = LOWER_LAKE_POLYGON.map(p => p[0]);
const zs = LOWER_LAKE_POLYGON.map(p => p[1]);
const pad = 2 * SHORE_DIST_CLAMP;
const minX = Math.floor(Math.min(...xs) - pad);
const maxX = Math.max(...xs) + pad;
const minZ = Math.floor(Math.min(...zs) - pad);
const maxZ = Math.max(...zs) + pad;
const joinZ = -5400;
const blend = 40;
const lake = buildPolygonDistanceGrid(LOWER_LAKE_POLYGON, minX, maxX, minZ, joinZ + blend, 20);
const sola = buildPolygonDistanceGrid(LOWER_LAKE_POLYGON, minX, maxX, joinZ, maxZ, 5);

/** Signed distance (m) to Jezioro Międzybrodzkie and the Soła, positive in water. */
export function signedLowerLakeDistance(x: number, z: number): number {
  if (x < minX || x > maxX || z < minZ || z > maxZ) return -SHORE_DIST_CLAMP;
  if (z <= joinZ) return samplePolyDistGrid(lake, x, z);
  const fine = samplePolyDistGrid(sola, x, z);
  if (z >= joinZ + blend) return fine;
  const t = (z - joinZ) / blend;
  return fine * t + samplePolyDistGrid(lake, x, z) * (1 - t);
}

// ---------------------------------------------------------------------------------------------
// Route geometry and road bed
// ---------------------------------------------------------------------------------------------

const ROUTE = PRZEGIBEK_ROUTE;
const SEG_COUNT = Math.max(0, ROUTE.length - 1);
const segS = new Float64Array(SEG_COUNT + 1); // arc length at each route vertex
const segLen = new Float64Array(SEG_COUNT);
for (let i = 0; i < SEG_COUNT; i++) {
  segLen[i] = Math.hypot(ROUTE[i + 1][0] - ROUTE[i][0], ROUTE[i + 1][1] - ROUTE[i][1]);
  segS[i + 1] = segS[i] + segLen[i];
}
export const PRZEGIBEK_ROUTE_LENGTH = segS[SEG_COUNT];

/** Carriageway half width the bed is level across (5 m half-width + 7.5 m 5 m-cell buffer). */
const FLAT_HALF = 12.5;
/** Width (m) of the cut / fill slope easing the bed back into the natural ground. */
const BLEND = 30;
const REACH = FLAT_HALF + BLEND;
/** Steepest grade the bed profile allows (real ul. Bielska tops out around 10-12 %). */
const MAX_GRADE = 0.11;
/**
 * Lowest dam crest road height above Jezioro Żywieckie. The crest itself is taken from the
 * ground (the LiDAR NMT, tresnaNmt.ts): the road on Zapora w Tresnej lies 6.6-6.8 m above the
 * reservoir in the GUGiK scan (348.05 m ASL over 341.31 m), so this floor only guards bad data.
 */
const DAM_CREST_MIN_Y = 6;
/**
 * Inside the dam's LiDAR grid (damNmtWeight) the natural ground already holds the real road
 * benches, cuttings and embankments: the bed keeps a 12 m flat bench so the 5 m terrain cells
 * under the carriageway, pavement and crest railings never alias into waves.
 */
const NMT_FLAT_HALF = 12;
const NMT_BLEND = 8;
/** Summit pad: flat radius, then the same cut / fill blend. */
const PAD_BLEND = 26;

// Spatial hash of route segments, inserted with the bed's reach as margin
const HASH_CELL = 50;
const hash = new Map<number, number[]>();
const hashKey = (cx: number, cz: number) => cx * 100003 + cz;
let bbMinX = Infinity;
let bbMaxX = -Infinity;
let bbMinZ = Infinity;
let bbMaxZ = -Infinity;
for (let i = 0; i < SEG_COUNT; i++) {
  const [ax, az] = ROUTE[i];
  const [bx, bz] = ROUTE[i + 1];
  const x0 = Math.min(ax, bx) - REACH;
  const x1 = Math.max(ax, bx) + REACH;
  const z0 = Math.min(az, bz) - REACH;
  const z1 = Math.max(az, bz) + REACH;
  bbMinX = Math.min(bbMinX, x0);
  bbMaxX = Math.max(bbMaxX, x1);
  bbMinZ = Math.min(bbMinZ, z0);
  bbMaxZ = Math.max(bbMaxZ, z1);
  for (let cx = Math.floor(x0 / HASH_CELL); cx <= Math.floor(x1 / HASH_CELL); cx++) {
    for (let cz = Math.floor(z0 / HASH_CELL); cz <= Math.floor(z1 / HASH_CELL); cz++) {
      const k = hashKey(cx, cz);
      let list = hash.get(k);
      if (!list) hash.set(k, (list = []));
      list.push(i);
    }
  }
}
const PAD_REACH = SUMMIT_PAD_RADIUS + PAD_BLEND;
bbMinX = Math.min(bbMinX, PRZEGIBEK_SUMMIT[0] - PAD_REACH);
bbMaxX = Math.max(bbMaxX, PRZEGIBEK_SUMMIT[0] + PAD_REACH);
bbMinZ = Math.min(bbMinZ, PRZEGIBEK_SUMMIT[1] - PAD_REACH);
bbMaxZ = Math.max(bbMaxZ, PRZEGIBEK_SUMMIT[1] + PAD_REACH);

// Bed height profile, sampled every PROFILE_STEP metres of arc length. Finalised by
// initRoadBedProfile() once the natural terrain (which needs this module) can be evaluated.
const PROFILE_STEP = DATA.profile.step;
const profile = Float32Array.from(DATA.profile.heights);
let profileReady = false;
let crestY = 0;

function profileAt(s: number): number {
  const g = Math.max(0, Math.min(profile.length - 1, s / PROFILE_STEP));
  const i = Math.min(profile.length - 2, g | 0);
  const t = g - i;
  return profile[i] + (profile[i + 1] - profile[i]) * t;
}

/** Y of the road bed at the pass (the summit pad is level at this height). */
export function getSummitBedY(): number {
  return profileAt(PRZEGIBEK_ROUTE_LENGTH);
}

/** Y of the road over the dam crest. */
export function getDamCrestY(): number {
  return crestY;
}

/**
 * Applies the constraints the offline profile cannot know:
 *  - the dam crest is level, at least DAM_CREST_MIN_Y above Jezioro Żywieckie (the road into
 *    Tresna ramps up to it inside the bed's blend zone),
 *  - below the dam the road stays above Jezioro Międzybrodzkie,
 *  - the grade never exceeds MAX_GRADE.
 * `naturalHeight` is the terrain height without the road bed.
 */
export function initRoadBedProfile(naturalHeight: (x: number, z: number) => number): void {
  if (profileReady || SEG_COUNT < 1) return;
  // Crest = from the start to the dam's west abutment (first vertex past x 2216). The start is
  // the spillway bridge (ground under it lies far below the deck): the crest height is the
  // median ground under the earth dam's own crest road, past the bridge.
  let crestEnd = 0;
  const crestGround: number[] = [];
  for (let i = 0; i <= SEG_COUNT; i++) {
    if (i >= 2) crestGround.push(naturalHeight(ROUTE[i][0], ROUTE[i][1]));
    if (ROUTE[i][0] <= 2216) {
      crestEnd = segS[i];
      break;
    }
  }
  crestGround.sort((a, b) => a - b);
  crestY = Math.max(DAM_CREST_MIN_Y, crestGround.length ? crestGround[crestGround.length >> 1] : 0);
  const n = profile.length;
  const fixed = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const s = k * PROFILE_STEP;
    if (s <= crestEnd) {
      profile[k] = crestY;
      fixed[k] = 1;
    } else {
      // On the dam's LiDAR ground the road surface is measured: take it over the offline profile
      const [px, pz] = routePointAt(s);
      const q = damNmtWeight(px, pz);
      if (q > 0) profile[k] += (naturalHeight(px, pz) - profile[k]) * q;
      profile[k] = Math.max(profile[k], LOWER_LAKE_LEVEL + 3.5);
    }
  }
  // Longitudinal smoothing (Gaussian heat diffusion, σ = 40 m) keeping the level dam crest exact,
  // followed by coupled grade capping (MAX_GRADE) and vertical curve enforcement (R >= 500 m)
  const SIGMA = 40;
  const DIFF_ITER = Math.max(40, Math.ceil((2 * SIGMA * SIGMA) / (0.4 * PROFILE_STEP * PROFILE_STEP)));
  const D = (SIGMA * SIGMA) / (2 * DIFF_ITER * PROFILE_STEP * PROFILE_STEP);
  const next = new Float32Array(n);
  for (let it = 0; it < DIFF_ITER; it++) {
    next[0] = profile[0];
    next[n - 1] = profile[n - 1];
    for (let k = 1; k < n - 1; k++) {
      if (fixed[k]) {
        next[k] = profile[k];
        continue;
      }
      next[k] = profile[k] + D * (profile[k - 1] - 2 * profile[k] + profile[k + 1]);
    }
    profile.set(next);
  }
  for (let k = 0; k < n; k++) {
    if (!fixed[k]) profile[k] = Math.max(profile[k], LOWER_LAKE_LEVEL + 3.5);
  }

  const dh = MAX_GRADE * PROFILE_STEP;
  const kMax = PROFILE_STEP / 500; // R >= 500 m vertical curve radius
  for (let pass = 0; pass < 120; pass++) {
    let worst = 0;
    for (let k = 1; k < n - 1; k++) {
      const g2 = (profile[k + 1] - profile[k]) / PROFILE_STEP - (profile[k] - profile[k - 1]) / PROFILE_STEP;
      const over = Math.abs(g2) - kMax;
      if (over <= 0) continue;
      const sg = g2 > 0 ? 1 : -1;
      if (!fixed[k]) {
        if (over > worst) worst = over;
        const target = 0.5 * (profile[k - 1] + profile[k + 1] - sg * kMax * PROFILE_STEP);
        profile[k] += (target - profile[k]) * 0.8;
      } else if (!fixed[k + 1] && fixed[k - 1]) {
        if (over > worst) worst = over;
        profile[k + 1] -= sg * over * PROFILE_STEP * 0.8;
      } else if (!fixed[k - 1] && fixed[k + 1]) {
        if (over > worst) worst = over;
        profile[k - 1] -= sg * over * PROFILE_STEP * 0.8;
      }
    }
    let gradeOver = 0;
    for (let k = 1; k < n; k++) {
      if (fixed[k]) continue;
      const clamped = Math.min(profile[k - 1] + dh, Math.max(profile[k - 1] - dh, profile[k]));
      gradeOver = Math.max(gradeOver, Math.abs(clamped - profile[k]));
      profile[k] = clamped;
    }
    for (let k = n - 2; k >= 0; k--) {
      if (fixed[k]) continue;
      const clamped = Math.min(profile[k + 1] + dh, Math.max(profile[k + 1] - dh, profile[k]));
      gradeOver = Math.max(gradeOver, Math.abs(clamped - profile[k]));
      profile[k] = clamped;
    }
    if (worst < 0.001 && gradeOver < 0.005) break;
  }
  profileReady = true;
}

const smooth01 = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Point on the route at arc length s. */
function routePointAt(s: number): [number, number] {
  let lo = 0;
  let hi = SEG_COUNT;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (segS[mid] <= s) lo = mid;
    else hi = mid;
  }
  const t = Math.max(0, Math.min(1, (s - segS[lo]) / (segLen[lo] || 1)));
  return [ROUTE[lo][0] + (ROUTE[lo + 1][0] - ROUTE[lo][0]) * t, ROUTE[lo][1] + (ROUTE[lo + 1][1] - ROUTE[lo][1]) * t];
}

let bedY = 0;

/**
 * Road bed influence at (x, z): returns the blend weight (0 = natural ground, 1 = exactly on the
 * bed) and stores the bed height for readRoadBedY(). Where two legs of a hairpin are close, the
 * bed between them ramps from one leg's height to the other's. With the natural ground `ground`
 * at (x, z) the cut / fill slope is as wide as the height it makes up needs (1:2 plus 3 m, the
 * rule every road bed follows, roadGrading.ts), at most BLEND; without it, BLEND.
 */
export function roadBedWeight(x: number, z: number, ground = NaN): number {
  if (!profileReady || x < bbMinX || x > bbMaxX || z < bbMinZ || z > bbMaxZ) return 0;
  let w = 0;
  let h = 0;
  const list = hash.get(hashKey(Math.floor(x / HASH_CELL), Math.floor(z / HASH_CELL)));
  if (list) {
    // Nearest leg A
    let dA = Infinity;
    let sA = 0;
    for (const i of list) {
      const [ax, az] = ROUTE[i];
      const [bx, bz] = ROUTE[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const L = segLen[i] || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (L * L)));
      const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
      if (d < dA) {
        dA = d;
        sA = segS[i] + t * L;
      }
    }
    // Narrower bed on the dam's LiDAR ground (see NMT_FLAT_HALF)
    const q = damNmtWeight(x, z);
    const flat = FLAT_HALF + (NMT_FLAT_HALF - FLAT_HALF) * q;
    const blend = BLEND + (NMT_BLEND - BLEND) * q;
    if (dA < flat + blend) {
      // Nearest point on a different leg B (far along the road although close in space)
      let dB = Infinity;
      let sB = 0;
      for (const i of list) {
        const [ax, az] = ROUTE[i];
        const [bx, bz] = ROUTE[i + 1];
        const dx = bx - ax;
        const dz = bz - az;
        const L = segLen[i] || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (L * L)));
        const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
        const s = segS[i] + t * L;
        if (d < dB && Math.abs(s - sA) > 1.6 * (d + dA) + 25) {
          dB = d;
          sB = s;
        }
      }
      const slope = (bed: number) => (Number.isNaN(ground) ? blend : Math.max(4, Math.min(blend, 3 + 2 * Math.abs(bed - ground))));
      const hA = profileAt(sA);
      const wA = 1 - smooth01((dA - flat) / slope(hA));
      if (dB < flat + blend) {
        const hB = profileAt(sB);
        const wB = 1 - smooth01((dB - flat) / slope(hB));
        const ea = Math.max(0, dA - flat);
        const eb = Math.max(0, dB - flat);
        const q = ea + eb > 0 ? ea / (ea + eb) : 0;
        h = hA + (hB - hA) * q;
        w = Math.max(wA, wB);
      } else {
        h = hA;
        w = wA;
      }
      // The spillway under the first bridge stays open (gates, chute: see SPILLWAY_BRIDGE)
      if (w > 0) w *= 1 - spillwayOpenWeight(x, z);
    }
  }
  // Level turnaround pad at the pass
  const dp = Math.hypot(x - PRZEGIBEK_SUMMIT[0], z - PRZEGIBEK_SUMMIT[1]);
  if (dp < PAD_REACH) {
    const wp = 1 - smooth01((dp - SUMMIT_PAD_RADIUS) / PAD_BLEND);
    const hp = getSummitBedY();
    h = w > 0 ? h + (hp - h) * wp : hp;
    w = Math.max(w, wp);
  }
  bedY = h;
  return w;
}

/** Bed height found by the last roadBedWeight() call that returned > 0. */
export function readRoadBedY(): number {
  return bedY;
}

// ---------------------------------------------------------------------------------------------
// Corridor bounds
// ---------------------------------------------------------------------------------------------

/** Nearest point on the route to (x, z) and its distance. */
export function nearestRoutePoint(x: number, z: number): { x: number; z: number; d: number } {
  let best = Infinity;
  let px = x;
  let pz = z;
  for (let i = 0; i < SEG_COUNT; i++) {
    const [ax, az] = ROUTE[i];
    const [bx, bz] = ROUTE[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const L = segLen[i] || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (L * L)));
    const qx = ax + t * dx;
    const qz = az + t * dz;
    const d = Math.hypot(x - qx, z - qz);
    if (d < best) {
      best = d;
      px = qx;
      pz = qz;
    }
  }
  return { x: px, z: pz, d: best };
}
