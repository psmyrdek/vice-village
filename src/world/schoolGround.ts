import { sampleDemHeight } from './elevation';

/**
 * The sports ground of the school in Zarzecze, measured on the GUGiK orthophoto (HighResolution,
 * about 7 cm per pixel): the red tartan court, the blue running track round it with its sprint
 * straight and sand pit, the small blue court and the playground beside them.
 *
 * Local frame: u along the court (about east), v across it (about south), metres from the
 * court's centre, turned 8.9° clockwise from the map's axes. This module is geometry and the
 * ground under it only (mapData.ts reads it); SchoolGroundBuilder.ts draws it.
 *
 * The ground there is a plane that drains about 1 % to the south-east; it is fitted to the
 * terrain model, so nothing here holds a height.
 */
export const SCHOOL = { x: -490.25, z: 127.1, rot: -0.1553 };
const C = Math.cos(SCHOOL.rot);
const S = Math.sin(SCHOOL.rot);

/** Local (u, v) to world (x, z); the same convention as FOOTBALL_PITCH and Object3D.rotation.y. */
export const schoolToWorld = (u: number, v: number): [number, number] => [SCHOOL.x + u * C + v * S, SCHOOL.z - u * S + v * C];
export const schoolToLocal = (x: number, z: number): [number, number] => {
  const dx = x - SCHOOL.x;
  const dz = z - SCHOOL.z;
  return [dx * C - dz * S, dx * S + dz * C];
};

/** Red court: half sizes of the tartan, of the handball lines, and of the two basketball courts laid across it. */
export const COURT = { halfU: 20.8, halfV: 11.95, lineU: 19.6, lineV: 9.95, hoopU: 10.4, hoopHalfU: 7.5, hoopLineV: 11.7 };
/**
 * The track's edges: straights `h` from the axis, ends on circles of radius `r` about (±cu, 0).
 * The arcs meet the straights at a slight angle, as on the photo.
 */
export const TRACK = { cu: 16.7, inner: { h: 12.6, r: 13.5 }, outer: { h: 17.4, r: 18.4 }, lanes: 4 };
export const SPRINT = { u1: 52.2 };
export const SAND = { u0: 52.2, u1: 58.1, v0: -16.1, v1: -12.4 };
export const SMALL_COURT = { u: -12.7, v: -27.6, halfU: 11.1, halfV: 5.9, lineU: 8.9, lineV: 4.45 };
/** The playground's rubber surface (world x, z). */
export const PLAYGROUND: ReadonlyArray<readonly [number, number]> = [
  [-490.9, 146.9], [-480.2, 148.9], [-479.5, 151.1], [-458.4, 146.8], [-455.7, 152.4], [-478.9, 156.8], [-480.7, 154.4], [-491.7, 152.8],
];

/** Top of every hard surface above the terrain: level with the height cars and bikes ride paving at. */
export const SCHOOL_LIFT = 0.092;

export interface Hoop {
  /** Point on the floor under the ring's centre. */
  x: number;
  z: number;
  u: number;
  v: number;
  /** Unit vector from the ring into the court (world). */
  nx: number;
  nz: number;
}
/** Ring centre to the board's face, and to the pole behind it. */
export const HOOP_BOARD = 0.375;
export const HOOP_POLE = 2.15;
const RING_V = 10.1;
export const HOOPS: readonly Hoop[] = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => {
  const u = a * COURT.hoopU;
  const v = b * RING_V;
  const [x, z] = schoolToWorld(u, v);
  return { x, z, u, v, nx: -b * S, nz: -b * C };
});

/** Where the arc of radius `r` leaves the straight `h` from the axis. */
export const trackCorner = (e: { h: number; r: number }): number => TRACK.cu + Math.sqrt(e.r * e.r - e.h * e.h);
const insideEdge = (u: number, v: number, e: { h: number; r: number }, pad = 0): boolean =>
  Math.abs(v) <= e.h + pad && Math.abs(u) <= TRACK.cu + Math.sqrt(Math.max(0, (e.r + pad) ** 2 - v * v));

