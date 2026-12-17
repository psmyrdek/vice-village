import * as THREE from 'three';
import { getTerrainHeight } from './mapData';
import { corridorById, summitPad } from './corridors';
import type { JobStep } from './StreamScheduler';
import {
  KOCIERZ_COURT_PARKING,
  KOCIERZ_FORECOURT,
  KOCIERZ_GATE_PARKING,
  KOCIERZ_HOTEL,
  KOCIERZ_HOTEL_PARKING,
  KOCIERZ_PASS_PARKING,
  KOCIERZ_POOL_DECK,
  KOCIERZ_TENNIS,
  type Pt,
} from './summitFootprints';
import { DARK_WOOD, type Parts, type SummitArea, type V3, WOOD, boundsOf } from './summitParts';

/**
 * Przełęcz Kocierska (718 m): the pass where the game's road ends, and the hotel complex on the
 * ridge west of it.
 *
 * Positions and outlines: OpenStreetMap (way ids in summitFootprints.ts and below) and the GUGiK
 * orthophoto (PZGIK/ORTO, 3.4 to 6 px/m), which shows the hotel's two long shingled wings with a
 * cross block between them, its forecourt with a round bed, car parks, the open-air pool, and two
 * tennis courts, one under a white air dome. The hotel's look (steep dark shingles down to the
 * ground floor, timber gables, rows of small dormers, a stone chimney) is from photos on Wikimedia
 * Commons, its heights from the GUGiK LiDAR (1 m surface model). The pass has a gravel car park on
 * the inside of the bend, the telecom mast (50 m on the LiDAR; OSM says 32) in its
 * fence (OSM node 5860469960) and the red and black trails (Mały Szlak Beskidzki; Targanice).
 * The "Baciarska Chata" inn by the gate burnt down in January 2026 (Polish Wikipedia) and is gone
 * from OSM: its plot is left empty.
 * Not measured, set by eye: furniture, lamps, the pool slide.
 */

const SHINGLE = 0x4a433c;
const SHINGLE_EDGE = 0x38322c;
const PLASTER = 0xd8d2bd;
const TIMBER = 0xa8672f;
const ASPHALT = 0x6f7175;
const GRAVEL = 0xa99f8b;

/**
 * A long wing under one steep roof from a to b (ridge line, world), `width` across: plastered
 * storeys up to the eaves (heights over `floor`), shingles, timber gables, dormers on both slopes.
 */
