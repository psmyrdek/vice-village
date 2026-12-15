/**
 * The "wał" of Zarzecze: the flood embankment between the village and Jezioro Żywieckie, with a
 * paved walking & cycling path on its crest. It runs from just south of the marina along the
 * shore, then turns west along the bay at the mouth of the Żylica.
 *
 * The crest line is the real one (OSM way 85642877, highway=path + embankment=yes), in game
 * metres. The two ends are trimmed where houses and streets stand on the real embankment line,
 * and the mound fades into the ground there.
 *
 * This module is the single source of the shape: `embankmentY()` feeds getTerrainHeight() in
 * mapData.ts (so everything that stands on the ground stands on the wał), and
 * EmbankmentBuilder.ts draws the very same cross-section.
 */

/** Crest centreline [x, z], north to south, then west. Water is on the left-hand side. */
const RAW_CREST: Array<[number, number]> = [
  [465, 70], [461, 110], [458, 144], [456, 165], [453, 207], [450, 249], [449, 262], [447, 290],
  [444, 314], [444, 325], [445, 333], [447, 345], [463, 394], [474, 434], [477, 454], [478, 474],
  [478, 492], [477, 508], [474, 524], [470, 543], [466, 552], [456, 575], [441, 610], [417, 659],
  [401, 691], [381, 736], [380, 739], [363, 774], [360, 779], [356, 784], [350, 791], [343, 795],
  [337, 798], [328, 800], [320, 802], [312, 801], [206, 795], [158, 791], [111, 788], [81, 785],
  [63, 782], [10, 768], [-28, 759], [-89, 744], [-150, 729],
];

export const EMBANKMENT = {
  name: 'Wał w Zarzeczu',
  /** Half width of the level crest (m). */
  halfCrest: 2.2,
  /** Half width of the paved path in the middle of the crest (m). */
  pathHalf: 1.5,
  /** The path surface sits this far above the crest, like any road above the terrain. */
  pathLift: 0.1,
  /** Horizontal metres per metre of fall: slab revetment toward the water, grass toward the village. */
  waterSlope: 2.6,
  landSlope: 2.0,
  /** Least crest height above the ground just behind it on the village side (m), where the LiDAR has no mound. */
  rise: 2.0,
  /** Lowest crest, in metres above the lake level. */
  minCrest: 4.0,
  /** Length over which each end sinks into the ground (m). */
  taper: 60,
};

/**
 * The LiDAR ground holds the real wał too, smeared over its 5 m cells. Within this distance of
 * the crest line (m) that copy is taken out (embankmentGround()), or it shows through this one.
 */
const SMEAR = 18;
/** The terrain under the wał stays at least this far below its surface (m). */
export const EMBANKMENT_CORE_DROP = 0.35;

const STEP = 2;
const REACH = 34; // no part of the mound lies farther than this from the crest line

/** Chaikin corner cutting, endpoints kept: rounds the polyline's corners. */
function smoothLine(pts: Array<[number, number]>, passes: number): Array<[number, number]> {
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const next: Array<[number, number]> = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const [ax, az] = cur[i];
      const [bx, bz] = cur[i + 1];
      next.push([ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25]);
      next.push([ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75]);
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

/** Points every STEP metres of arc length along the line. */
function resample(pts: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [pts[0]];
  let need = STEP;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    let at = need;
    while (at <= len) {
      const t = at / len;
      out.push([ax + (bx - ax) * t, az + (bz - az) * t]);
      at += STEP;
    }
    need = at - len;
  }
  return out;
}

const LINE = resample(smoothLine(RAW_CREST, 3));
const N = LINE.length;

/** Samples along the crest, STEP metres apart. `n` is the unit normal pointing to the water. */
export const EMBANKMENT_SAMPLES = {
  count: N,
  step: STEP,
  x: new Float32Array(N),
  z: new Float32Array(N),
  nx: new Float32Array(N),
  nz: new Float32Array(N),
  /** Crest height (Y). Below the ground at both ends. */
  crestY: new Float32Array(N),
  /** Distance from the crest line to where each slope meets the ground. */
  toeWater: new Float32Array(N),
  toeLand: new Float32Array(N),
};

