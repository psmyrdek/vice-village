import { PRZEGIBEK_ROUTE, getDamCrestY } from './przegibekCorridor';
import { damNmtHeight } from './tresnaNmt';

/**
 * Zapora w Tresnej as a shape every system shares: the terrain (mapData.computeTerrainHeight),
 * the meshes (RiverAndBridgeBuilder.buildTresnaDam), the guard rails movers collide with
 * (mapData.BRIDGE_BARRIERS), the lake test (isPointInLake) and what may stand on it (trees,
 * villagers: isOnDamStructure).
 *
 * The real dam (GUGiK NMT 1 m and orthophoto): an earth dam whose crest road lies ~6.7 m above
 * the reservoir, a ~1:2 concrete-paved upstream face into the water, a rip-rap downstream face
 * with a berm falling ~28 m to the Soła, and at its east end a gated spillway under the road
 * bridge with a concrete chute along ul. Spacerowa down to the stilling basin. The ground of
 * all of it comes from the NMT (tresnaNmt.ts); this module only adds what a 5 m heightfield
 * cannot hold: the exact upstream face plane, and where each surface is.
 */

/** Crest road centreline: the Przegibek route from the spillway bridge's west end to the west abutment. */
export const DAM_CREST_LINE: Array<[number, number]> = PRZEGIBEK_ROUTE.slice(1, 16);
/** Half width of the level crest (road + verges) about the route centreline. */
export const DAM_CREST_HALF = 7;
/**
 * Where the upstream terrain slope starts dropping: one 5 m terrain cell past the parapet so
 * every 5 m terrain triangle under the dam road, pavement and railing stays level (no aliasing
 * waves along the straight crest).
 */
const DAM_FACE_START = DAM_CREST_HALF + 5;
/** Guard rails stand just inside the crest edge, outside the verge villagers walk on. */
export const DAM_RAIL_OFFSET = 7.3;
/** Upstream face: falls 1 m per this many metres (1:2, as measured on the NMT above the water). */
const FACE_SLOPE = 0.5;
/** The paved upstream face runs down to this depth under the reservoir surface. */
const FACE_FOOT_Y = -2.5;

const N = DAM_CREST_LINE.length;
const crestS = new Float64Array(N);
for (let i = 1; i < N; i++) {
  crestS[i] = crestS[i - 1] + Math.hypot(DAM_CREST_LINE[i][0] - DAM_CREST_LINE[i - 1][0], DAM_CREST_LINE[i][1] - DAM_CREST_LINE[i - 1][1]);
}
export const DAM_CREST_LENGTH = crestS[N - 1];

let cMinX = Infinity;
let cMaxX = -Infinity;
let cMinZ = Infinity;
let cMaxZ = -Infinity;
for (const [x, z] of DAM_CREST_LINE) {
  cMinX = Math.min(cMinX, x);
  cMaxX = Math.max(cMaxX, x);
  cMinZ = Math.min(cMinZ, z);
  cMaxZ = Math.max(cMaxZ, z);
}
/** Furthest anything of the dam lies from the crest line (rip-rap toe). */
const FRAME_REACH = 95;

const frame = { s: 0, d: 0, inside: false };
/**
 * Nearest point on the crest line: `s` along it (0 at the spillway bridge), `d` across it
 * (positive on the reservoir side), `inside` false where the nearest point is an end of the line.
 */