function* wing(p: Parts, a: Pt, b: Pt, width: number, floor: number, eave: number, ridge: number, dormers: number, over: number): JobStep {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  p.at(a[0], floor, a[1], Math.atan2(b[0] - a[0], b[1] - a[1]));
  const hw = width / 2;
  const low = Math.min(...p.rect(-hw, hw, 0, len).map(([x, z]) => getTerrainHeight(x, z))) - floor - 0.8;
  p.box(width, eave - low, len, 0, (eave + low) / 2, len / 2, PLASTER);
  // Roof slopes running out past the walls by `over`, and their dark underside
  const slope = (ridge - eave) / hw;
  const ex = hw + over;
  const ey = eave - over * slope;
  const z0 = -0.9;
  const z1 = len + 0.9;
  for (const s of [-1, 1]) {
    const lowA: V3 = [s * ex, ey, z0];
    const lowB: V3 = [s * ex, ey, z1];
    const topA: V3 = [0, ridge, z0];
    const topB: V3 = [0, ridge, z1];
    if (s > 0) p.quad(lowA, topA, topB, lowB, SHINGLE).quad(lowB, topB, topA, lowA, SHINGLE_EDGE);
    else p.quad(lowB, topB, topA, lowA, SHINGLE).quad(lowA, topA, topB, lowB, SHINGLE_EDGE);
    // Courses of shingles read as thin shadow lines
    for (let k = 1; k < 9; k++) {
      const f = k / 9;
      p.box(0.05, 0.05, z1 - z0, s * ex * (1 - f), ey + (ridge - ey) * f + 0.03, (z0 + z1) / 2, SHINGLE_EDGE);
    }
    p.box(0.22, 0.22, z1 - z0, s * (ex - 0.1), ey + 0.02, (z0 + z1) / 2, SHINGLE_EDGE);
  }
  p.box(0.4, 0.3, z1 - z0, 0, ridge, (z0 + z1) / 2, SHINGLE_EDGE);
  yield;
  // Gables: timber above the ground floor, two rows of windows
  for (const [z, s] of [[0, -1], [len, 1]]) {
    const zz = z + s * 0.02;
    const L: V3 = [-hw, eave, zz];
    const R: V3 = [hw, eave, zz];
    const T: V3 = [0, ridge - 0.1, zz];
    if (s > 0) p.tri(L, R, T, TIMBER);
    else p.tri(R, L, T, TIMBER);
    for (let y = eave - 1.35; y > 1; y -= 2.9) for (const x of [-1.6, 1.6]) p.box(1.3, 1.25, 0.1, x * (hw / 5), y, zz + s * 0.03, 0xffffff, 'window');
    for (const [y, n] of [[eave + 0.7, 3], [eave + 3.6, 2]]) {
      // Only where the gable is wide enough for the row
      if (((ridge - 0.1 - y - 1.4) / (ridge - eave)) * hw < (n - 1) * 1.15 + 0.7) continue;
      for (let i = 0; i < n; i++) {
        const x = (i - (n - 1) / 2) * 2.3;
        p.box(1.3, 1.4, 0.08, x, y + 0.6, zz + s * 0.03, 0xe9d9a8).box(1.05, 1.15, 0.1, x, y + 0.6, zz + s * 0.04, 0xffffff, 'window');
      }
    }
  }
  // Ground floor windows with ochre shutters
  const n = Math.floor(len / 3.4);
  for (let i = 0; i < n; i++) {
    const z = ((i + 0.5) / n) * len;
    for (const s of [-1, 1]) {
      for (let y = eave - 1.35; y > 1; y -= 2.9) {
        p.box(0.1, 1.25, 1.3, s * hw, y, z, 0xffffff, 'window');
        for (const d of [-0.9, 0.9]) p.box(0.1, 1.3, 0.45, s * (hw + 0.01), y, z + d, 0xc98f2e);
      }
    }
    if (i % 8 === 7) yield;
  }
  // Dormers: small round-headed ones in a row, as along the long wing
  for (const s of [-1, 1]) {
    for (const [row, f] of [[0, 0.28], [1, 0.58]]) {
      for (let i = 0; i < dormers; i++) {
        const z = ((i + 0.5 + row * 0.25) / (dormers + 0.5)) * len;
        const x = s * ex * (1 - f);
        const y = ey + (ridge - ey) * f;
        p.box(1.7, 1.15, 1.5, x - s * 0.5, y + 0.45, z, TIMBER);
        p.box(0.06, 0.8, 1.05, x + s * 0.36, y + 0.48, z, 0xffffff, 'window');
        p.geo(new THREE.CylinderGeometry(0.95, 0.95, 2.1, 8, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2), x - s * 0.6, y + 0.95, z, SHINGLE_EDGE, 'body', 0, Math.PI / 2, 0);
      }
      yield;
    }
  }
}