/** The oval with everything inside it, the sprint straight and the sand pit. */
const inMainGround = (u: number, v: number, pad = 0): boolean =>
  insideEdge(u, v, TRACK.outer, pad) || (u > 0 && u <= SAND.u1 + pad && v >= -TRACK.outer.h - pad && v <= -TRACK.inner.h + 0.3 + pad);
const inSmallCourt = (u: number, v: number, pad = 0): boolean =>
  Math.abs(u - SMALL_COURT.u) <= SMALL_COURT.halfU + pad && Math.abs(v - SMALL_COURT.v) <= SMALL_COURT.halfV + pad;
const inPlayground = (x: number, z: number): boolean => {
  let inside = false;
  for (let i = 0, j = PLAYGROUND.length - 1; i < PLAYGROUND.length; j = i++) {
    const [xi, zi] = PLAYGROUND[i];
    const [xj, zj] = PLAYGROUND[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};

/** Nothing of the ground lies farther than this from its centre. */
const REACH = 66;
const far = (x: number, z: number): boolean => Math.abs(x - SCHOOL.x) > REACH || Math.abs(z - SCHOOL.z) > REACH;

/** On the grounds (surfaces, the grass inside the track, the sand), grown by `pad` metres. */
export function isInSchoolGround(x: number, z: number, pad = 0): boolean {
  if (far(x, z)) return false;
  const [u, v] = schoolToLocal(x, z);
  if (inMainGround(u, v, pad) || inSmallCourt(u, v, pad)) return true;
  if (inPlayground(x, z)) return true;
  return pad > 0 && [0, 1, 2, 3, 4, 5, 6, 7].some((k) => inPlayground(x + Math.cos((k * Math.PI) / 4) * pad, z + Math.sin((k * Math.PI) / 4) * pad));
}

/** Outlines kept free of tall grass and bushes (world x, z): the oval, the sprint straight, the small court, the playground. */
export const SCHOOL_MOWN: ReadonlyArray<Array<[number, number]>> = (() => {
  const a = Math.asin(TRACK.outer.h / TRACK.outer.r);
  const oval: Array<[number, number]> = [];
  for (const side of [1, -1]) {
    for (let i = 0; i <= 12; i++) {
      const t = -a + (2 * a * i) / 12;
      oval.push(schoolToWorld(side * (TRACK.cu + TRACK.outer.r * Math.cos(t)), side * TRACK.outer.r * Math.sin(t)));
    }
  }
  const box = (u0: number, u1: number, v0: number, v1: number): Array<[number, number]> =>
    [schoolToWorld(u0, v0), schoolToWorld(u1, v0), schoolToWorld(u1, v1), schoolToWorld(u0, v1)];
  const { u, v, halfU, halfV } = SMALL_COURT;
  return [
    oval,
    box(TRACK.cu, SAND.u1, -TRACK.outer.h, -TRACK.inner.h),
    box(u - halfU, u + halfU, v - halfV - 1.2, v + halfV + 1.2),
    PLAYGROUND.map(([x, z]): [number, number] => [x, z]),
  ];
})();

/** Height of the tartan, the track or the rubber above the terrain at (x, z); 0 off them. */
export function schoolSurfaceLift(x: number, z: number): number {
  if (far(x, z)) return 0;
  const [u, v] = schoolToLocal(x, z);
  const hard =
    (Math.abs(u) <= COURT.halfU && Math.abs(v) <= COURT.halfV) ||
    (insideEdge(u, v, TRACK.outer) && !insideEdge(u, v, TRACK.inner)) ||
    (u > TRACK.cu && u <= SPRINT.u1 && v >= -TRACK.outer.h && v <= -TRACK.inner.h) ||
    inSmallCourt(u, v) ||
    inPlayground(x, z);
  return hard ? SCHOOL_LIFT : 0;
}

/** Least-squares plane through the terrain model over the points of `inside`: y = a + b u + c v. */
function fitPlane(u0: number, u1: number, v0: number, v1: number, inside: (u: number, v: number) => boolean): [number, number, number] {
  let n = 0, su = 0, sv = 0, sy = 0, suu = 0, svv = 0, suv = 0, suy = 0, svy = 0;
  for (let u = u0; u <= u1; u += 1.5) {
    for (let v = v0; v <= v1; v += 1.5) {
      if (!inside(u, v)) continue;
      const y = sampleDemHeight(...schoolToWorld(u, v));
      n++; su += u; sv += v; sy += y; suu += u * u; svv += v * v; suv += u * v; suy += u * y; svy += v * y;
    }
  }
  const mu = su / n, mv = sv / n, my = sy / n;
  const a = suu - n * mu * mu, b = suv - n * mu * mv, d = svv - n * mv * mv;
  const p = suy - n * mu * my, q = svy - n * mv * my;
  const det = a * d - b * b;
  const gu = (p * d - q * b) / det;
  const gv = (a * q - b * p) / det;
  return [my - gu * mu - gv * mv, gu, gv];
}
const MAIN_PLANE = fitPlane(-36, 59, -18, 18, (u, v) => inMainGround(u, v));
const SMALL_PLANE = fitPlane(-25, 0, -34, -21, (u, v) => inSmallCourt(u, v));

/** Full over `FLAT` m around the surfaces, gone `FLAT + EASE` m out (short of ul. Staszica's kerb). */
const FLAT = 1;
const EASE = 3.4;
function weight(inside: (pad: number) => boolean): number {
  if (inside(FLAT)) return 1;
  if (!inside(FLAT + EASE)) return 0;
  let lo = FLAT;
  let hi = FLAT + EASE;
  for (let i = 0; i < 6; i++) {
    const m = (lo + hi) / 2;
    if (inside(m)) hi = m;
    else lo = m;
  }
  const t = (hi - FLAT) / EASE;
  return 1 - t * t * (3 - 2 * t);
}

/** The terrain `h` at (x, z), levelled to the ground's planes (they differ from it by under 15 cm). */
export function applySchoolGround(x: number, z: number, h: number): number {
  if (far(x, z)) return h;
  const [u, v] = schoolToLocal(x, z);
  for (const [plane, inside] of [[MAIN_PLANE, inMainGround], [SMALL_PLANE, inSmallCourt]] as const) {
    const w = weight((pad) => inside(u, v, pad));
    if (w > 0) h += (plane[0] + plane[1] * u + plane[2] * v - h) * w;
  }
  return h;
}

/** The sports ground on both maps. `px`: one CSS pixel in metres. */
export function drawSchoolGroundOnMap(ctx: CanvasRenderingContext2D, px: number): void {
  const trackPath = (e: { h: number; r: number }): void => {
    const a = Math.asin(e.h / e.r);
    ctx.beginPath();
    ctx.arc(TRACK.cu, 0, e.r, -a, a);
    ctx.arc(-TRACK.cu, 0, e.r, Math.PI - a, Math.PI + a);
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(SCHOOL.x, SCHOOL.z);
  ctx.rotate(-SCHOOL.rot);
  ctx.fillStyle = '#7fb9dd';
  ctx.fillRect(TRACK.cu, -TRACK.outer.h, SPRINT.u1 - TRACK.cu, TRACK.outer.h - TRACK.inner.h);
  trackPath(TRACK.outer);
  ctx.fill();
  ctx.fillStyle = '#b5dca6';
  trackPath(TRACK.inner);
  ctx.fill();
  ctx.fillStyle = '#ead9ae';
  ctx.fillRect(SAND.u0, SAND.v0, SAND.u1 - SAND.u0, SAND.v1 - SAND.v0);
  ctx.fillStyle = '#7fb9dd';
  ctx.fillRect(SMALL_COURT.u - SMALL_COURT.halfU, SMALL_COURT.v - SMALL_COURT.halfV, SMALL_COURT.halfU * 2, SMALL_COURT.halfV * 2);
  ctx.fillStyle = '#d98a8a';
  ctx.fillRect(-COURT.halfU, -COURT.halfV, COURT.halfU * 2, COURT.halfV * 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = Math.min(0.5, 1.1 * px);
  ctx.strokeRect(-COURT.lineU, -COURT.lineV, COURT.lineU * 2, COURT.lineV * 2);
  ctx.beginPath();
  ctx.moveTo(0, -COURT.lineV);
  ctx.lineTo(0, COURT.lineV);
  ctx.stroke();
  ctx.restore();
}