const S = EMBANKMENT_SAMPLES;
/** Ground SMEAR metres from the crest line on either side, and how much of the smear is removed. */
const groundWater = new Float32Array(N);
const groundLand = new Float32Array(N);
const removal = new Float32Array(N);
let ready = false;
let minX = Infinity;
let maxX = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;
for (let i = 0; i < N; i++) {
  S.x[i] = LINE[i][0];
  S.z[i] = LINE[i][1];
  const a = LINE[Math.max(0, i - 1)];
  const b = LINE[Math.min(N - 1, i + 1)];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const tx = (b[0] - a[0]) / len;
  const tz = (b[1] - a[1]) / len;
  // Left of the direction of travel: east while heading south, south while heading west.
  // The lake lies on that side all the way.
  S.nx[i] = tz;
  S.nz[i] = -tx;
  minX = Math.min(minX, S.x[i]);
  maxX = Math.max(maxX, S.x[i]);
  minZ = Math.min(minZ, S.z[i]);
  maxZ = Math.max(maxZ, S.z[i]);
}
minX -= REACH;
maxX += REACH;
minZ -= REACH;
maxZ += REACH;

// Coarse grid of sample indices for nearest-point queries
const CELL = REACH;
const cells = new Map<number, number[]>();
const cellKey = (cx: number, cz: number): number => cx * 4096 + cz;
for (let i = 0; i < N; i++) {
  const key = cellKey(Math.floor(S.x[i] / CELL), Math.floor(S.z[i] / CELL));
  const list = cells.get(key);
  if (list) list.push(i);
  else cells.set(key, [i]);
}

/** Result of the last successful locate(): signed offset (+ = water side) and crest height there. */
let locOffset = 0;
let locCrestY = 0;
let locArc = 0;

function locate(x: number, z: number): boolean {
  if (x < minX || x > maxX || z < minZ || z > maxZ) return false;
  const cx = Math.floor(x / CELL);
  const cz = Math.floor(z / CELL);
  let best = -1;
  let bestD2 = REACH * REACH;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const list = cells.get(cellKey(cx + dx, cz + dz));
      if (!list) continue;
      for (const i of list) {
        const ex = x - S.x[i];
        const ez = z - S.z[i];
        const d2 = ex * ex + ez * ez;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
    }
  }
  if (best < 0) return false;

  // Refine on the two segments that meet at the nearest sample
  let found = false;
  let bestSeg = Infinity;
  for (let i = Math.max(0, best - 1); i <= Math.min(N - 2, best); i++) {
    const ax = S.x[i];
    const az = S.z[i];
    const bx = S.x[i + 1] - ax;
    const bz = S.z[i + 1] - az;
    const len2 = bx * bx + bz * bz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / len2));
    const ex = x - (ax + bx * t);
    const ez = z - (az + bz * t);
    const d2 = ex * ex + ez * ez;
    if (d2 < bestSeg) {
      bestSeg = d2;
      const nx = S.nx[i] + (S.nx[i + 1] - S.nx[i]) * t;
      const nz = S.nz[i] + (S.nz[i + 1] - S.nz[i]) * t;
      const dist = Math.sqrt(d2);
      locOffset = ex * nx + ez * nz >= 0 ? dist : -dist;
      locCrestY = S.crestY[i] + (S.crestY[i + 1] - S.crestY[i]) * t;
      locArc = (i + t) * STEP;
      found = true;
    }
  }
  return found;
}

/** Height of the cross-section `offset` metres from the crest line (+ = water side). */
export function embankmentProfile(crestY: number, offset: number): number {
  const a = Math.abs(offset) - EMBANKMENT.halfCrest;
  if (a <= 0) return crestY;
  return crestY - a / (offset > 0 ? EMBANKMENT.waterSlope : EMBANKMENT.landSlope);
}

/**
 * Surface height (Y) of the wał at (x, z), or -Infinity away from it. Where this is below the
 * ground the wał is simply not there (its toes, and its two ends).
 */
export function embankmentY(x: number, z: number): number {
  if (!locate(x, z)) return -Infinity;
  return embankmentProfile(locCrestY, locOffset);
}

/**
 * The ground at (x, z), given the terrain model's height `h` there, without the model's own copy
 * of the wał: no higher than this wał's core or the straight line between the ground either side.
 */
export function embankmentGround(x: number, z: number, h: number): number {
  if (!ready || !locate(x, z) || Math.abs(locOffset) >= SMEAR) return h;
  const at = locArc / STEP;
  const i = Math.min(N - 2, Math.floor(at));
  const t = at - i;
  const mix = (a: Float32Array): number => a[i] + (a[i + 1] - a[i]) * t;
  const across = (locOffset + SMEAR) / (2 * SMEAR);
  const land = mix(groundLand);
  const flat = land + (mix(groundWater) - land) * across;
  const top = Math.max(flat, embankmentProfile(locCrestY, locOffset) - EMBANKMENT_CORE_DROP);
  return h > top ? h + (top - h) * mix(removal) : h;
}