function* hotel(p: Parts): JobStep {
  // Ridges, eaves and the step in the long roof: GUGiK LiDAR, 1 m surface model minus ground
  const mid = (a: Pt, b: Pt): number => getTerrainHeight((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  const step: Pt = [10200, -6581.2];
  const east: [Pt, Pt] = [[10172.5, -6622.5], [10214.4, -6553.8]];
  const fe = mid(...east);
  yield* wing(p, east[0], step, 13.8, fe, 7.8, 16, 9, 1.9);
  yield* wing(p, step, east[1], 13.4, fe, 5.6, 13.1, 5, 1.7);
  const west: [Pt, Pt] = [[10148.1, -6606.2], [10169.4, -6570]];
  const fw = mid(...west);
  yield* wing(p, west[0], west[1], 9.4, fw, 3.1, 7.4, 7, 1.2);
  yield* wing(p, [10131.9, -6613.1], [10138.5, -6599], 7.4, mid([10131.9, -6613.1], [10138.5, -6599]), 3.2, 6.6, 0, 0.8);
  const cross: [Pt, Pt] = [[10168.5, -6572.4], [10187, -6585.2]];
  yield* wing(p, cross[0], cross[1], 9.6, mid(...cross), 4.4, 10, 0, 1);
  // Entrance gable towards the forecourt
  yield* wing(p, [10196.5, -6573.5], [10190, -6567.3], 6.4, getTerrainHeight(10192, -6569), 4.4, 8.8, 0, 0.7);
  // Flat roofs: the restaurant between the wings, the long wing's east annex
  p.at(0, 0, 0);
  const inner: Pt[] = [[10163.7, -6588.7], [10174, -6599], [10187, -6586], [10172, -6577]];
  const annex: Pt[] = [[10207.5, -6586.5], [10220.5, -6566.5], [10214.5, -6562.8], [10201.5, -6582.8]];
  for (const [poly, up] of [[inner, 3.7], [annex, 5.3]] as Array<[Pt[], number]>) {
    const top = Math.max(...poly.map(([x, z]) => getTerrainHeight(x, z))) + up;
    // Outline turned so its walls face out, whichever way it was listed
    const area = poly.reduce((s, [x, z], i) => s + x * poly[(i + 1) % 4][1] - poly[(i + 1) % 4][0] * z, 0);
    const ring = area > 0 ? [...poly].reverse() : poly;
    for (let i = 0; i < 4; i++) {
      const u = ring[i];
      const v = ring[(i + 1) % 4];
      p.quad([u[0], getTerrainHeight(...u) - 0.6, u[1]], [v[0], getTerrainHeight(...v) - 0.6, v[1]], [v[0], top, v[1]], [u[0], top, u[1]], PLASTER);
      p.bar([u[0], top, u[1]], [v[0], top, v[1]], 0.35, SHINGLE_EDGE);
    }
    const c = ring.map(([x, z]): V3 => [x, top, z]);
    p.quad(c[0], c[1], c[2], c[3], 0x6a655e);
    p.solidPolygon(poly, 'Hotel Kocierz', top);
  }
  // Half-round end of the long wing
  const apse: Pt = [10168.9, -6626];
  const ya = getTerrainHeight(...apse);
  p.at(apse[0], ya, apse[1]).pole(5.8, 3.9, 0, -0.6, 0, PLASTER, 16).pole(6.3, 0.5, 0, 3.2, 0, SHINGLE, 16, 5.4);
  p.solid(apse[0], apse[1], 4.8, 'Hotel Kocierz', ya + 4);
  // Stone chimney stack, and the porch at the cross wing
  p.at(10176, mid(...cross), -6579.5, 0.6).box(2.6, 12, 1.6, 0, 6, 0, 0x4b4d4f).box(2.9, 0.3, 1.9, 0, 12, 0, 0x2f3133);
  p.solidPolygon(KOCIERZ_HOTEL, 'Hotel Kocierz', fe + 13);
  yield;
}

const courtLines = (p: Parts, cx: number, cz: number, yaw: number): void => {
  // Painted lines lie on the court as thin slabs, each on the ground at its own ends
  p.at(0, 0, 0);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const at = (u: number, v: number): V3 => {
    const x = cx + u * c + v * s;
    const z = cz - u * s + v * c;
    return [x, getTerrainHeight(x, z) + 0.06, z];
  };
  const seg = (u0: number, v0: number, u1: number, v1: number): void => {
    for (let i = 0; i < 4; i++) p.bar(at(u0 + ((u1 - u0) * i) / 4, v0 + ((v1 - v0) * i) / 4), at(u0 + ((u1 - u0) * (i + 1)) / 4, v0 + ((v1 - v0) * (i + 1)) / 4), 0.06, 0xf1f1ec);
  };
  const W = 4.1;
  const L = 10.4;
  for (const u of [-W, W]) seg(u, -L, u, L);
  for (const v of [-L, -5.6, 5.6, L]) seg(-W, v, W, v);
  seg(0, -5.6, 0, 5.6);
  for (const u of [-W - 0.6, W + 0.6]) {
    const q = at(u, 0);
    p.pole(0.05, 1.1, q[0], q[1], q[2], 0x3a4a3f, 6);
  }
  const a = at(-W - 0.6, 0);
  const b = at(W + 0.6, 0);
  p.bar([a[0], a[1] + 1, a[2]], [b[0], b[1] + 1, b[2]], 0.07, 0xf1f1ec).bar([a[0], a[1] + 0.5, a[2]], [b[0], b[1] + 0.5, b[2]], 0.03, 0x22332a);
  p.solidLine([a[0], a[2]], [b[0], b[2]], 'Siatka', 0.15);
};

/** The pool raised on its deck: a rim level with the highest ground round it, water just under. */
function pool(p: Parts): void {
  // OSM way 620264611
  const ring: Pt[] = [[10310.7, -6591.6], [10306, -6587.7], [10317.3, -6570.6], [10321.6, -6562], [10323.8, -6554.7], [10326.4, -6553.5], [10340.2, -6571]];
  let hi = -Infinity;
  for (const [x, z] of ring) hi = Math.max(hi, getTerrainHeight(x, z));
  const top = hi + 0.45;
  p.at(0, 0, 0);
  const n = ring.length;
  const cx = ring.reduce((s, q) => s + q[0], 0) / n;
  const cz = ring.reduce((s, q) => s + q[1], 0) / n;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const ga = getTerrainHeight(...a) - 0.5;
    const gb = getTerrainHeight(...b) - 0.5;
    p.quad([a[0], ga, a[1]], [a[0], top, a[1]], [b[0], top, b[1]], [b[0], gb, b[1]], 0xc8c2b3).quad([b[0], gb, b[1]], [b[0], top, b[1]], [a[0], top, a[1]], [a[0], ga, a[1]], 0xc8c2b3);
    p.bar([a[0], top, a[1]], [b[0], top, b[1]], 0.5, 0xddd8ca);
    p.tri([cx, top - 0.1, cz], [a[0], top - 0.1, a[1]], [b[0], top - 0.1, b[1]], 0x3fb2d6).tri([cx, top - 0.1, cz], [b[0], top - 0.1, b[1]], [a[0], top - 0.1, a[1]], 0x3fb2d6);
  }
  p.solidPolygon(ring, 'Basen');
  // Yellow and violet slide at its north end (orthophoto)
  const at: Pt = [10343, -6545];
  const y = getTerrainHeight(...at);
  p.at(at[0], y, at[1]).box(2.2, 0.2, 2.2, 0, 5.4, 0, 0xc9ccca);
  for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) p.pole(0.09, 6.4, dx, -0.2, dz, 0xc9ccca, 6);
  let last: V3 | null = null;
  for (let i = 0; i <= 26; i++) {
    const a = i * 0.42;
    const r = 2.9;
    const q: V3 = [Math.cos(a) * r - 3.4, 5.4 - i * 0.19, Math.sin(a) * r];
    if (last) p.bar(last, q, 0.85, i < 18 ? 0xf0c02c : 0x7b3fa0);
    last = q;
  }
  p.solid(at[0] - 1.8, at[1], 3.2, 'Zjeżdżalnia');
}