function crestFrame(x: number, z: number): typeof frame {
  let best = Infinity;
  frame.inside = false;
  for (let i = 0; i < N - 1; i++) {
    const [ax, az] = DAM_CREST_LINE[i];
    const [bx, bz] = DAM_CREST_LINE[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz || 1;
    const tr = ((x - ax) * dx + (z - az) * dz) / l2;
    const t = Math.max(0, Math.min(1, tr));
    const px = x - ax - t * dx;
    const pz = z - az - t * dz;
    const dist = Math.hypot(px, pz);
    if (dist < best) {
      best = dist;
      const len = Math.sqrt(l2);
      frame.s = crestS[i] + t * len;
      // The crest runs west from the spillway: the reservoir (south, +z) is on its left, where
      // the cross product of the direction and the offset is negative
      frame.d = dx * pz - dz * px <= 0 ? dist : -dist;
      frame.inside = (tr > 0 || i > 0) && (tr < 1 || i < N - 2);
    }
  }
  return frame;
}

const smooth01 = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function nearCrest(x: number, z: number): boolean {
  return x > cMinX - FRAME_REACH && x < cMaxX + FRAME_REACH && z > cMinZ - FRAME_REACH && z < cMaxZ + FRAME_REACH;
}

/** Offset from the crest line where the upstream face meets the reservoir surface. */
function faceWaterlineD(): number {
  return DAM_FACE_START + getDamCrestY() / FACE_SLOPE;
}

/** Weight 0..1 of the paved upstream face at crest-frame (s, d): full along the crest, easing at its ends. */
function upstreamFaceWeight(s: number, d: number): number {
  const foot = DAM_FACE_START + (getDamCrestY() - FACE_FOOT_Y) / FACE_SLOPE;
  if (d < DAM_CREST_HALF || d > foot + 4) return 0;
  // Meets the spillway's abutment at the east end, runs out along the west shore at the other
  return smooth01(s / 5) * smooth01((DAM_CREST_LENGTH - s) / 14) * smooth01((foot + 4 - d) / 4);
}

/**
 * The terrain over the paved upstream face: flat out to DAM_FACE_START so the 5 m terrain grid
 * keeps the carriageway, pavement and parapet level, then falling FACE_SLOPE to FACE_FOOT_Y under
 * the water, eased into `h` at its ends and its foot. Everything standing on the face reads this
 * one surface.
 */
export function applyDamUpstreamFace(x: number, z: number, h: number): number {
  const crestY = getDamCrestY();
  if (crestY <= 0 || !nearCrest(x, z)) return h;
  const f = crestFrame(x, z);
  if (!f.inside || f.d < DAM_FACE_START) return h;
  const w = upstreamFaceWeight(f.s, f.d);
  if (w <= 0) return h;
  const y = Math.max(FACE_FOOT_Y, crestY - FACE_SLOPE * (f.d - DAM_FACE_START));
  return h + (y - h) * w;
}

/** True on the dam's crest and the dry part of its upstream face: ground, not reservoir. */
export function isDryDamCrest(x: number, z: number): boolean {
  if (getDamCrestY() <= 0 || !nearCrest(x, z)) return false;
  const f = crestFrame(x, z);
  return f.inside && f.d > -DAM_CREST_HALF && f.d < faceWaterlineD() - 0.5;
}

// ---------------------------------------------------------------------------------------------
// Spillway chute (traced on the 1 m NMT: its walls are the 9-11 m drops along ul. Spacerowa and
// the dam's east end; the floor falls from -4.3 m at the gates to the stilling basin at -21.4 m)
// ---------------------------------------------------------------------------------------------

/** Top of the chute's east wall, along ul. Spacerowa (from the gates downstream). */
export const CHUTE_EAST_WALL: Array<[number, number]> = [
  [2477, -2990], [2481.5, -3000], [2482.5, -3010], [2482.5, -3030], [2480, -3045], [2477.5, -3055],
  [2474, -3065], [2470, -3075], [2467.5, -3085], [2464, -3095], [2459, -3105], [2452.5, -3115],
  [2444, -3125], [2436.5, -3135], [2429, -3145], [2422, -3155], [2415, -3165], [2407.5, -3175],
  [2400.5, -3185], [2393, -3195], [2390, -3205],
];
/** Top of the chute's west wall, along the dam's east end (from the gates downstream). */
export const CHUTE_WEST_WALL: Array<[number, number]> = [
  [2445.5, -3047.5], [2449.5, -3052], [2452.5, -3060], [2451.5, -3070], [2448.5, -3080],
  [2444.5, -3090], [2439.5, -3100], [2433.5, -3110], [2426, -3120], [2417.5, -3130],
  [2407.5, -3140], [2397.5, -3150], [2387, -3160], [2377.5, -3170], [2368, -3180], [2360, -3190],
];
/** Chute outline: west wall down, across the stilling basin, east wall up, along the bridge's downstream edge. */
export const CHUTE_POLYGON: Array<[number, number]> = [
  ...CHUTE_WEST_WALL,
  ...[...CHUTE_EAST_WALL].reverse(),
  [2472.5, -2986.5],
];

function polygonSignedDistance(x: number, z: number, poly: ReadonlyArray<readonly [number, number]>): number {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[j];
    if (az > z !== bz > z && x < ax + ((z - az) * (bx - ax)) / (bz - az)) inside = !inside;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return inside ? best : -best;
}

/** Signed distance (m) to the chute outline, positive inside it. */
export function chuteSignedDistance(x: number, z: number): number {
  if (x < 2340 || x > 2500 || z < -3225 || z > -2975) return -50;
  return polygonSignedDistance(x, z, CHUTE_POLYGON);
}

// ---------------------------------------------------------------------------------------------
// Surfaces (weights 0..1 for the meshes in buildTresnaDam) and what may stand on the dam
// ---------------------------------------------------------------------------------------------

/** Paved upstream face (concrete slabs) at (x, z). */
export function damUpstreamPavingWeight(x: number, z: number): number {
  if (getDamCrestY() <= 0 || !nearCrest(x, z)) return 0;
  const f = crestFrame(x, z);
  if (!f.inside) return 0;
  return upstreamFaceWeight(f.s, f.d) * smooth01((f.d - DAM_CREST_HALF + 0.6) / 1.2);
}

/** Rip-rap on the downstream face at (x, z): the steep ground between the crest and the berm / toe. */
export function damRipRapWeight(x: number, z: number): number {
  const crestY = getDamCrestY();
  if (crestY <= 0 || !nearCrest(x, z)) return 0;
  const f = crestFrame(x, z);
  if (!f.inside || f.d > -DAM_CREST_HALF + 0.6 || f.d < -FRAME_REACH) return 0;
  if (chuteSignedDistance(x, z) > -1.5) return 0;
  const h = damNmtHeight(x, z);
  if (!(h < crestY - 0.3) || h < -20.5) return 0;
  const e = 3;
  const sx = (damNmtHeight(x + e, z) - damNmtHeight(x - e, z)) / (2 * e);
  const sz = (damNmtHeight(x, z + e) - damNmtHeight(x, z - e)) / (2 * e);
  const slope = Math.hypot(sx, sz);
  return (
    smooth01((slope - 0.2) / 0.15) *
    smooth01((-DAM_CREST_HALF + 0.6 - f.d) / 1.5) *
    smooth01(f.s / 6) *
    smooth01((DAM_CREST_LENGTH + 6 - f.s) / 10)
  );
}

/**
 * True where nothing may stand: the paved upstream face, the rip-rap downstream face and the
 * spillway chute (trees, villagers). The crest road and its verges stay open to walkers.
 */
export function isOnDamStructure(x: number, z: number): boolean {
  if (chuteSignedDistance(x, z) > -3) return true;
  return damUpstreamPavingWeight(x, z) > 0.2 || damRipRapWeight(x, z) > 0.2;
}