/** True on the paved crest path. */
export function isOnEmbankmentPath(x: number, z: number): boolean {
  return locate(x, z) && Math.abs(locOffset) <= EMBANKMENT.pathHalf && locArc > 0;
}

/** True within `pad` metres of the mound's footprint (crest, slopes and toes). */
export function isNearEmbankment(x: number, z: number, pad: number): boolean {
  if (!locate(x, z)) return false;
  const i = Math.min(N - 1, Math.round(locArc / STEP));
  const toe = locOffset > 0 ? S.toeWater[i] : S.toeLand[i];
  return toe > 0 && Math.abs(locOffset) <= toe + pad;
}

/** Outline of the mound's footprint [x, z], for keeping vegetation off it. Empty until init. */
export const EMBANKMENT_FOOTPRINT: Array<[number, number]> = [];

/**
 * Sets the crest heights from the ground the wał stands on. `ground` must be the terrain
 * without the wał.
 */
export function initEmbankment(ground: (x: number, z: number) => number): void {
  const E = EMBANKMENT;
  const raw = new Float32Array(N);
  const base = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    // The ground is the LiDAR terrain model (5 m cell means), which holds the real wał smeared
    // over its cells: the crest is the highest ground across the line, kept at least E.rise
    // above the field behind it where the model has no mound.
    let measured = -Infinity;
    for (let a = -6; a <= 6; a += 1) measured = Math.max(measured, ground(S.x[i] + S.nx[i] * a, S.z[i] + S.nz[i] * a));
    const behind = ground(S.x[i] - S.nx[i] * 14, S.z[i] - S.nz[i] * 14);
    base[i] = ground(S.x[i], S.z[i]);
    raw[i] = Math.max(E.minCrest, measured, behind + E.rise);
  }
  // Level out the crest along its length: a wał does not follow every bump of the field behind it
  const smooth = (src: Float32Array, radius: number): Float32Array => {
    const out = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += src[Math.min(N - 1, Math.max(0, i + k))];
      out[i] = sum / (radius * 2 + 1);
    }
    return out;
  };
  const crest = smooth(smooth(raw, 15), 15);
  const baseSmooth = smooth(base, 6);
  const total = (N - 1) * STEP;
  for (let i = 0; i < N; i++) {
    const s = i * STEP;
    const u = Math.min(1, Math.min(s, total - s) / E.taper);
    const t = u * u * (3 - 2 * u);
    S.crestY[i] = baseSmooth[i] - 0.5 + (crest[i] - (baseSmooth[i] - 0.5)) * t;
  }

  for (let i = 0; i < N; i++) {
    groundWater[i] = ground(S.x[i] + S.nx[i] * SMEAR, S.z[i] + S.nz[i] * SMEAR);
    groundLand[i] = ground(S.x[i] - S.nx[i] * SMEAR, S.z[i] - S.nz[i] * SMEAR);
    // Nothing is taken out at the two ends, where this wał itself sinks into the ground
    const u = Math.min(1, Math.min(i * STEP, total - i * STEP) / (E.taper / 2));
    removal[i] = u * u * (3 - 2 * u);
  }
  ready = true;

  // Where each slope runs into the ground
  const toe = (i: number, sign: number): number => {
    const bare = (x: number, z: number): number => embankmentGround(x, z, ground(x, z));
    if (S.crestY[i] <= bare(S.x[i], S.z[i])) return 0;
    for (let a = E.halfCrest; a <= REACH - 2; a += 0.5) {
      const px = S.x[i] + S.nx[i] * a * sign;
      const pz = S.z[i] + S.nz[i] * a * sign;
      if (embankmentProfile(S.crestY[i], a * sign) <= bare(px, pz)) return a;
    }
    return REACH - 2;
  };
  for (let i = 0; i < N; i++) {
    S.toeWater[i] = toe(i, 1);
    S.toeLand[i] = toe(i, -1);
  }

  EMBANKMENT_FOOTPRINT.length = 0;
  const back: Array<[number, number]> = [];
  for (let i = 0; i < N; i++) {
    if (S.toeWater[i] === 0) continue;
    EMBANKMENT_FOOTPRINT.push([S.x[i] + S.nx[i] * S.toeWater[i], S.z[i] + S.nz[i] * S.toeWater[i]]);
    back.push([S.x[i] - S.nx[i] * S.toeLand[i], S.z[i] - S.nz[i] * S.toeLand[i]]);
  }
  EMBANKMENT_FOOTPRINT.push(...back.reverse());
}