function* resort(p: Parts): JobStep {
  yield* p.paving(KOCIERZ_HOTEL_PARKING, GRAVEL);
  yield* p.paving(KOCIERZ_COURT_PARKING, ASPHALT);
  yield* p.paving(KOCIERZ_GATE_PARKING, GRAVEL);
  yield* p.paving(KOCIERZ_FORECOURT, 0xb0a492);
  yield* p.paving(KOCIERZ_POOL_DECK, 0xc2b8a4);
  yield* p.paving(KOCIERZ_TENNIS, 0x6d8468);
  // Court under the air dome and the open one, both clay red (OSM ways 242894548, 242894596)
  const courts: Pt[][] = [
    [[10380.6, -6586.9], [10378.7, -6563.2], [10389.6, -6562.3], [10391.6, -6586]],
    [[10399.2, -6585.2], [10397.1, -6561.3], [10407.8, -6560.4], [10409.8, -6584.3]],
  ];
  yield* p.paving(courts[1], 0xa8604c, 0.05);
  courtLines(p, 10403.5, -6572.8, 0.085);
  const g = getTerrainHeight(10385.1, -6574.6);
  p.at(10385.1, g - 0.8, -6574.6, 0.085);
  // 8 m high on the LiDAR
  p.geo(new THREE.CylinderGeometry(7.2, 7.2, 26, 18, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2).rotateY(Math.PI / 2).scale(1, 1.2, 1), 0, 0, 0, 0xeef0ee);
  p.solidPolygon(p.rect(-7, 7, -13, 13), 'Hala tenisowa', g + 6.4);
  yield;
  yield* hotel(p);
  // Round bed in the forecourt
  const bed: Pt = [10182.5, -6545];
  p.at(bed[0], getTerrainHeight(...bed), bed[1]).pole(3.4, 0.55, 0, -0.2, 0, 0x8f8a80, 20).pole(3.1, 0.2, 0, 0.3, 0, 0x4c6b34, 20).pole(1, 1.6, 0, 0.4, 0, 0x3c5a2c, 9, 0.1);
  p.solid(bed[0], bed[1], 2.8, 'Klomb');
  pool(p);
  yield;
  // The timber gate over the drive (OSM way 1252226568)
  const [a, b]: Pt[] = [[10378.5, -6474.7], [10389.5, -6480.3]];
  const ga = getTerrainHeight(...a);
  const gb = getTerrainHeight(...b);
  const beam = Math.max(ga, gb) + 4.7;
  p.at(0, 0, 0);
  for (const [q, y] of [[a, ga], [b, gb]] as Array<[Pt, number]>) {
    p.box(0.6, beam - y + 1.4, 0.6, q[0], (beam + y) / 2 + 0.2, q[1], WOOD).pole(1, 1, q[0], y - 0.4, q[1], 0x85817a, 8, 0.75);
    p.solid(q[0], q[1], 0.85, 'Brama');
  }
  p.bar([a[0], beam, a[1]], [b[0], beam, b[1]], 0.5, WOOD).bar([a[0], beam + 1.3, a[1]], [b[0], beam + 1.3, b[1]], 0.35, WOOD);
  const yaw = Math.atan2(a[1] - b[1], b[0] - a[0]);
  p.at((a[0] + b[0]) / 2, beam + 0.65, (a[1] + b[1]) / 2, yaw).box(5.2, 1, 0.14, 0, 0, 0, WOOD).face('kocierzGate', 5.1, 0.95, 0, 0, 0.09).face('kocierzGate', 5.1, 0.95, 0, 0, -0.09, Math.PI);
  // Small shingled roof over it
  p.at((a[0] + b[0]) / 2, beam + 1.5, (a[1] + b[1]) / 2, yaw);
  for (const s of [-1, 1]) p.box(13.6, 0.12, 1.5, 0, 0.32, s * 0.6, SHINGLE, 'body', s * 0.62, 0, 0);
  for (const [x, z] of [[10373, -6503], [10330, -6508], [10282, -6520], [10258, -6546], [10262, -6590], [10204, -6541], [10166, -6546], [10222, -6571], [10188, -6527]]) p.lamp(x, z);
  for (const [x, z, t] of [[10176, -6535.5, 0.2], [10190, -6535.5, -0.2]]) p.bench(x, z, t + Math.PI);
  yield;
}

