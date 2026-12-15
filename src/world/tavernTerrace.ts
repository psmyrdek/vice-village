import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ColliderBox, VENUES, getTerrainHeight, registerRaisedStrip } from './mapData';
import { MatchScreen } from './matchScreen';
import { dustWithSnow } from './SnowCover';

/**
 * Tawerna u Jerrego on the beach of Zarzecze, at its real place and size (GUGiK orthophoto): the
 * long bar, the open pavilion beside it with tables under a tin roof, the gate with the carved
 * board and an old windsurfing board on top at the north end, the hut at the south end and the
 * fenced terrace towards the lake. Under the roof hangs a screen with a football match: people
 * come to watch (Villagers.ts takes the places from here), and one place at every table facing
 * the screen is the player's (TERRACE_PLAYER_SEATS, "Oglądaj" in main.ts).
 *
 * Everything is laid out in the tavern's own frame: u towards the lake, v along the building to
 * the south, metres from the middle of the pavilion.
 */
const OX = 477.3;
const OZ = 31;
const TURN = 0.227;
const COS = Math.cos(TURN);
const SIN = Math.sin(TURN);

export const tavernToWorld = (u: number, v: number): [number, number] => [OX + u * COS + v * SIN, OZ - u * SIN + v * COS];
const toLocal = (x: number, z: number): [number, number] => {
  const dx = x - OX;
  const dz = z - OZ;
  return [dx * COS - dz * SIN, dx * SIN + dz * COS];
};
const ground = (u: number, v: number): number => getTerrainHeight(...tavernToWorld(u, v));

const BAR = { u0: -6.9, u1: -3.2, v0: -14.4, v1: 5.9 };
const HALL = { u0: -3.2, u1: 3.05, v0: -5.8, v1: 5.95 };
const HUT = { u0: -6.4, u1: -3.4, v0: 6.4, v1: 11.7 };
const GATE = { u: 0.2, v: -9 };
/** The railing round the terrace, from the gate along the lake side to the hut. */
const FENCE: ReadonlyArray<readonly [number, number]> = [[1.85, -9], [3.05, -5.8], [3.05, -4.5], [6.9, -0.2], [9.2, 3.4], [5, 11.2], [-3.4, 11.2]];
/** The whole site, for the plants that keep out of it. */
const SITE: ReadonlyArray<readonly [number, number]> = [[BAR.u0, BAR.v0], [BAR.u1, BAR.v0], [BAR.u1, GATE.v - 0.6], ...FENCE, [HUT.u1, HUT.v1], [HUT.u0, HUT.v1]];
export const TAVERN_FOOTPRINT: Array<[number, number]> = SITE.map(([u, v]) => tavernToWorld(u, v));

/** Trodden ground in front of the gate. */
export const TAVERN_PATH: Array<[number, number]> = ([[-3, -12.6], [2.6, -12.6], [2, -8.5], [-3, -8.5]] as const).map(([u, v]) => tavernToWorld(u, v));

/** Within `pad` metres of the site. */
export function isNearTavern(x: number, z: number, pad = 0): boolean {
  const [u, v] = toLocal(x, z);
  if (u < BAR.u0 - pad || u > 9.2 + pad || v < BAR.v0 - pad || v > HUT.v1 + pad) return false;
  let inside = false;
  let near = Infinity;
  for (let i = 0, j = SITE.length - 1; i < SITE.length; j = i++) {
    const [ax, ay] = SITE[j];
    const [bx, by] = SITE[i];
    if (by > v !== ay > v && u < ((ax - bx) * (v - by)) / (ay - by) + bx) inside = !inside;
    const t = THREE.MathUtils.clamp(((u - ax) * (bx - ax) + (v - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2), 0, 1);
    near = Math.min(near, Math.hypot(u - ax - (bx - ax) * t, v - ay - (by - ay) * t));
  }
  return inside || near <= pad;
}

/** Map buildings this file draws (the pavilion's roof, the bar and the hut). */
export const isTavernBuilding = (b: { x: number; z: number }): boolean => isNearTavern(b.x, b.z);

/** The match is on between these hours. */
export const TERRACE_HOURS: readonly [number, number] = [11, 23.5];

/** The floor: level, a step above the highest ground under the pavilion. */
export const TERRACE_Y = (() => {
  let y = -Infinity;
  for (let u = HALL.u0; u <= HALL.u1; u += 0.5) for (let v = HALL.v0; v <= HALL.v1; v += 0.5) y = Math.max(y, ground(u, v));
  return y + 0.14;
})();

const SCREEN = { u: 0, v: 5.4, w: 3.2, h: 1.8, bottom: 1.32 };
const BENCH = { w: 2.1, h: 0.46, off: 0.74 };
/** Tables under the roof, in front of the screen. */
const TABLES: ReadonlyArray<readonly [number, number]> = [1.9, -0.9, -3.7].flatMap((v) => [[-1.6, v], [1.6, v]] as const);
/** Tables out on the terrace, along the lake. */
const LAKE_TABLES: ReadonlyArray<readonly [number, number]> = [[6.1, 2.6], [5, 7.2], [1.2, 8.8]];

/** A place to sit or stand: world position, height, heading. */
export interface TavernPlace {
  x: number;
  y: number;
  z: number;
  heading: number;
}
const TO_SCREEN = Math.PI + TURN;
const TO_LAKE = TURN - Math.PI / 2;
const place = (u: number, v: number, heading: number, y = TERRACE_Y): TavernPlace => {
  const [x, z] = tavernToWorld(u, v);
  return { x, y, z, heading };
};
const SEAT_Y = TERRACE_Y + BENCH.h;
/** Those watching the match. */
export const TERRACE_SEATS = TABLES.flatMap(([u, v]) => [-0.72, 0.72].map((d) => place(u + d, v - BENCH.off, TO_SCREEN, SEAT_Y)));
export const TERRACE_STANDS = [place(-2.5, -5.3, TO_SCREEN), place(2.45, -5.4, TO_SCREEN)];
/** The middle of each bench facing the screen: nobody else sits there. */
export const TERRACE_PLAYER_SEATS = TABLES.map(([u, v]) => ({ u, v: v - BENCH.off, ...place(u, v - BENCH.off, TO_SCREEN, SEAT_Y) }));
/** Those looking out over the lake. */
export const TAVERN_LAKE_SEATS = LAKE_TABLES.flatMap(([u, v]) => [-0.5, 0.45].map((d) => place(u - BENCH.off, v + d, TO_LAKE, SEAT_Y)));
/** The screen's picture: its centre and size. */
export const TERRACE_SCREEN = { u: SCREEN.u, v: SCREEN.v, y: TERRACE_Y + SCREEN.bottom + SCREEN.h / 2, w: SCREEN.w, h: SCREEN.h };

/** The table under the roof within `reach` of (x, z), and how far it is. */
export function terraceSeatNear(x: number, z: number, reach: number): { seat: number; d: number } | null {
  const [u, v] = toLocal(x, z);
  if (u < HALL.u0 || u > HALL.u1 || v < HALL.v0 || v > HALL.v1) return null;
  let best: { seat: number; d: number } | null = null;
  TABLES.forEach(([tu, tv], seat) => {
    const d = Math.hypot(Math.max(0, Math.abs(u - tu) - BENCH.w / 2), Math.max(0, Math.abs(v - tv) - BENCH.off - 0.15));
    if (d < reach && (!best || d < best.d)) best = { seat, d };
  });
  return best;
}

export interface TavernTerrace {
  group: THREE.Group;
  colliders: ColliderBox[];
  /** Brighten after dark with the windows. */
  lightMaterials: THREE.MeshStandardMaterial[];
  screen: MatchScreen;
}

/** The carved board over the gate. */
function boardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 144;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#b5702c';
  c.fillRect(0, 0, 1024, 144);
  for (let i = 0; i < 90; i++) {
    c.fillStyle = ['rgba(70,38,14,0.22)', 'rgba(226,150,74,0.25)', 'rgba(60,52,46,0.25)'][i % 3];
    c.fillRect((i * 283) % 1024, (i * 37) % 144, 90 + ((i * 71) % 260), 1 + (i % 3));
  }
  c.fillStyle = '#1d130b';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = '500 104px "Trebuchet MS", "Segoe UI", sans-serif';
  c.fillText(VENUES.tavern.sign, 512, 78, 960);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function buildTavernTerrace(): TavernTerrace {
  const group = new THREE.Group();
  group.name = 'tavern-terrace';
  group.position.set(OX, 0, OZ);
  group.rotation.y = TURN;
  const colliders: ColliderBox[] = [];
  const Y = TERRACE_Y;
  type Parts = THREE.BufferGeometry[];
  const floor: Parts = [], wood: Parts = [], dark: Parts = [], blue: Parts = [], white: Parts = [], wall: Parts = [];
  const tin: Parts = [], rust: Parts = [], red: Parts = [], leaf: Parts = [], bloom: Parts = [], bulbs: Parts = [], green: Parts = [], trunks: Parts = [];
  /** A box by its middle and size, in the tavern's frame. */
  const box = (to: Parts, u: number, y: number, v: number, w: number, h: number, d: number): void => {
    to.push(new THREE.BoxGeometry(w, h, d).translate(u, y, v));
  };
  /** A bar of section a x b from one point to another. */
  const beam = (to: Parts, p: [number, number, number], q: [number, number, number], a: number, b = a): void => {
    const from = new THREE.Vector3(...p);
    const way = new THREE.Vector3(...q).sub(from);
    const L = way.length();
    const yaw = Math.atan2(way.x, way.z);
    const g = new THREE.BoxGeometry(a, b, L).rotateX(-Math.asin(way.y / L)).rotateY(yaw);
    to.push(g.translate(p[0] + way.x / 2, p[1] + way.y / 2, p[2] + way.z / 2));
  };
  /** Solid rectangle; the colliders are square to the map, so a long one is cut into short pieces. */
  const solid = (u0: number, u1: number, v0: number, v1: number, topY?: number): void => {
    const nu = Math.ceil((u1 - u0) / 1.3);
    const nv = Math.ceil((v1 - v0) / 1.3);
    for (let i = 0; i < nu; i++) {
      for (let k = 0; k < nv; k++) {
        const du = (u1 - u0) / nu;
        const dv = (v1 - v0) / nv;
        const [x, z] = tavernToWorld(u0 + (i + 0.5) * du, v0 + (k + 0.5) * dv);
        const hx = (du * COS + dv * SIN) / 2;
        const hz = (du * SIN + dv * COS) / 2;
        colliders.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, label: VENUES.tavern.name, ...(topY === undefined ? {} : { topY }) });
      }
    }
  };

  // --- The floor: boards across, out to the railing on the lake side
  const edge = (v: number): number => {
    let u = HALL.u1;
    for (let i = 2; i < 5; i++) {
      const [a, b] = [FENCE[i], FENCE[i + 1]];
      if (v >= a[1] && v <= b[1]) u = a[0] + ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]);
    }
    return u;
  };
  const vEnd = FENCE[5][1];
  const strip = (u0: number, u1: number, v0: number, v1: number, y0: number, y1: number): void => {
    const [x1, z1] = tavernToWorld((u0 + u1) / 2, v0);
    const [x2, z2] = tavernToWorld((u0 + u1) / 2, v1);
    registerRaisedStrip(x1, z1, x2, z2, (u1 - u0) / 2, 0.1, true, true, 'core', { y1: y0, y2: y1, cross: 0, nx: COS, nz: -SIN });
  };
  const boards = Math.round((vEnd - HALL.v0) / 0.3);
  const bd = (vEnd - HALL.v0) / boards;
  for (let i = 0; i < boards; i++) {
    const v = HALL.v0 + (i + 0.5) * bd;
    const u1 = edge(v);
    box(floor, (HALL.u0 + u1) / 2, Y - 0.04 - (i % 2) * 0.006, v, u1 - HALL.u0, 0.08, bd - 0.015);
  }
  strip(HALL.u0, HALL.u1, HALL.v0, vEnd, Y, Y);
  const cuts = Math.round((vEnd - FENCE[2][1]) / 0.9);
  for (let i = 0; i < cuts; i++) {
    const v0 = FENCE[2][1] + ((vEnd - FENCE[2][1]) * i) / cuts;
    const v1 = FENCE[2][1] + ((vEnd - FENCE[2][1]) * (i + 1)) / cuts;
    strip(HALL.u1 - 0.05, Math.max(edge(v0 + 0.01), edge(v1 - 0.01)), v0, v1, Y, Y);
  }
  // The way in from the gate: gravel ground, then a ramp of boards up to the floor
  const rampV = HALL.v0 - 1.6;
  const rampY = Math.max(ground(GATE.u - 1.5, rampV), ground(GATE.u, rampV), ground(GATE.u + 1.5, rampV)) + 0.02;
  beam(floor, [GATE.u, rampY - 0.03, rampV], [GATE.u, Y - 0.03, HALL.v0 + 0.02], 3.2, 0.06);
  strip(GATE.u - 1.6, GATE.u + 1.6, rampV, HALL.v0, rampY, Y);
  // Piles and a skirting beam where the beach falls away under the floor
  for (let i = 2; i < FENCE.length - 1; i++) {
    const [a, b] = [FENCE[i], FENCE[i + 1]];
    beam(dark, [a[0], Y - 0.2, a[1]], [b[0], Y - 0.2, b[1]], 0.14, 0.26);
  }
  for (let v = -3.6; v < vEnd; v += 2.4) {
    for (let u = HALL.u0 + 0.3; u < edge(v); u += 2.2) {
      const h = Y - 0.1 - ground(u, v) + 0.6;
      if (h > 0.8) box(dark, u, Y - 0.1 - h / 2, v, 0.18, h, 0.18);
    }
  }

  // --- Railing: posts with two blue rails, white pickets beside the gate
  for (let i = 0; i < FENCE.length - 1; i++) {
    const [a, b] = [FENCE[i], FENCE[i + 1]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.ceil(L / 1.5);
    const base = (u: number, v: number): number => (i === 0 ? ground(u, v) : Y);
    for (let k = 0; k < n; k++) {
      const p: [number, number] = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      const q: [number, number] = [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n];
      for (const y of [1.02, 0.55]) beam(blue, [p[0], base(...p) + y, p[1]], [q[0], base(...q) + y, q[1]], 0.06, 0.1);
      box(dark, p[0], base(...p) + 0.5, p[1], 0.09, 1.1, 0.09);
    }
    // (short pieces: the colliders are square to the map and the railing is not)
    const m = Math.ceil(L / 0.4);
    for (let k = 0; k < m; k++) {
      const u = a[0] + ((b[0] - a[0]) * (k + 0.5)) / m;
      const v = a[1] + ((b[1] - a[1]) * (k + 0.5)) / m;
      solid(u - 0.16, u + 0.16, v - 0.16, v + 0.16);
    }
  }
  const pickets = (u0: number, u1: number): void => {
    for (let u = u0 + 0.06; u < u1; u += 0.15) box(white, u, ground(u, GATE.v) + 0.42 + 0.06 * Math.sin(u * 9), GATE.v, 0.1, 0.95, 0.03);
    for (const y of [0.25, 0.68]) box(white, (u0 + u1) / 2, ground((u0 + u1) / 2, GATE.v) + y, GATE.v + 0.03, u1 - u0, 0.07, 0.03);
    solid(u0, u1, GATE.v - 0.08, GATE.v + 0.08);
  };
  pickets(BAR.u1, GATE.u - 1.6);

  // --- Tin roofs: sheets across the slope, bleached blue with bands of rust
  /** A roof slope between two eaves lines (u, height), `v0` to `v1`. */
  const slope = (ua: number, ya: number, ub: number, yb: number, v0: number, v1: number, sheets: Parts = tin, bands: Parts = rust): void => {
    const n = Math.round((v1 - v0) / 0.55);
    const d = (v1 - v0) / n;
    for (let i = 0; i < n; i++) {
      const v = v0 + (i + 0.5) * d;
      const lift = (i % 2) * 0.025;
      const g = new THREE.BoxGeometry(Math.hypot(ub - ua, yb - ya), 0.04, d).rotateZ(Math.atan2(yb - ya, ub - ua));
      (i % 2 ? sheets : i % 4 ? bands : sheets).push(g.translate((ua + ub) / 2, (ya + yb) / 2 + lift, v));
    }
  };
  const eave = Y + 3.15;
  const ridge = Y + 3.95;
  const RU = -1;
  slope(HALL.u0 - 0.05, eave + 0.1, RU, ridge, HALL.v0 - 0.3, HALL.v1 + 0.3);
  slope(RU, ridge, HALL.u1 + 0.4, eave - 0.1, HALL.v0 - 0.3, HALL.v1 + 0.3);
  // Its frame: posts with braces, beams along and across
  const hallPosts = [HALL.v0 + 0.1, -2.35, 0.5, HALL.v1 - 0.1];
  for (const v of hallPosts) {
    for (const u of [HALL.u0 + 0.12, HALL.u1 - 0.1]) {
      box(dark, u, (Y + eave) / 2 - 0.3, v, 0.16, eave - Y + 0.6, 0.16);
      if (u > 0) solid(u - 0.1, u + 0.1, v - 0.1, v + 0.1);
      const s = u > 0 ? -1 : 1;
      beam(dark, [u, eave - 0.95, v], [u + s * 0.75, eave - 0.1, v], 0.1);
    }
    beam(dark, [HALL.u0, eave - 0.06, v], [HALL.u1, eave - 0.06, v], 0.12, 0.16);
    beam(dark, [RU, eave, v], [RU, ridge - 0.08, v], 0.12);
  }
  for (const u of [HALL.u0 + 0.12, HALL.u1 - 0.1]) beam(dark, [u, eave - 0.02, HALL.v0 - 0.25], [u, eave - 0.02, HALL.v1 + 0.25], 0.14, 0.16);
  beam(dark, [RU, ridge - 0.1, HALL.v0 - 0.25], [RU, ridge - 0.1, HALL.v1 + 0.25], 0.12, 0.16);

  // --- The bar: board walls, a serving hatch with a counter towards the tables
  const barTop = Y + 2.55;
  const barFoot = Math.min(ground(BAR.u0, BAR.v0), ground(BAR.u1, BAR.v0), ground(BAR.u0, BAR.v1), ground(BAR.u1, BAR.v1)) - 0.5;
  const bu = (BAR.u0 + BAR.u1) / 2;
  box(wall, bu, (barTop + barFoot) / 2, (BAR.v0 + BAR.v1) / 2, BAR.u1 - BAR.u0 - 0.1, barTop - barFoot, BAR.v1 - BAR.v0);
  for (let v = BAR.v0 + 0.5; v < BAR.v1; v += 1) box(dark, BAR.u1 - 0.04, (barTop + Y) / 2, v, 0.03, barTop - Y, 0.05);
  slope(BAR.u0 - 0.3, barTop - 0.05, BAR.u1 + 0.1, barTop + 0.5, BAR.v0 - 0.25, BAR.v1 + 0.2);
  box(dark, BAR.u1 - 0.03, Y + 1.62, -1.2, 0.06, 1.05, 4.4);
  box(wood, BAR.u1 + 0.1, Y + 1.06, -1.2, 0.4, 0.07, 4.7);
  beam(blue, [BAR.u1 + 0.02, Y + 2.2, -3.4], [BAR.u1 + 0.02, Y + 2.2, 1], 0.06, 0.12);
  solid(BAR.u0, BAR.u1 + 0.1, BAR.v0, BAR.v1, barTop + 0.4);
  // The hut
  const hutFoot = Math.min(ground(HUT.u0, HUT.v1), ground(HUT.u1, HUT.v1)) - 0.5;
  box(wall, (HUT.u0 + HUT.u1) / 2, (Y + 2.1 + hutFoot) / 2, (HUT.v0 + HUT.v1) / 2, HUT.u1 - HUT.u0 - 0.2, Y + 2.1 - hutFoot, HUT.v1 - HUT.v0 - 0.2);
  slope(HUT.u0 - 0.1, Y + 2.1, HUT.u1 + 0.15, Y + 2.45, HUT.v0, HUT.v1 + 0.1, red, red);
  solid(HUT.u0, HUT.u1, HUT.v0, HUT.v1, Y + 2.4);

  // --- Tables with benches on both sides, mugs on top
  const table = (u: number, v: number, along: boolean): void => {
    // `along`: the benches stand along the building, for those looking at the lake
    const put = (to: Parts, a: number, y: number, b: number, w: number, h: number, d: number): void =>
      along ? box(to, u + b, y, v + a, d, h, w) : box(to, u + a, y, v + b, w, h, d);
    put(wood, 0, Y + 0.75, 0, BENCH.w, 0.06, 0.68);
    for (const s of [-1, 1]) {
      put(wood, 0, Y + BENCH.h - 0.025, s * BENCH.off, BENCH.w, 0.05, 0.3);
      for (const e of [-0.85, 0.85]) put(dark, e, Y + (BENCH.h - 0.05) / 2, s * BENCH.off, 0.07, BENCH.h - 0.05, 0.24);
      put(dark, s * 0.85, Y + 0.36, 0, 0.07, 0.72, 0.56);
    }
    for (const e of [-0.68, 0.04, 0.76]) {
      const g = new THREE.CylinderGeometry(0.045, 0.04, 0.14, 8);
      white.push(along ? g.translate(u - 0.18, Y + 0.85, v + e) : g.translate(u + e, Y + 0.85, v - 0.18));
    }
    const [hu, hv] = along ? [BENCH.off + 0.15, BENCH.w / 2] : [BENCH.w / 2, BENCH.off + 0.15];
    solid(u - hu, u + hu, v - hv, v + hv);
  };
  for (const [u, v] of TABLES) table(u, v, false);
  for (const [u, v] of LAKE_TABLES) table(u, v, true);

  // --- The gate: two trunks, the carved board, an old windsurfing board on top, a ship's lantern
  const gy = ground(GATE.u, GATE.v);
  for (const s of [-1, 1]) {
    const u = GATE.u + s * 1.6;
    trunks.push(new THREE.CylinderGeometry(0.13, 0.16, 4.9, 9).translate(u, gy + 1.95, GATE.v));
    solid(u - 0.15, u + 0.15, GATE.v - 0.15, GATE.v + 0.15);
    // Hanging baskets
    leaf.push(new THREE.IcosahedronGeometry(0.34, 1).scale(1, 0.75, 1).translate(u + s * 0.5, gy + 2.2, GATE.v - 0.1));
    beam(dark, [u + s * 0.5, gy + 2.3, GATE.v - 0.1], [u + s * 0.5, gy + 2.86, GATE.v - 0.1], 0.02);
    for (let i = 0; i < 12; i++) {
      const a = i * 2.4;
      bloom.push(new THREE.IcosahedronGeometry(0.055, 0).translate(u + s * 0.5 + Math.cos(a) * 0.32, gy + 2.14 + (i % 4) * 0.09, GATE.v - 0.1 + Math.sin(a) * 0.32));
    }
  }
  const signY = gy + 3.1;
  box(wood, GATE.u, signY, GATE.v - 0.17, 4.3, 0.58, 0.07);
  white.push(new THREE.SphereGeometry(1, 18, 8).scale(2.5, 0.09, 0.33).rotateZ(-0.03).translate(GATE.u, gy + 4.45, GATE.v));
  dark.push(new THREE.BoxGeometry(0.3, 0.42, 0.03).translate(GATE.u + 1.95, gy + 4.27, GATE.v), new THREE.BoxGeometry(0.16, 0.7, 0.04).translate(GATE.u + 0.4, gy + 4.1, GATE.v));
  beam(dark, [GATE.u - 1.6, gy + 4.1, GATE.v], [GATE.u - 1.0, gy + 4.1, GATE.v], 0.05);
  green.push(new THREE.CylinderGeometry(0.13, 0.13, 0.1, 10).translate(GATE.u - 1.05, gy + 3.98, GATE.v), new THREE.CylinderGeometry(0.13, 0.13, 0.1, 10).translate(GATE.u - 1.05, gy + 3.66, GATE.v));
  bulbs.push(new THREE.CylinderGeometry(0.09, 0.09, 0.24, 10).translate(GATE.u - 1.05, gy + 3.82, GATE.v));
  // A blue board leaning by the gate
  blue.push(new THREE.SphereGeometry(1, 12, 8).scale(0.26, 1.25, 0.05).rotateX(0.08).translate(GATE.u + 2.05, gy + 1.2, GATE.v - 0.05));
  // Bulbs under the eaves and round the terrace
  for (let v = HALL.v0 + 0.5; v < HALL.v1; v += 1.1) for (const u of [HALL.u0 + 0.35, HALL.u1 - 0.05]) bulbs.push(new THREE.SphereGeometry(0.05, 6, 5).translate(u, eave - 0.2, v));
  for (let i = 3; i < 6; i++) {
    const [a, b] = [FENCE[i], FENCE[i + 1]];
    box(dark, a[0], Y + 1.3, a[1], 0.1, 2.6, 0.1);
    if (i === 5) box(dark, b[0] + 0.1, Y + 1.3, b[1], 0.1, 2.6, 0.1);
    const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.8);
    const sag = (t: number): number => Y + 2.55 - 1.4 * t * (1 - t);
    for (let k = 0; k < n; k++) {
      const [t, t2] = [k / n, (k + 1) / n];
      const at = (s: number): [number, number, number] => [a[0] + (b[0] - a[0]) * s, sag(s), a[1] + (b[1] - a[1]) * s];
      beam(dark, at(t), at(t2), 0.02);
      if (k > 0) bulbs.push(new THREE.SphereGeometry(0.045, 6, 5).translate(...at(t)));
    }
  }

  // --- The screen, hung from the roof's frame at the far end
  const sy = TERRACE_SCREEN.y;
  box(dark, SCREEN.u, sy, SCREEN.v + 0.07, SCREEN.w + 0.16, SCREEN.h + 0.16, 0.1);
  for (const s of [-1.2, 1.2]) beam(dark, [SCREEN.u + s, sy + SCREEN.h / 2, SCREEN.v + 0.07], [SCREEN.u + s, eave + 0.35, SCREEN.v + 0.07], 0.06);
  for (const s of [-1, 1]) {
    box(dark, SCREEN.u + s * (SCREEN.w / 2 + 0.14), (Y + sy) / 2, SCREEN.v + 0.07, 0.1, sy - Y, 0.1);
    solid(SCREEN.u + s * (SCREEN.w / 2 + 0.14) - 0.08, SCREEN.u + s * (SCREEN.w / 2 + 0.14) + 0.08, SCREEN.v, SCREEN.v + 0.15);
  }

  const add = (name: string, parts: Parts, mat: THREE.MeshStandardMaterial, opts: { snow?: boolean; shadow?: boolean } = {}): void => {
    const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
    const mesh = new THREE.Mesh(mergeGeometries(flat), mat);
    for (const p of [...parts, ...flat]) p.dispose();
    if (opts.snow) dustWithSnow(mat);
    mesh.name = `tavern-${name}`;
    mesh.castShadow = mesh.receiveShadow = opts.shadow ?? true;
    group.add(mesh);
  };
  const std = (color: number, roughness = 0.86, metalness = 0): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  add('floor', floor, std(0x8d6f50));
  add('wood', wood, std(0xa56a3a));
  add('trunks', trunks, std(0x8b8177));
  add('frame', dark, std(0x3a2a20));
  add('blue', blue, std(0x2f7fb5, 0.6));
  add('white', white, std(0xe9ebe6, 0.6));
  add('walls', wall, std(0x6f5238));
  add('tin', tin, std(0xa9c2cf, 0.5, 0.25), { snow: true });
  add('rust', rust, std(0x94583a, 0.85), { snow: true });
  add('hut-roof', red, std(0x8c2f27, 0.7), { snow: true });
  add('leaves', leaf, std(0x3f7a35));
  add('flowers', bloom, std(0xc64aa5), { shadow: false });
  add('lantern', green, std(0x1f4d3a, 0.5));
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xfff1cf, emissive: 0xffc766, emissiveIntensity: 0.04, roughness: 0.4 });
  add('bulbs', bulbs, bulbMat, { shadow: false });

  const board = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 0.54), new THREE.MeshStandardMaterial({ map: boardTexture(), roughness: 0.8 }));
  board.name = 'tavern-board';
  board.position.set(GATE.u, signY, GATE.v - 0.21);
  board.rotation.y = Math.PI;
  group.add(board);

  const [sx, sz] = tavernToWorld(SCREEN.u, SCREEN.v);
  const screen = new MatchScreen(sx, sy, sz);
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), new THREE.MeshBasicMaterial({ map: screen.texture }));
  panel.name = 'match-screen';
  panel.position.set(SCREEN.u, sy, SCREEN.v);
  panel.rotation.y = Math.PI;
  group.add(panel);

  return { group, colliders, lightMaterials: [bulbMat], screen };
}