/** Where the LiDAR's returns stand at 47 to 50 m over the ground, 3 m off the OSM node. */
const MAST: Pt = [10807.4, -6314.8];

function* pass(p: Parts): JobStep {
  yield* p.paving(KOCIERZ_PASS_PARKING, GRAVEL);
  const pad = summitPad('kocierz');
  const route = corridorById('kocierz')?.route;
  if (!pad || !route) return;
  // The way the road arrives over its last 25 m (it bends hard on the pass)
  const from = route.slice(0, -1).reverse().find((q) => Math.hypot(q[0] - pad.x, q[1] - pad.z) > 20) ?? route[route.length - 2];
  yield* p.roadEnd(pad, from);
  const fl = Math.hypot(pad.x - from[0], pad.z - from[1]) || 1;
  const fx = (pad.x - from[0]) / fl;
  const fz = (pad.z - from[1]) / fl;
  const at = (f: number, r: number): Pt => [pad.x + fx * f - fz * r, pad.z + fz * f + fx * r];
  const yaw = Math.atan2(fx, fz);
  const side = pad.radius + 2.5;
  const sign = at(5, -side);
  p.boardSign('kocierzSign', sign[0], sign[1], yaw + Math.PI + 0.35, 3.2, 1.4, 'Przełęcz Kocierska');
  // Trails by the OSM guidepost (node 11640034384): west to Żar, east to Potrójna, north to Targanice
  const post = at(-4, side);
  p.signpost(post[0], post[1], [['zar', Math.PI + 0.1], ['potrojna', 0.25], ['targanice', 1.75]]);
  for (const f of [4, 9]) {
    const b = at(f, side - 0.4);
    p.bench(b[0], b[1], yaw + Math.PI / 2);
  }
  const map = at(-10, -side);
  p.boardSign('map', map[0], map[1], yaw + Math.PI / 2, 2.1, 1.4, 'Mapa');
  const lamps: Pt[] = [at(-9, side - 1), at(10, -side + 1), [10741, -6321]];
  for (const q of lamps) p.lamp(q[0], q[1]);
  yield;
  // Grey telecom mast in its wire yard (OSM node 5860469960, way 620267295)
  const y = getTerrainHeight(...MAST);
  p.at(MAST[0], y, MAST[1]).pole(0.75, 50.5, 0, -0.5, 0, 0xa4abb0, 12, 0.3);
  for (const h of [38, 43, 48]) {
    p.pole(0.95, 0.1, 0, h - 1.2, 0, 0x7d858a, 10);
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      p.box(0.3, 2.1, 0.16, Math.sin(a) * 0.85, h, Math.cos(a) * 0.85, 0xdfe3e4, 'body', 0, a, 0);
    }
  }
  p.box(2.2, 2, 1.2, 2.8, 0.9, 1.5, 0xb9bfc2).box(1.2, 1.7, 0.9, 2.8, 0.75, -1.4, 0x8f979b);
  p.solid(MAST[0], MAST[1], 0.6, 'Maszt', y + 50).solid(MAST[0] + 2.8, MAST[1] + 1.5, 1.1, 'Maszt');
  yield* p.wireFence([[10802.9, -6322.4], [10817.1, -6317.3], [10813.4, -6306.9], [10799.2, -6311.9], [10802.9, -6322.4]], 2.2, (x, z) => Math.hypot(x - pad.x, z - pad.z) < pad.radius + 2);
}

export function kocierzAreas(): SummitArea[] {
  if (!corridorById('kocierz')) return [];
  return [
    { id: 'kocierz-pass', box: { minX: 10694, maxX: 10818, minZ: -6346, maxZ: -6280 }, build: pass },
    { id: 'kocierz-resort', box: boundsOf([...KOCIERZ_HOTEL, ...KOCIERZ_GATE_PARKING, ...KOCIERZ_HOTEL_PARKING, ...KOCIERZ_TENNIS], 8), build: resort },
  ];
}
