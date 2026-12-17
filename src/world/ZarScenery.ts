import * as THREE from 'three';
import { type ColliderBox, getTerrainHeight } from './mapData';
import { corridorById, summitPad } from './corridors';
import { UPPER_RESERVOIR_LEVEL, UPPER_RESERVOIR_POLYGON, signedUpperReservoirDistance } from './upperReservoir';
import { createWaterMaterial } from './ProceduralSurfaces';
import { FEATURES } from '../debug/features';
import type { JobStep } from './StreamScheduler';
import {
  FUNICULAR_LINE,
  FUNICULAR_LOOP,
  FUNICULAR_STRIP_HALF,
  INTAKE_BLOCK,
  METEO_HOUSE,
  type Pt,
  UPPER_STATION,
  LOWER_STATION,
  ZAR_PLAZA,
  ZAR_TERRACE,
} from './summitFootprints';
import { DARK_WOOD, type Parts, type SummitArea, type V3, WOOD, boundsOf, summitMaterials } from './summitParts';

/**
 * Góra Żar (761 m): what makes its top and its slope the real place.
 *
 * Positions and outlines: OpenStreetMap (way ids at each constant, here and in
 * summitFootprints.ts) and the GUGiK orthophoto (PZGIK/ORTO, read at 5 px/m over the top).
 *  - Upper reservoir of the Porąbka-Żar pumped-storage plant: water's edge and level from the map
 *    data (upperReservoir.ts). Its lining reads as bands on the orthophoto: pale concrete at the
 *    water, about 2.5 m of dark bitumen under the crest, a pale concrete crest road. No railing
 *    stands on the crest; the plant's wire fence (OSM way 165467916) runs round the foot.
 *  - Intake and outlet block on the south-west corner with its yellow gantry crane (orthophoto,
 *    aerial photo on Wikimedia Commons).
 *  - Kolej linowo-terenowa na Żar: 1000 mm gauge (OSM way 30663493), one passing loop
 *    (OSM way 99192083), two yellow and blue cars (Mostostal / Konstal, formerly on Gubałówka,
 *    per Polish Wikipedia), fenced on both sides (OSM ways 168649218, 168649219).
 *  - Stations, the "Meteo" house with its round tower, the 48 m red and white lattice mast (OSM node
 *    1261006712), the dome, the gravity toboggan run, the platter lift, binoculars, picnic tables and
 *    the sign: OSM and orthophoto; looks from photos on Commons.
 *  - The gliders by the hangars of the Żar airfield, where the orthophoto shows them parked.
 * Not measured, set by eye: the cars' speed and stops, furniture sizes, the windsocks' spots and
 * the paraglider laid out at the take-off.
 *
 * Building heights were checked against the GUGiK LiDAR (1 m surface model, 2024): the stations, the
 * restaurant, the Meteo house, the dome and the crane. The mast is thinner than the scan (returns up to
 * 26 m only); its 48 m are OSM's and fit the photo beside the house.
 *
 * What stands on the ground takes its height from the ground under it.
 */

const CONCRETE = 0xb9b3a6;
const BITUMEN = 0x3d4249;
const CREAM = 0xd9cfae;
const WHITE = 0xe9ebea;
const STEEL = 0x9aa3ab;
const YELLOW = 0xf0b41c;
const BLUE = 0x1f4e9c;
const GRAVEL = 0xa79d8a;

// ---------------------------------------------------------------------------------------------
// The funicular's line: centreline by arc length, heights over the ground
// ---------------------------------------------------------------------------------------------
const STEP = 2.5;
/** The slab's top at least this far above the ground at its edges. */
const TRACK_CLEAR = 0.16;

interface Track {
  x: Float64Array;
  z: Float64Array;
  y: Float64Array;
  length: number;
  n: number;
}

function buildTrack(points: ReadonlyArray<Pt>): Track {
  // A corner of the OSM line is a curve of the real track: two rounds of corner cutting
  let pts = points.map((p): Pt => [p[0], p[1]]);
  for (let r = 0; r < 2; r++) {
    const out: Pt[] = [pts[0]];
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      out.push([ax + (bx - ax) * 0.25, az + (bz - az) * 0.25], [ax + (bx - ax) * 0.75, az + (bz - az) * 0.75]);
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const length = s[s.length - 1];
  const n = Math.round(length / STEP) + 1;
  const t: Track = { x: new Float64Array(n), z: new Float64Array(n), y: new Float64Array(n), length, n };
  let k = 0;
  for (let i = 0; i < n; i++) {
    const d = (i / (n - 1)) * length;
    while (k < s.length - 2 && s[k + 1] < d) k++;
    const u = (d - s[k]) / (s[k + 1] - s[k] || 1);
    t.x[i] = pts[k][0] + (pts[k + 1][0] - pts[k][0]) * u;
    t.z[i] = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * u;
  }
  // Highest ground under the slab, eased over 30 m, then lifted clear of it again
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const l = Math.hypot(t.x[b] - t.x[a], t.z[b] - t.z[a]) || 1;
    const nx = -(t.z[b] - t.z[a]) / l;
    const nz = (t.x[b] - t.x[a]) / l;
    g[i] = Math.max(getTerrainHeight(t.x[i], t.z[i]), getTerrainHeight(t.x[i] + nx * 1.3, t.z[i] + nz * 1.3), getTerrainHeight(t.x[i] - nx * 1.3, t.z[i] - nz * 1.3)) + TRACK_CLEAR;
  }
  const ease = (src: Float64Array, r: number): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let w = 0;
      for (let j = -r; j <= r; j++) {
        const f = r + 1 - Math.abs(j);
        sum += src[Math.min(n - 1, Math.max(0, i + j))] * f;
        w += f;
      }
      out[i] = sum / w;
    }
    return out;
  };
  let y = ease(g, 6);
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < n; i++) y[i] = Math.max(y[i], g[i]);
    if (pass < 3) y = ease(y, 3);
  }
  t.y.set(y);
  return t;
}

let mainTrack: Track | null = null;
let loopTrack: Track | null = null;
/** Along the second car's path: the main line with the loop's west track in the middle. */
let westPath: Track | null = null;

function tracks(): { main: Track; loop: Track; west: Track } {
  if (!mainTrack || !loopTrack || !westPath) {
    mainTrack = buildTrack(FUNICULAR_LINE);
    loopTrack = buildTrack(FUNICULAR_LOOP);
    // The loop meets the main line at its height
    for (let i = 0; i < loopTrack.n; i++) {
      const edge = Math.min(i, loopTrack.n - 1 - i);
      if (edge >= 5) continue;
      const there = trackHeightNear(mainTrack, loopTrack.x[i], loopTrack.z[i]);
      loopTrack.y[i] = there + (loopTrack.y[i] - there) * (edge / 5);
    }
    const i0 = FUNICULAR_LINE.findIndex((p) => p[1] === FUNICULAR_LOOP[0][1]);
    const i1 = FUNICULAR_LINE.findIndex((p) => p[1] === FUNICULAR_LOOP[FUNICULAR_LOOP.length - 1][1]);
    westPath = buildTrack([...FUNICULAR_LINE.slice(0, i0), ...FUNICULAR_LOOP, ...FUNICULAR_LINE.slice(i1 + 1)]);
    // On the single track both cars ride the same rails
    for (let i = 0; i < westPath.n; i++) {
      const j = nearestSample(mainTrack, westPath.x[i], westPath.z[i]);
      const d = Math.hypot(mainTrack.x[j] - westPath.x[i], mainTrack.z[j] - westPath.z[i]);
      if (d < STEP) westPath.y[i] = trackHeightNear(mainTrack, westPath.x[i], westPath.z[i]);
      else westPath.y[i] = trackHeightNear(loopTrack, westPath.x[i], westPath.z[i]);
    }
  }
  return { main: mainTrack, loop: loopTrack, west: westPath };
}

function nearestSample(t: Track, x: number, z: number): number {
  let best = Infinity;
  let at = 0;
  for (let i = 0; i < t.n; i++) {
    const d = (t.x[i] - x) ** 2 + (t.z[i] - z) ** 2;
    if (d < best) {
      best = d;
      at = i;
    }
  }
  return at;
}

function trackHeightNear(t: Track, x: number, z: number): number {
  const i = nearestSample(t, x, z);
  let best = t.y[i];
  let bd = Infinity;
  for (const j of [i - 1, i]) {
    if (j < 0 || j + 1 >= t.n) continue;
    const dx = t.x[j + 1] - t.x[j];
    const dz = t.z[j + 1] - t.z[j];
    const u = Math.max(0, Math.min(1, ((x - t.x[j]) * dx + (z - t.z[j]) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - t.x[j] - dx * u, z - t.z[j] - dz * u);
    if (d < bd) {
      bd = d;
      best = t.y[j] + (t.y[j + 1] - t.y[j]) * u;
    }
  }
  return best;
}

/** Unit normal (to the left of travel uphill) of a track at sample i. */
function trackNormal(t: Track, i: number): [number, number] {
  const a = Math.max(0, i - 1);
  const b = Math.min(t.n - 1, i + 1);
  const l = Math.hypot(t.x[b] - t.x[a], t.z[b] - t.z[a]) || 1;
  return [-(t.z[b] - t.z[a]) / l, (t.x[b] - t.x[a]) / l];
}

const SLAB_HALF = 1.15;
const RAIL_HALF = 0.5;

function* layTrack(p: Parts, t: Track, i0: number, i1: number): JobStep {
  const out = p.batches.track;
  const vert = (x: number, y: number, z: number, n: V3, u: number, v: number): void => {
    out.pos.push(x, y, z);
    out.nor.push(...n);
    out.uv.push(u, v);
  };
  for (let i = i0; i < i1; i++) {
    const [nx, nz] = trackNormal(t, i);
    const [mx, mz] = trackNormal(t, i + 1);
    const v0 = (i / (t.n - 1)) * t.length;
    const v1 = ((i + 1) / (t.n - 1)) * t.length;
    const L0: V3 = [t.x[i] + nx * SLAB_HALF, t.y[i], t.z[i] + nz * SLAB_HALF];
    const R0: V3 = [t.x[i] - nx * SLAB_HALF, t.y[i], t.z[i] - nz * SLAB_HALF];
    const L1: V3 = [t.x[i + 1] + mx * SLAB_HALF, t.y[i + 1], t.z[i + 1] + mz * SLAB_HALF];
    const R1: V3 = [t.x[i + 1] - mx * SLAB_HALF, t.y[i + 1], t.z[i + 1] - mz * SLAB_HALF];
    const up: V3 = [0, 1, 0];
    for (const [q, u, v] of [[R0, 0, v0], [L1, 1, v1], [R1, 0, v1], [R0, 0, v0], [L0, 1, v0], [L1, 1, v1]] as Array<[V3, number, number]>) vert(q[0], q[1], q[2], up, u, v);
    // Sides down into the ground
    for (const [a, b, n] of [[L0, L1, [nx, 0, nz]], [R1, R0, [-nx, 0, -nz]]] as Array<[V3, V3, V3]>) {
      const ga = Math.min(getTerrainHeight(a[0], a[2]), a[1]) - 0.4;
      const gb = Math.min(getTerrainHeight(b[0], b[2]), b[1]) - 0.4;
      vert(a[0], ga, a[2], n, 0, 0);
      vert(b[0], b[1], b[2], n, 0.12, 2);
      vert(a[0], a[1], a[2], n, 0.12, 0);
      vert(a[0], ga, a[2], n, 0, 0);
      vert(b[0], gb, b[2], n, 0, 2);
      vert(b[0], b[1], b[2], n, 0.12, 2);
    }
    // Rails, 1 m gauge, 12 cm high
    p.at(0, 0, 0);
    for (const s of [-RAIL_HALF, RAIL_HALF]) {
      const w = 0.035;
      const at = (j: number, off: number, y: number): V3 => {
        const [ax, az] = j === i ? [nx, nz] : [mx, mz];
        return [t.x[j] + ax * off, t.y[j] + y, t.z[j] + az * off];
      };
      p.quad(at(i, s + w, 0.12), at(i + 1, s + w, 0.12), at(i + 1, s - w, 0.12), at(i, s - w, 0.12), 0x8c8f92);
      p.quad(at(i + 1, s + w, 0), at(i + 1, s + w, 0.12), at(i, s + w, 0.12), at(i, s + w, 0), 0x5a4a3e);
      p.quad(at(i + 1, s - w, 0.12), at(i + 1, s - w, 0), at(i, s - w, 0), at(i, s - w, 0.12), 0x5a4a3e);
    }
    if (i % 4 === 0) {
      const j = Math.min(i + 4, t.n - 1);
      p.strips.push({
        x1: t.x[i], z1: t.z[i], x2: t.x[j], z2: t.z[j], half: SLAB_HALF, height: 0.2, squareStart: true, squareEnd: true,
        top: { y1: t.y[i], y2: t.y[j], cross: 0, nx, nz },
      });
      yield;
    }
  }
}

/** The line's fence on both sides, from the lower station's yard to the upper hall. */
function* fenceTrack(p: Parts, i0: number, i1: number): JobStep {
  const { main, loop } = tracks();
  const loopFrom = loop.z[0];
  const loopTo = loop.z[loop.n - 1];
  for (const side of [1, -1]) {
    const line: Pt[] = [];
    for (let i = i0; i <= i1; i += 4) {
      const [nx, nz] = trackNormal(main, i);
      let x = main.x[i] + nx * FUNICULAR_STRIP_HALF * 0.8 * side;
      const z = main.z[i] + nz * FUNICULAR_STRIP_HALF * 0.8 * side;
      // Past the loop's west track on that side
      if (main.z[i] < loopFrom + 12 && main.z[i] > loopTo - 12 && nx * side < 0) {
        const j = nearestSample(loop, main.x[i], main.z[i]);
        x = Math.min(x, loop.x[j] - FUNICULAR_STRIP_HALF * 0.8);
      }
      line.push([x, z]);
    }
    yield* p.wireFence(line, 1.8);
  }
}

// ---------------------------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------------------------
const groundRange = (poly: ReadonlyArray<Pt>): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x, z] of poly) {
    const y = getTerrainHeight(x, z);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  return [lo, hi];
};

/** Walls of `poly` from the ground to `top`, a flat roof with a coping. */
function flatBlock(p: Parts, poly: ReadonlyArray<Pt>, bottom: number, top: number, wall: number, roof: number): void {
  p.at(0, 0, 0);
  const area = poly.reduce((s, [x, z], i) => s + x * poly[(i + 1) % poly.length][1] - poly[(i + 1) % poly.length][0] * z, 0);
  const ring = area > 0 ? [...poly].reverse() : poly;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    p.quad([ax, bottom, az], [bx, bottom, bz], [bx, top, bz], [ax, top, az], wall);
    p.bar([ax, top + 0.06, az], [bx, top + 0.06, bz], 0.28, 0xc9ccca);
  }
  const v2 = ring.map(([x, z]) => new THREE.Vector2(x, z));
  for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(v2, [])) {
    const t = [ring[i], ring[j], ring[k]].map(([x, z]): V3 => [x, top, z]);
    const up = (t[1][2] - t[0][2]) * (t[2][0] - t[0][0]) - (t[1][0] - t[0][0]) * (t[2][2] - t[0][2]) > 0;
    p.tri(t[0], up ? t[1] : t[2], up ? t[2] : t[1], roof);
  }
}

/**
 * Windows with frames on the wall from a to b (world), outside on its right. With `floors` the
 * rows go on downwards every 3.1 m, wherever the ground outside leaves room for a window.
 */
function windowRow(p: Parts, a: Pt, b: Pt, y: number, h: number, w: number, gap: number, frame = BLUE, inset = 1, floors = 1): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.floor((len - inset * 2 + gap) / (w + gap));
  if (n < 1) return;
  // Frame +X runs a to b; its +Z is then the wall's right-hand side
  p.at(a[0], 0, a[1], Math.atan2(-(b[1] - a[1]), b[0] - a[0]));
  const start = (len - (n * w + (n - 1) * gap)) / 2;
  for (let i = 0; i < n; i++) {
    const x = start + i * (w + gap) + w / 2;
    const at = p.world(x, 0, 0.6);
    const ground = getTerrainHeight(at.x, at.z);
    for (let f = 0; f < floors; f++) {
      const sill = y - f * 3.1;
      if (f > 0 && sill < ground + 0.35) break;
      p.box(w + 0.16, h + 0.16, 0.06, x, sill + h / 2, 0.02, frame);
      p.box(w, h, 0.08, x, sill + h / 2, 0.03, 0xffffff, 'window');
      // Glazing bars: an upright in the wide ones, a transom in the tall ones
      if (w > 1.4) p.box(0.07, h, 0.1, x, sill + h / 2, 0.035, frame);
      if (h > 1.7) p.box(w, 0.07, 0.1, x, sill + h * 0.7, 0.035, frame);
      p.box(w + 0.3, 0.06, 0.2, x, sill - 0.1, 0.06, 0xc9ccca);
    }
  }
}

/** Glass doors under a small canopy in the wall from a to b, at `f` of its length, on the ground. */
function entrance(p: Parts, a: Pt, b: Pt, f: number): void {
  p.at(a[0] + (b[0] - a[0]) * f, 0, a[1] + (b[1] - a[1]) * f, Math.atan2(-(b[1] - a[1]), b[0] - a[0]));
  const at = p.world(0, 0, 0.8);
  const y = getTerrainHeight(at.x, at.z);
  p.box(3.2, 2.9, 0.12, 0, y + 1.35, 0.03, BLUE);
  for (const x of [-0.75, 0.75]) p.box(1.3, 2.3, 0.16, x, y + 1.2, 0.04, 0xffffff, 'window');
  p.box(4, 0.16, 1.7, 0, y + 2.95, 0.85, 0xc9ccca);
}

/** A grey plinth along the foot of the walls of `poly`, following the ground. */
function plinth(p: Parts, poly: ReadonlyArray<Pt>, height = 0.7): void {
  p.at(0, 0, 0);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
    for (let k = 0; k < n; k++) {
      const q = (f: number): V3 => {
        const x = a[0] + (b[0] - a[0]) * f;
        const z = a[1] + (b[1] - a[1]) * f;
        return [x, getTerrainHeight(x, z) + height - 0.5, z];
      };
      const [u, v] = [q(k / n), q((k + 1) / n)];
      const g = new THREE.BoxGeometry(0.16, 1, 1);
      const len = Math.hypot(v[0] - u[0], v[2] - u[2]);
      // A sheared box: its ends stay upright while it follows the slope
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      for (let j = 0; j < pos.count; j++) {
        const t = pos.getZ(j) + 0.5;
        const side = pos.getX(j);
        pos.setXYZ(j, u[0] + (v[0] - u[0]) * t + (side * (v[2] - u[2])) / len, pos.getY(j) + u[1] + (v[1] - u[1]) * t, u[2] + (v[2] - u[2]) * t - (side * (v[0] - u[0])) / len);
      }
      g.computeVertexNormals();
      p.geo(g, 0, 0, 0, 0x7d8488);
    }
  }
}

/**
 * A station hall: white walls with tall blue-framed windows, a barrel roof, open towards the line.
 * Frame: origin at the middle of the open end, +Z into the hall.
 */
function stationHall(p: Parts, open: Pt, back: Pt, width: number, eave: number, floorAt: (x: number, z: number) => number): void {
  const len = Math.hypot(back[0] - open[0], back[1] - open[1]);
  const yaw = Math.atan2(back[0] - open[0], back[1] - open[1]);
  const base = getTerrainHeight(open[0], open[1]);
  p.at(open[0], base, open[1], yaw);
  const hw = width / 2;
  const top = eave - base;
  const corners = p.rect(-hw, hw, 0, len);
  const low = Math.min(...corners.map(([x, z]) => getTerrainHeight(x, z))) - base - 0.6;
  for (const s of [-1, 1]) p.box(0.3, top - low, len, s * (hw - 0.15), (top + low) / 2, len / 2, WHITE);
  // Back wall, and the piers and lintel of the open end (the cars run in under it)
  p.box(width, top - low, 0.3, 0, (top + low) / 2, len - 0.15, WHITE);
  for (const s of [-1, 1]) p.box(hw - 2.1, top - low, 0.3, s * (hw + 2.1) * 0.5, (top + low) / 2, 0.15, WHITE);
  const gate = floorAt(open[0], open[1]) - base + 4.3;
  if (gate < top) {
    p.box(4.4, top - gate, 0.26, 0, (top + gate) / 2, 0.15, BLUE);
    if (top - gate > 0.8) for (const x of [-1.05, 1.05]) p.box(1.85, top - gate - 0.5, 0.34, x, (top + gate) / 2, 0.15, 0xffffff, 'window');
  }
  // Barrel roof: 10 facets, 2.1 m high, and its two gables
  const rise = 2.1;
  const N = 10;
  const arc = (k: number): [number, number] => {
    const a = Math.PI * (1 - k / N);
    return [Math.cos(a) * (hw + 0.25), top + Math.sin(a) * rise];
  };
  // Dark glazed bands cross the half of the roof over the line
  const bands = Math.round((len * 0.5) / 1.9);
  for (let k = 0; k < N; k++) {
    const [x0, y0] = arc(k);
    const [x1, y1] = arc(k + 1);
    for (let b = 0; b <= bands; b++) {
      const z0 = b === 0 ? -0.5 : b * 1.9;
      const z1 = b === bands ? len + 0.3 : (b + 1) * 1.9;
      p.quad([x0, y0, z1], [x1, y1, z1], [x1, y1, z0], [x0, y0, z0], b % 2 && b < bands ? 0x23292e : 0xdfe5e4);
    }
    p.quad([x1, y1 - 0.12, len + 0.3], [x0, y0 - 0.12, len + 0.3], [x0, y0 - 0.12, -0.5], [x1, y1 - 0.12, -0.5], 0x8d9596);
    p.tri([0, top, len], [x1, y1, len], [x0, y0, len], WHITE);
    p.tri([0, top, 0], [x0, y0, 0], [x1, y1, 0], 0x2f5fae);
  }
  // Steps beside the track, as the stepped platform of the real stations
  const steps = Math.max(2, Math.round(len / 1.6));
  for (let i = 0; i < steps; i++) {
    const z = ((i + 0.5) / steps) * (len - 0.4);
    const w = p.world(0, 0, z);
    const f = floorAt(w.x, w.z) - base + 0.75;
    const wide = hw - 1.6 - 0.3;
    for (const s of [-1, 1]) {
      if (wide > 0.2) p.box(wide, 1.2, len / steps + 0.02, s * (1.6 + wide / 2), f - 0.6, z, i % 2 ? 0x8f8c86 : 0x9d9a93);
    }
  }
  const [a, b, c, d] = corners;
  windowRow(p, c, b, eave - 3.2, 2.5, 1.5, 0.9, BLUE, 1, 3);
  windowRow(p, a, d, eave - 3.2, 2.5, 1.5, 0.9, BLUE, 1, 3);
  plinth(p, corners);
}

function* upperStation(p: Parts): JobStep {
  const { main } = tracks();
  const [lo, hi] = groundRange(UPPER_STATION);
  const [a, b, c, d, e, f, g, h] = UPPER_STATION;
  const eave = hi + 5.4;
  stationHall(p, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2], 9.2, eave, (x, z) => trackHeightNear(main, x, z));
  yield;
  // The restaurant beside it, under a flat white roof 9 m above the square (LiDAR)
  const block: Pt[] = [d, e, f, g, h];
  flatBlock(p, block, lo - 1, hi + 9, WHITE, 0xd9dddc);
  // Ribbons of glass on every floor
  for (const [u, v] of [[e, f], [f, g], [g, h]]) windowRow(p, u, v, hi + 6.1, 1.9, 2.2, 0.18, BLUE, 0.7, 4);
  plinth(p, block);
  entrance(p, f, g, 0.5);
  // Roof plant and the name over the terrace side
  p.at(3578, hi + 9, -7534, 0.19).box(2.6, 1.1, 1.6, 2, 0.55, -1, STEEL).box(1.4, 0.8, 1.4, 6, 0.4, 1, STEEL);
  p.at((g[0] + h[0]) / 2, hi + 8.8, (g[1] + h[1]) / 2, Math.atan2(g[1] - h[1], h[0] - g[0])).box(9.4, 1.7, 0.12, 0, 0.75, 0.04, 0xc9ccca).face('zarFront', 9.2, 1.55, 0, 0.75, 0.12);
  p.solidPolygon([a, b, c, d, e, f, g, h], 'Stacja górna', eave + 1.2);
  yield;
}

function* lowerStation(p: Parts): JobStep {
  const { main } = tracks();
  const [lo, hi] = groundRange(LOWER_STATION);
  const [a, b, c, d, e, f, g, h] = LOWER_STATION;
  stationHall(p, [(d[0] + e[0]) / 2, (d[1] + e[1]) / 2], [(c[0] + f[0]) / 2, (c[1] + f[1]) / 2], 9.4, hi + 4.8, (x, z) => trackHeightNear(main, x, z));
  yield;
  const block: Pt[] = [a, b, g, h];
  flatBlock(p, block, lo - 1, hi + 4.9, WHITE, 0xd9dddc);
  for (const [u, v] of [[a, h], [h, g], [b, a]]) windowRow(p, u, v, hi + 1.2, 2, 2.2, 0.7, BLUE, 1, 3);
  plinth(p, block);
  entrance(p, a, h, 0.5);
  const along = Math.atan2(-(h[1] - a[1]), h[0] - a[0]);
  p.at((a[0] + h[0]) / 2, hi + 4.2, (a[1] + h[1]) / 2, along).box(9.4, 1.7, 0.12, 0, 0.9, 0.04, 0xc9ccca).face('zarFront', 9.2, 1.55, 0, 0.9, 0.12);
  p.solidPolygon([a, b, c, d, e, f, g, h], 'Stacja dolna', hi + 5);
  yield;
}

/** The cream "Meteo" house of the old gliding school: three floors, flat roof, round tower. */
function* meteoHouse(p: Parts): JobStep {
  const poly: Pt[] = [[3539.3, -7559.8], [3537.3, -7570.1], [3546.8, -7572], [3548.9, -7561.8]];
  const [lo, hi] = groundRange(poly);
  const top = hi + 9.4;
  flatBlock(p, poly, lo - 1, top, CREAM, 0x8f9499);
  for (let i = 0; i < 4; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % 4];
    // Outline runs counter-clockwise seen from above: the outside is on the right of b to a
    for (const fl of [1, 4, 7.1]) windowRow(p, b, a, hi + fl, 1.35, 1.1, 0.75, 0xf3f1e8, 0.9);
    p.at(0, 0, 0).bar([a[0], hi + 6.55, a[1]], [b[0], hi + 6.55, b[1]], 0.22, 0xb9ad8a);
  }
  const tower: Pt = [3547.6, -7570.4];
  p.at(tower[0], lo - 1, tower[1]).pole(2.7, top - lo + 4.4, 0, 0, 0, CREAM, 18).pole(3, 0.3, 0, top - lo + 4.3, 0, 0x7c5a3a, 18);
  // Railing round the observation roof
  for (let i = 0; i < 4; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % 4];
    p.at(0, 0, 0);
    for (const y of [0.6, 1.1]) p.bar([a[0], top + y, a[1]], [b[0], top + y, b[1]], 0.05, STEEL);
    for (let k = 0; k < 4; k++) p.pole(0.03, 1.1, a[0] + ((b[0] - a[0]) * k) / 4, top, a[1] + ((b[1] - a[1]) * k) / 4, STEEL, 5);
  }
  p.solidPolygon(METEO_HOUSE, 'Dom Meteo', top);
  yield;
}

const MAST: Pt = [3554.8, -7565];
const MAST_H = 48;
/** Lattice mast, red and white in seven bands, narrowing from 3.2 m to 1.1 m, with dishes and red lights. */
function* mast(p: Parts): JobStep {
  const y = getTerrainHeight(...MAST);
  p.at(MAST[0], y, MAST[1], 0.19);
  const half = (h: number): number => 1.6 - (1.05 * h) / MAST_H;
  const LEVELS = 20;
  const dh = MAST_H / LEVELS;
  for (let i = 0; i < LEVELS; i++) {
    const h0 = i * dh - (i === 0 ? 0.6 : 0);
    const h1 = (i + 1) * dh;
    const a = half(Math.max(0, h0));
    const b = half(h1);
    const hex = Math.floor((i * 7) / LEVELS) % 2 === 0 ? 0xb3261e : 0xe6e6e2;
    const c0: V3[] = [[-a, h0, -a], [a, h0, -a], [a, h0, a], [-a, h0, a]];
    const c1: V3[] = [[-b, h1, -b], [b, h1, -b], [b, h1, b], [-b, h1, b]];
    for (let k = 0; k < 4; k++) {
      p.bar(c0[k], c1[k], 0.16, hex).bar(c1[k], c1[(k + 1) % 4], 0.08, hex);
      p.bar(c0[k], c1[(k + 1) % 4], 0.07, hex);
    }
    if (i % 5 === 4) yield;
  }
  // Aerials at the top, dishes on the way up
  p.box(1.7, 0.12, 1.7, 0, MAST_H - 3.4, 0, STEEL);
  for (const [dx, dz] of [[-0.9, 0], [0.9, 0], [0, 0.9]]) p.box(0.28, 2.4, 0.16, dx, MAST_H - 1.8, dz, 0xd7dadb);
  p.pole(0.05, 3.5, 0, MAST_H, 0, STEEL, 6);
  for (const [h, r, yaw] of [[17, 0.9, 0.4], [24, 1.2, 2.6], [31, 0.6, 4.2]]) {
    const k = half(h) + 0.45;
    p.geo(new THREE.CylinderGeometry(r, r, 0.35, 14), Math.sin(yaw) * k, h, Math.cos(yaw) * k, 0xe4e6e6, 'body', Math.PI / 2, 0, -yaw);
  }
  p.box(0.34, 0.4, 0.34, 0, MAST_H + 3.6, 0, 0xffffff, 'beacon');
  for (const s of [-1, 1]) p.box(0.26, 0.3, 0.26, s * half(MAST_H / 2), MAST_H / 2 + 0.2, s * half(MAST_H / 2), 0xffffff, 'beacon');
  p.solid(MAST[0], MAST[1], 1.8, 'Maszt', y + MAST_H);
}

function dome(p: Parts): void {
  const at: Pt = [3503.5, -7568.7];
  const y = getTerrainHeight(...at);
  p.at(at[0], y, at[1]).pole(4.5, 2.2, 0, -0.5, 0, 0xd5d8d6, 20);
  p.geo(new THREE.SphereGeometry(4.65, 20, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.6, 0, 0xeef0ee);
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2;
    p.box(1.3, 1.2, 0.08, Math.sin(a) * 4.5, 0.75, Math.cos(a) * 4.5, 0xffffff, 'window', 0, a, 0);
  }
  p.solid(at[0], at[1], 3.6, 'Pawilon', y + 6);
  // The little round bar beside it
  const b: Pt = [3511.4, -7573.3];
  p.at(b[0], getTerrainHeight(...b), b[1]).pole(1.75, 2.7, 0, -0.3, 0, WOOD, 12).pole(2.3, 1.1, 0, 2.4, 0, 0x4f6a4a, 12, 0.1);
  p.solid(b[0], b[1], 1.6, 'Pawilon');
}

/** The gravity toboggan (all-year run), traced off the orthophoto: a steel trough on posts. */
const TOBOGGAN: Pt[] = ([
  [415, 205], [385, 205], [360, 222], [300, 280], [230, 350], [180, 402], [120, 425], [85, 455], [75, 490], [92, 520], [125, 530], [170, 510],
  [240, 465], [285, 440], [320, 400], [350, 378], [390, 370], [418, 385], [427, 415], [415, 445], [370, 490], [310, 545], [250, 597], [190, 625],
  [150, 655], [133, 690], [145, 720], [185, 732], [230, 720], [330, 690], [350, 684],
] as Pt[]).map(([px, py]): Pt => [3440 + px / 5, -7720 + py / 5]);

function* toboggan(p: Parts): JobStep {
  const curve = new THREE.CatmullRomCurve3(TOBOGGAN.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
  const n = 130;
  const pts = curve.getSpacedPoints(n);
  const dirs = pts.map((q, i) => new THREE.Vector2(pts[Math.min(n, i + 1)].x - pts[Math.max(0, i - 1)].x, pts[Math.min(n, i + 1)].z - pts[Math.max(0, i - 1)].z).normalize());
  const height = pts.map((q) => getTerrainHeight(q.x, q.z) + 0.75);
  p.at(0, 0, 0);
  const section: Array<[number, number]> = [[-0.5, 0.34], [-0.3, 0.04], [0.3, 0.04], [0.5, 0.34]];
  for (let i = 0; i < n; i++) {
    const corner = (j: number, k: number): V3 => [pts[j].x - dirs[j].y * section[k][0], height[j] + section[k][1], pts[j].z + dirs[j].x * section[k][0]];
    for (let k = 0; k < 3; k++) {
      const [a, b, c, d] = [corner(i, k), corner(i, k + 1), corner(i + 1, k + 1), corner(i + 1, k)];
      p.quad(a, b, c, d, 0xb0b7bb).quad(d, c, b, a, 0x8a9095);
    }
    if (i % 3 === 0) {
      p.pole(0.05, 1.1, pts[i].x, height[i] - 1.05, pts[i].z, 0x6f7f72, 5);
      p.solid(pts[i].x, pts[i].z, 0.45, 'Tor saneczkowy');
    }
    if (i % 20 === 19) yield;
  }
  // The tow back up beside it, and its top shed
  const [a, b]: Pt[] = [[3538, -7592], [3523.4, -7680.5]];
  const m = 22;
  for (let i = 0; i < m; i++) {
    const q = (k: number): V3 => {
      const x = a[0] + ((b[0] - a[0]) * k) / m;
      const z = a[1] + ((b[1] - a[1]) * k) / m;
      return [x, getTerrainHeight(x, z) + 0.6, z];
    };
    p.bar(q(i), q(i + 1), 0.3, 0x6b7276).pole(0.06, 0.9, q(i)[0], q(i)[1] - 0.9, q(i)[2], 0x6f7f72, 5);
    p.solid(q(i + 0.5)[0], q(i + 0.5)[2], 0.5, 'Tor saneczkowy');
  }
  p.at(b[0], getTerrainHeight(...b), b[1], 0.16).box(2.8, 3, 7.6, 0, 1.2, -4, 0x4c6b52).box(3.4, 0.16, 8.4, 0, 2.8, -4, 0x3c5542);
  p.solid(b[0] + 0.6, b[1] - 4, 2.4, 'Tor saneczkowy');
  yield;
}

// ---------------------------------------------------------------------------------------------
// The top: square, terrace, viewpoint, take-off
// ---------------------------------------------------------------------------------------------
function umbrellaTable(p: Parts, x: number, z: number, hex: number): void {
  p.at(x, getTerrainHeight(x, z), z, (x * 7) % 3);
  p.pole(0.04, 2.5, 0, 0, 0, STEEL, 6).pole(1.5, 0.45, 0, 2.15, 0, hex, 8, 0.05);
  p.box(1.5, 0.06, 0.75, 0, 0.74, 0, WOOD);
  for (const s of [-1, 1]) p.box(1.5, 0.05, 0.28, 0, 0.45, s * 0.65, WOOD).box(0.08, 0.08, 1.5, s * 0.55, 0.38, 0, DARK_WOOD).box(0.08, 0.74, 0.08, s * 0.55, 0.35, 0.4, DARK_WOOD).box(0.08, 0.74, 0.08, s * 0.55, 0.35, -0.4, DARK_WOOD);
  p.solid(x, z, 0.75, 'Stolik');
}

function binoculars(p: Parts, x: number, z: number, yaw: number): void {
  p.at(x, getTerrainHeight(x, z), z, yaw).pole(0.07, 1.25, 0, 0, 0, 0x3f5d7a, 8);
  for (const s of [-1, 1]) p.geo(new THREE.CylinderGeometry(0.07, 0.09, 0.5, 8), s * 0.1, 1.36, 0, 0x56789a, 'body', Math.PI / 2);
  p.solid(x, z, 0.25, 'Lornetka');
}

function windsock(p: Parts, x: number, z: number, h: number): void {
  p.at(x, getTerrainHeight(x, z), z, 0.9).pole(0.05, h + 0.3, 0, -0.3, 0, 0xe7e9ea, 6);
  const L = 0.42;
  for (let i = 0; i < 5; i++) {
    const g = new THREE.CylinderGeometry(0.28 - (i + 1) * 0.035, 0.28 - i * 0.035, L, 10, 1);
    p.geo(g, 0, h - 0.1 - i * i * 0.035, 0.25 + i * L, i % 2 ? 0xf1f1ee : 0xe0552b, 'body', Math.PI / 2 + 0.1 * i);
  }
  p.solid(x, z, 0.2, 'Rękaw');
}

function* zarTop(p: Parts): JobStep {
  yield* p.paving(ZAR_PLAZA, GRAVEL);
  yield* p.paving(ZAR_TERRACE, 0xb3aca0, 0.045);
  const route = corridorById('zar')?.route;
  const pad = summitPad('zar');
  if (pad && route) {
    // Left open at the mast and the house: they stand beyond the barrier
    yield* p.roadEnd(pad, route[route.length - 2]);
  }
  yield* upperStation(p);
  yield* meteoHouse(p);
  yield* mast(p);
  dome(p);
  yield;
  yield* toboggan(p);

  // The sign people photograph, facing the viewpoint (OSM node 14130530921)
  p.boardSign('zarSign', 3581.7, -7521.7, Math.PI * 1.06, 3.4, 1.5, 'Góra Żar');
  p.boardSign('map', 3554.8, -7527.5, 0.9, 2.1, 1.4, 'Mapa');
  // Trail signpost (OSM node 1261006613); Mały Szlak Beskidzki: Żarnówka Mała, Żar, Kiczera, Kocierska
  p.signpost(3557.4, -7557.4, [['kiczera', 0.5], ['przelKocierska', 0.15], ['zarnowka', 3.5]]);
  binoculars(p, 3554.9, -7531.6, -2.2);
  // The OSM one at the square's east side stands on the turnaround: moved to its edge
  binoculars(p, 3600, -7584.6, 2);
  binoculars(p, 3488, -7573.1, -1.8);
  for (const [x, z, yaw] of [[3577.3, -7515.4, 0.4], [3568.2, -7520.4, 0.4], [3561.3, -7523.6, 0.5], [3571.3, -7523.6, 0.4]]) p.picnicTable(x, z, yaw);
  // Terrace: rows of tables under red and white umbrellas (orthophoto)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) umbrellaTable(p, 3560.4 + c * 3.6 + r * 0.5, -7545.4 + r * 4.1 - c * 0.7, (r + c) % 2 ? 0xc9472f : 0xe8e2d4);
  yield;
  for (const [x, z, yaw] of [[3548, -7551.5, 2.9], [3541, -7551.8, 3.1], [3552.5, -7541, -1.7], [3552, -7535, -1.7]]) p.bench(x, z, yaw);
  for (const [x, z] of [[3563, -7552.5], [3603.2, -7539.5], [3597.8, -7556.5], [3556.6, -7569.8], [3531, -7557.5], [3594.8, -7590], [3557, -7530]]) p.lamp(x, z);
  // Wooden cross on the south-west edge (OSM node 9931404036)
  p.at(3513, getTerrainHeight(3513, -7473.7), -7473.7, 0.5).box(0.26, 6.6, 0.26, 0, 2.9, 0, DARK_WOOD).box(2.4, 0.24, 0.24, 0, 4.8, 0, DARK_WOOD);
  p.solid(3513, -7473.7, 0.3, 'Krzyż');
  // Paragliding take-off: the open south-west slope below the viewpoint
  windsock(p, 3536, -7528, 5.5);
  yield* layOutWing(p, 3527, -7517);
  yield* platterLift(p);
}

/** A paraglider spread on the grass, ready to launch down the slope. */
function* layOutWing(p: Parts, x: number, z: number): JobStep {
  const COLS = [0xe0552b, 0xf3c631, 0xf1f1ee, 0x2d6fc0];
  p.at(0, 0, 0);
  const N = 22;
  const edge = (k: number, chord: number): V3 => {
    const a = ((k / N) * 2 - 1) * 0.75;
    const taper = Math.cos(a) * 1.5;
    const r = 7 - chord * taper;
    const px = x + Math.sin(a) * r;
    const pz = z - Math.cos(a) * r + 6;
    return [px, getTerrainHeight(px, pz) + (chord > 0 && chord < 1.6 ? 0.22 : 0.08), pz];
  };
  for (let k = 0; k < N; k++) {
    const hex = COLS[Math.min(3, Math.floor((Math.abs(k - N / 2 + 0.5) / (N / 2)) * 4))];
    for (const [c0, c1] of [[0, 0.9], [0.9, 1.8]]) p.quad(edge(k, c0), edge(k, c1), edge(k + 1, c1), edge(k + 1, c0), hex).quad(edge(k + 1, c0), edge(k + 1, c1), edge(k, c1), edge(k, c0), hex);
  }
  yield;
}

/** The platter lift beside the piste (OSM way 242452667). */
function* platterLift(p: Parts): JobStep {
  const [a, b]: Pt[] = [[3519.6, -7190.7], [3579, -7488.9]];
  const n = 8;
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const yaw = Math.atan2(dx, dz);
  const top: V3[] = [];
  for (let i = 0; i <= n; i++) {
    const x = a[0] + (dx * i) / n;
    const z = a[1] + (dz * i) / n;
    const y = getTerrainHeight(x, z);
    p.at(x, y, z, yaw).pole(0.14, 7, 0, -0.5, 0, 0x5c7f9c, 8).box(2.6, 0.16, 0.16, 0, 6.3, 0, 0x5c7f9c);
    for (const s of [-1, 1]) p.box(0.1, 0.34, 0.7, s * 1.2, 6.2, 0, 0x3f4a52);
    p.solid(x, z, 0.3, 'Słup wyciągu');
    top.push([x, y + 6.1, z]);
  }
  p.at(0, 0, 0);
  for (let i = 0; i < n; i++) {
    for (const s of [-1.2, 1.2]) {
      const ox = Math.cos(yaw) * s;
      const oz = -Math.sin(yaw) * s;
      p.bar([top[i][0] + ox, top[i][1], top[i][2] + oz], [top[i + 1][0] + ox, top[i + 1][1], top[i + 1][2] + oz], 0.04, 0x30363b);
    }
  }
  yield;
}

// ---------------------------------------------------------------------------------------------
// The reservoir
// ---------------------------------------------------------------------------------------------
/** The plant's fence round the embankment (OSM way 165467916), from the north-west to the east. */
const PLANT_FENCE: Pt[] = [
  [4098.1, -7781.2], [4016, -7797.7], [3966.8, -7804.4], [3862.2, -7792.5], [3712.3, -7773.3], [3642.4, -7763.3], [3620.6, -7754.5], [3547.9, -7707.1],
  [3554.3, -7695.4], [3577.6, -7664.2], [3582.2, -7658.2], [3586.6, -7633.6], [3592.3, -7616], [3602.2, -7596.3], [3599.4, -7590.5],
];
const PLANT_FENCE_SOUTH: Pt[] = [
  [3614.4, -7560], [3614.4, -7514.2], [3609.5, -7500.6], [3609.3, -7487.8], [3610.8, -7484.9], [3623.1, -7454.1], [3636.9, -7433.8], [3653, -7420.2], [3659.8, -7416.3],
  [3691.9, -7404.1], [3806.8, -7384.4], [3851, -7380.5], [3859.4, -7355.8], [3866.5, -7351.6], [3950.2, -7350.4], [4090.2, -7346.8], [4138.7, -7354.2],
];

/** Distance outside the water's edge, positive on land. */
const onBank = (x: number, z: number): number => -signedUpperReservoirDistance(x, z);

const X_SPLIT = 3940;
const reservoirBox = boundsOf(UPPER_RESERVOIR_POLYGON.length ? UPPER_RESERVOIR_POLYGON : [[3624, -7694], [4265, -7451]], 14);

/** Keeps the route and the turnaround open through a fence. */
function clearOfRoute(x: number, z: number): boolean {
  const pad = summitPad('zar');
  if (pad && Math.hypot(x - pad.x, z - pad.z) < pad.radius + 2.5) return true;
  const route = corridorById('zar')?.route ?? [];
  for (let i = Math.max(0, route.length - 60); i + 1 < route.length; i++) {
    const [ax, az] = route[i];
    const dx = route[i + 1][0] - ax;
    const dz = route[i + 1][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x - ax - dx * t, z - az - dz * t) < 4) return true;
  }
  return false;
}

function reservoirArea(west: boolean): SummitArea {
  const box = west ? { ...reservoirBox, maxX: X_SPLIT } : { ...reservoirBox, minX: X_SPLIT };
  return {
    id: west ? 'zar-reservoir-west' : 'zar-reservoir-east',
    // The west half carries the plant's fence, which reaches wider than the water
    box: west ? boundsOf([...PLANT_FENCE, ...PLANT_FENCE_SOUTH], 1) : box,
    build: function* (p) {
      if (UPPER_RESERVOIR_POLYGON.length < 3) return;
      // Whole 5 m cells on either side of the split
      const cells = { minX: box.minX, maxX: west ? X_SPLIT : box.maxX, minZ: box.minZ, maxZ: box.maxZ };
      yield* p.bands(cells, onBank, [-6, 0.6, 2.2, 4.7, 5.3, 10.8], [0x8f8774, 0xb5a98f, BITUMEN, 0xd2ccbe, CONCRETE]);
      if (!west) return;
      p.extra.push(waterSurface());
      yield;
      yield* intake(p);
      // The gate by the square stands open (OSM node 1770048035)
      yield* p.wireFence(PLANT_FENCE, 2, clearOfRoute);
      yield* p.wireFence(PLANT_FENCE_SOUTH, 2, clearOfRoute);
    },
  };
}

function waterSurface(): THREE.Mesh {
  // Drawn a little past the water's edge, into the bank, so no gap shows along it
  const poly = UPPER_RESERVOIR_POLYGON.filter((p, i, all) => {
    const q = all[(i + 1) % all.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 3;
  });
  const area = poly.reduce((s, [x, z], i) => s + x * poly[(i + 1) % poly.length][1] - poly[(i + 1) % poly.length][0] * z, 0);
  const out = area > 0 ? 1 : -1;
  const grown = poly.map(([x, z], i): THREE.Vector2 => {
    const [ax, az] = poly[(i + poly.length - 1) % poly.length];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const l0 = Math.hypot(x - ax, z - az);
    const l1 = Math.hypot(bx - x, bz - z);
    const nx = ((z - az) / l0 + (bz - z) / l1) * out;
    const nz = (-(x - ax) / l0 - (bx - x) / l1) * out;
    const l = Math.hypot(nx, nz) || 1;
    return new THREE.Vector2(x + (nx / l) * 2, -(z + (nz / l) * 2));
  });
  const geo = new THREE.ShapeGeometry(new THREE.Shape(grown));
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, zarWaterMaterial());
  mesh.name = 'zar-water';
  // As far under the nominal level as the two lakes are drawn (movers float on this)
  mesh.position.y = UPPER_RESERVOIR_LEVEL - 0.35;
  mesh.receiveShadow = true;
  return mesh;
}

let waterMat: THREE.MeshStandardMaterial | null = null;
/** Dark and deep over the bitumen-lined bottom. */
export function zarWaterMaterial(): THREE.MeshStandardMaterial {
  return (waterMat ??= createWaterMaterial({ color: 0x1b6a86, roughness: 0.18, metalness: 0.42, transparent: true, opacity: 0.92 }));
}

/** Concrete intake block at the crest with a yellow gantry crane over its gates. */
function* intake(p: Parts): JobStep {
  const [a, b, c, d] = INTAKE_BLOCK;
  const cx = (a[0] + b[0] + c[0] + d[0]) / 4;
  const cz = (a[1] + b[1] + c[1] + d[1]) / 4;
  // Flush with the crest behind it
  const top = Math.max(UPPER_RESERVOIR_LEVEL + 2.5, ...INTAKE_BLOCK.map(([x, z]) => getTerrainHeight(x, z))) + 0.15;
  // Local +X towards the water
  const yaw = Math.atan2(b[0] - c[0], b[1] - c[1]);
  const len = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const wide = Math.hypot(b[0] - a[0], b[1] - a[1]);
  p.at(cx, top, cz, yaw);
  p.box(wide, 16, len, 0, -8, 0, 0xa8a399).box(wide + 0.6, 0.35, len + 0.6, 0, -0.1, 0, 0xc2bdb1);
  // Gate towers on the water side, machinery, lockers
  for (const z of [-9, 0, 9]) p.box(2.6, 2.4, 4.2, wide / 2 - 2, 1.2, z, 0x8f9aa0).box(0.2, 1, 2.2, wide / 2 - 0.65, 1.4, z, 0xffffff, 'window');
  // Gantry crane: two yellow portals on rails, a bridge, the trolley
  for (const z of [-5.5, 1.5]) {
    for (const s of [-1, 1]) p.box(0.5, 6.2, 0.5, s * 4.6, 3.1, z, YELLOW);
    p.box(10.4, 0.7, 0.7, 0, 6.4, z, YELLOW);
  }
  for (const s of [-1, 1]) p.box(0.55, 0.6, 8.4, s * 4.6, 6.4, -2, YELLOW).box(0.3, 0.14, len - 1, s * 4.6, 0.12, 0, 0x4a4f54);
  p.box(3, 1.7, 2.6, 0.6, 7.5, -2, YELLOW);
  yield;
  // Railing round it
  const hw = wide / 2 - 0.2;
  const hl = len / 2 - 0.2;
  const ring: Pt[] = [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]];
  for (let i = 0; i < 4; i++) {
    const q = ring[i];
    const r = ring[(i + 1) % 4];
    for (const y of [0.55, 1.1]) p.bar([q[0], y, q[1]], [r[0], y, r[1]], 0.06, YELLOW);
    const n = Math.ceil(Math.hypot(r[0] - q[0], r[1] - q[1]) / 2.5);
    for (let k = 0; k < n; k++) p.pole(0.04, 1.1, q[0] + ((r[0] - q[0]) * k) / n, 0, q[1] + ((r[1] - q[1]) * k) / n, YELLOW, 5);
  }
  for (const z of [-hl, hl]) {
    p.pole(0.07, 5, -hw, 0, z, 0x30363d, 6).box(0.4, 0.16, 0.4, -hw, 5, z, 0xffffff, 'bulb');
    p.lamps.push(p.world(-hw, 4.8, z));
  }
  p.solidPolygon(INTAKE_BLOCK, 'Ujęcie wody', top + 2.4);
  yield;
}

// ---------------------------------------------------------------------------------------------
// The airfield at the foot (EPZR): gliders parked on the grass by the hangars
// ---------------------------------------------------------------------------------------------
/** x, z, heading of the nose, tow plane: off the orthophoto. */
const PARKED: Array<[number, number, number, boolean]> = [
  [3292, -5961, 1.1, false], [3299, -5941, 0.5, false], [3293.5, -5930, 0.4, false], [3277, -5861, 2.2, false], [3256, -5824, 2.4, false], [3221, -5797, 2.6, true],
];

function aircraft(p: Parts, x: number, z: number, yaw: number, tow: boolean): void {
  const y = getTerrainHeight(x, z);
  const hex = tow ? 0x2f6fb5 : 0xf2f4f4;
  const span = tow ? 10.5 : 15;
  // Nose along +Z; on one wheel a glider leans on a wing tip
  const lean = tow ? 0 : 0.07;
  p.at(x, y, z, yaw);
  p.geo(new THREE.CylinderGeometry(0.12, 0.36, tow ? 4.2 : 4.6, 10), 0, tow ? 1 : 0.62, -1.6, hex, 'body', -Math.PI / 2);
  p.geo(new THREE.SphereGeometry(0.37, 10, 8).scale(1, 1, 3.4), 0, tow ? 1 : 0.62, 0.9, hex);
  p.geo(new THREE.SphereGeometry(0.3, 10, 8).scale(0.95, 0.8, 2.4), 0, tow ? 1.35 : 0.84, 0.95, 0xffffff, 'window');
  p.box(span, 0.09, tow ? 1.4 : 0.85, 0, tow ? 2 : 0.95, 0.1, hex, 'body', 0, 0, lean);
  p.box(0.07, 1.15, 0.8, 0, tow ? 1.5 : 1.15, -3.7, hex).box(2.6, 0.06, 0.5, 0, tow ? 1.1 : 1.7, -3.8, hex);
  if (tow) {
    for (const s of [-1, 1]) p.box(0.08, 1, 0.08, s * 0.8, 0.5, 0.9, 0x30363b).bar([s * 0.35, 1, 0.3], [s * 2.6, 1.95, 0.2], 0.06, hex);
    p.box(1.9, 0.14, 0.05, 0, 1, 2.2, 0x30363b);
  } else p.geo(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 10), 0, 0.2, 0.3, 0x22262a, 'body', 0, 0, Math.PI / 2);
  // Fuselage and wings, in boxes along the span
  const a = p.world(-span / 2, 0, 0.1);
  const b = p.world(span / 2, 0, 0.1);
  p.solidLine([a.x, a.z], [b.x, b.z], tow ? 'Samolot' : 'Szybowiec', 0.4);
  const n = p.world(0, 0, 2);
  const t = p.world(0, 0, -4);
  p.solidLine([n.x, n.z], [t.x, t.z], tow ? 'Samolot' : 'Szybowiec', 0.35);
}

function* airfield(p: Parts): JobStep {
  for (const [x, z, yaw, tow] of PARKED) {
    aircraft(p, x, z, yaw, tow);
    yield;
  }
  windsock(p, 3258, -5872, 6);
  // White corner markers of the grass strip (orthophoto)
  p.at(0, 0, 0);
  for (const [x, z] of [[3256, -5976], [3202, -5950], [3138, -5856], [3104, -5820]]) {
    const y = getTerrainHeight(x, z) + 0.12;
    p.box(2.4, 0.12, 0.5, x, y, z, 0xf2f2ee).box(0.5, 0.12, 2.4, x - 0.95, y, z + 0.95, 0xf2f2ee);
  }
  yield;
}

// ---------------------------------------------------------------------------------------------
// Areas
// ---------------------------------------------------------------------------------------------
const PIECES = 4;

export function zarAreas(): SummitArea[] {
  if (!corridorById('zar')) return [];
  const line: SummitArea[] = [];
  for (let k = 0; k < PIECES; k++) {
    const zAt = (f: number): number => FUNICULAR_LINE[0][1] + (FUNICULAR_LINE[FUNICULAR_LINE.length - 1][1] - FUNICULAR_LINE[0][1]) * f;
    const z1 = zAt(k / PIECES);
    const z0 = zAt((k + 1) / PIECES);
    const xs = [...FUNICULAR_LINE, ...FUNICULAR_LOOP].filter((q) => q[1] > z0 - 200 && q[1] < z1 + 200).map((q) => q[0]);
    line.push({
      id: `zar-line-${k}`,
      box: { minX: Math.min(...xs) - 8, maxX: Math.max(...xs) + 8, minZ: z0, maxZ: z1 },
      build: function* (p) {
        const { main, loop } = tracks();
        yield;
        const i0 = Math.round((k / PIECES) * (main.n - 1));
        const i1 = Math.round(((k + 1) / PIECES) * (main.n - 1));
        yield* layTrack(p, main, i0, i1);
        if (loop.z[0] <= main.z[i0] && loop.z[0] > main.z[i1]) yield* layTrack(p, loop, 0, loop.n - 1);
        // Outside the two halls
        yield* fenceTrack(p, Math.max(i0, 10), Math.min(i1, main.n - 13));
      },
    });
  }
  return [
    { id: 'zar-top', box: { minX: 3448, maxX: 3618, minZ: -7692, maxZ: -7186 }, build: zarTop },
    reservoirArea(true),
    reservoirArea(false),
    ...line,
    {
      id: 'zar-lower-station',
      box: boundsOf(LOWER_STATION, 22),
      build: function* (p) {
        yield* lowerStation(p);
        for (const [x, z] of [[3339, -6218], [3372, -6217], [3377, -6234]]) p.lamp(x, z);
        p.boardSign('map', 3373.6, -6234.4, 1.2, 2.1, 1.4, 'Mapa');
        p.boardSign('zarSign', 3380.5, -6207, 1, 3.2, 1.4, 'Góra Żar');
      },
    },
    { id: 'zar-airfield', box: boundsOf(PARKED.map(([x, z]): Pt => [x, z]), 14), build: airfield },
  ];
}

// ---------------------------------------------------------------------------------------------
// The cars
// ---------------------------------------------------------------------------------------------
const CAR_LENGTH = 11.4;
const CAR_WIDTH = 2.3;
/** m/s on the line, and how hard it starts and stops. */
const CAR_SPEED = 5;
const CAR_ACCEL = 0.35;
/** Seconds at the platforms between two runs. */
const DWELL = 75;
/** Hours of the day the line runs. */
const RUNS_FROM = 8;
const RUNS_TO = 20;
/** Cars are drawn and solid up to here from the view (m). */
const CAR_RANGE = 1000;

/** The car's merged parts: origin on the rails at its middle, +Z uphill. */
class CarParts {
  private readonly lists: Record<'body' | 'window' | 'bulb', { pos: number[]; nor: number[]; col: number[] }> = {
    body: { pos: [], nor: [], col: [] }, window: { pos: [], nor: [], col: [] }, bulb: { pos: [], nor: [], col: [] },
  };
  private add(g: THREE.BufferGeometry, kind: 'body' | 'window' | 'bulb', hex = 0xffffff): void {
    const s = g.toNonIndexed();
    const c = new THREE.Color(hex);
    const l = this.lists[kind];
    l.pos.push(...(s.getAttribute('position').array as Float32Array));
    l.nor.push(...(s.getAttribute('normal').array as Float32Array));
    for (let i = 0; i < s.getAttribute('position').count; i++) l.col.push(c.r, c.g, c.b);
  }
  private box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, kind: 'body' | 'window' | 'bulb' = 'body'): void {
    this.add(new THREE.BoxGeometry(w, h, d).translate(x, y, z), kind, hex);
  }
  // One shared interior. The exterior has opaque glazing, so only the
  // occupied car swaps shells. No extra draw while the player is outside.
  cabin(): THREE.BufferGeometry {
    const trim = 0x182532, lining = 0xd7d9d3, rail = 0xe7a624;
    const length = CAR_LENGTH - 0.6;
    this.box(CAR_WIDTH, 0.12, length, 0, 0.72, 0, 0x344354);
    this.box(CAR_WIDTH, 0.15, length, 0, 3.09, 0, lining);
    for (const side of [-1, 1]) {
      const x = side * (CAR_WIDTH / 2 - 0.06);
      const z = side * length / 2;
      // Windscreen, rubber seal and padded sill.
      this.box(CAR_WIDTH, 0.93, 0.15, 0, 1.21, z, BLUE);
      this.box(CAR_WIDTH, 0.11, 0.23, 0, 1.66, z, trim);
      this.box(CAR_WIDTH, 0.13, 0.17, 0, 2.98, z, YELLOW);
      this.box(CAR_WIDTH, 0.035, 0.14, 0, 2.9, z, trim);
      this.add(new THREE.CylinderGeometry(0.026, 0.026, CAR_WIDTH, 10)
        .rotateZ(Math.PI / 2).translate(0, 1.82, z - side * 0.22), 'body', rail);
      for (const dx of [-0.74, 0.74]) {
        this.box(0.16, 0.052, 0.052, dx, 1.82, z - side * 0.22, trim);
      }
      for (const dx of [-1, 1]) {
        this.box(0.13, 1.29, 0.17, dx * 1.02, 2.3, z, YELLOW);
        this.box(0.04, 1.25, 0.15, dx * 0.94, 2.3, z, trim);
        this.box(0.05, 0.2, 0.05, dx * 0.87, 1.73, z - side * 0.22, trim);
      }
      this.box(0.1, 0.91, length, x, 1.2, 0, lining);
      this.box(0.16, 0.08, length, x, 1.66, 0, trim);
      this.box(0.12, 0.19, length, x, 2.94, 0, trim);
      this.box(0.055, 0.055, length, side * 0.84, 2.81, 0, rail);
      for (let i = -3; i <= 3; i++) {
        const at = i * length / 6;
        this.box(0.13, 1.3, 0.12, x, 2.3, at, trim);
        this.box(0.21, 0.05, 0.05, side * 0.94, 2.81, at, rail);
        if (Math.abs(i) < 3) {
          this.box(0.05, 2, 0.05, side * 0.84, 1.8, at, rail);
          this.box(0.47, 0.13, 1.35, side * 0.79, 1.19, at, BLUE);
          this.box(0.12, 0.42, 1.35, side * 0.99, 1.43, at, BLUE);
        }
      }
    }
    return this.geometry('body');
  }

  build(): { body: THREE.BufferGeometry; window: THREE.BufferGeometry; bulb: THREE.BufferGeometry } {
    const L = CAR_LENGTH;
    const W = CAR_WIDTH;
    for (const z of [-L * 0.33, L * 0.33]) {
      this.box(1.5, 0.35, 2.2, 0, 0.42, z, 0x2c3034);
      for (const s of [-1, 1]) for (const d of [-0.7, 0.7]) this.add(new THREE.CylinderGeometry(0.28, 0.28, 0.1, 12).rotateZ(Math.PI / 2).translate(s * 0.5, 0.4, z + d), 'body', 0x3a3f44);
    }
    // Blue below the windows, yellow above, yellow raked ends
    this.box(W, 1.05, L - 1.6, 0, 1.15, 0, BLUE);
    this.box(W, 0.45, L - 1.4, 0, 2.95, 0, YELLOW);
    this.box(W - 0.3, 0.2, L - 2.2, 0, 3.25, 0, 0xd9a013);
    const bays = 6;
    const bay = (L - 1.6) / bays;
    for (let i = 0; i <= bays; i++) this.box(W, 1.1, 0.18, 0, 2.2, -(L - 1.6) / 2 + i * bay, YELLOW);
    this.box(W - 0.06, 1.1, L - 1.7, 0, 2.2, 0, 0xffffff, 'window');
    for (const s of [-1, 1]) {
      const e = (s * (L - 1.6)) / 2;
      const f = (s * L) / 2;
      const end = new THREE.BufferGeometry();
      const hw = W / 2;
      const P = (x: number, y: number, z: number): number[] => [x, y, z];
      const quads = [
        [P(-hw, 0.62, f), P(hw, 0.62, f), P(hw, 1.7, f), P(-hw, 1.7, f)],
        [P(-hw, 1.7, f), P(hw, 1.7, f), P(hw, 3.17, e + s * 0.35), P(-hw, 3.17, e + s * 0.35)],
        [P(hw, 0.62, f), P(hw, 0.62, e), P(hw, 1.7, e), P(hw, 1.7, f)],
        [P(hw, 1.7, f), P(hw, 1.7, e), P(hw, 3.17, e), P(hw, 3.17, e + s * 0.35)],
        [P(-hw, 0.62, e), P(-hw, 0.62, f), P(-hw, 1.7, f), P(-hw, 1.7, e)],
        [P(-hw, 1.7, e), P(-hw, 1.7, f), P(-hw, 3.17, e + s * 0.35), P(-hw, 3.17, e)],
        [P(-hw, 3.17, e + s * 0.35), P(hw, 3.17, e + s * 0.35), P(hw, 3.17, e), P(-hw, 3.17, e)],
      ];
      const pos: number[] = [];
      for (const q of quads) {
        const order = s > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const k of order) pos.push(...q[k]);
      }
      end.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      end.computeVertexNormals();
      this.add(end, 'body', YELLOW);
      // Windscreen, a hand's breadth proud of the raked front
      const tilt = Math.atan2(0.45, 1.47);
      this.add(new THREE.BoxGeometry(W - 0.4, 1.12, 0.05).rotateX(-s * tilt).translate(0, 2.42, e + s * 0.6), 'window');
      for (const x of [-0.7, 0.7]) this.box(0.3, 0.2, 0.06, x, 1, f + s * 0.02, 0xffffff, 'bulb');
    }
    return { body: this.geometry('body'), window: this.geometry('window'), bulb: this.geometry('bulb') };
  }

  private geometry(k: keyof CarParts['lists']): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.lists[k].pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.lists[k].nor, 3));
    if (k === 'body') g.setAttribute('color', new THREE.Float32BufferAttribute(this.lists[k].col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

// The public entrances, clear of the solid halls and the track fence.
// The upper station also opens onto the terrace by the summit sign.
export const STATIONS = [
  { x: 3354, z: -6218, heading: Math.PI - 0.16, name: 'Międzybrodzie Żywieckie' },
  { x: 3569, z: -7536, heading: Math.PI / 2 - 0.19, name: 'Góra Żar' },
] as const;

export type Station = 0 | 1;

/**
 * The two cars, one at each end of the cable: while one climbs the other comes down, and they pass
 * on the loop. Places follow from one clock; away from the line nothing but the clock runs.
 */
export class FunicularCars {
  readonly group = new THREE.Group();
  private readonly cars: THREE.Group[] = [];
  private readonly boxes: ColliderBox[] = [];
  private cabin!: THREE.Mesh;
  private passenger: { car: number; from: Station } | null = null;
  /** Starts part-way through a run: the cars meet on the loop soon after the game begins. */
  private clock = 190;
  private near = false;
  private readonly mid: [number, number];

  constructor() {
    this.group.name = 'funicular-cars';
    this.mid = [(FUNICULAR_LINE[0][0] + FUNICULAR_LINE[FUNICULAR_LINE.length - 1][0]) / 2, (FUNICULAR_LINE[0][1] + FUNICULAR_LINE[FUNICULAR_LINE.length - 1][1]) / 2];
    this.group.visible = false;
    if (!corridorById('zar')) return;
    const geo = new CarParts().build();
    const m = summitMaterials();
    this.cabin = new THREE.Mesh(new CarParts().cabin(), m.body);
    for (let i = 0; i < 2; i++) {
      const car = new THREE.Group();
      for (const k of ['body', 'window', 'bulb'] as const) {
        const mesh = new THREE.Mesh(geo[k], m[k]);
        mesh.castShadow = k === 'body';
        mesh.receiveShadow = true;
        car.add(mesh);
      }
      this.cars.push(car);
      this.group.add(car);
      for (let b = 0; b < 5; b++) this.boxes.push({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, label: 'Kolejka' });
    }
  }

  /** Position of car 0 (0 at the bottom, 1 at the top) and seconds to departure or arrival. */
  private phase(run: number) {
    const ramp = CAR_SPEED / CAR_ACCEL;
    const L = this.runLength;
    const T = L / CAR_SPEED + ramp;
    const cycle = 2 * (T + DWELL);
    const t = ((run % cycle) + cycle) % cycle;
    const half = t % (T + DWELL);
    const up = t < T + DWELL;
    const u = Math.max(0, half - DWELL);
    let d: number;
    if (u < ramp) d = (CAR_ACCEL * u * u) / 2;
    else if (u > T - ramp) d = L - (CAR_ACCEL * (T - u) * (T - u)) / 2;
    else d = (CAR_SPEED * ramp) / 2 + CAR_SPEED * (u - ramp);
    const f = Math.min(1, Math.max(0, d / L));
    return {
      f: up ? f : 1 - f, moving: u > 0 && u < T,
      departure: Math.max(0, DWELL - half), remaining: T - u, duration: T,
    };
  }

  private runLength = 1250;

  get aboard(): boolean { return this.passenger !== null; }

  open(hour: number): boolean { return hour >= RUNS_FROM && hour < RUNS_TO; }

  station(x: number, z: number): Station | null {
    if (!FEATURES.summits || !this.cars.length) return null;
    if (Math.hypot(x - STATIONS[0].x, z - STATIONS[0].z) <= 6) return 0;
    if (Math.hypot(x - STATIONS[1].x, z - STATIONS[1].z) <= 6 || Math.hypot(x - 3579, z + 7524) <= 5) return 1;
    return null;
  }

  get moving(): boolean { return this.phase(this.clock).moving; }

  /** Advance the shared cable clock to the next stop while waiting outside. */
  wait(): void {
    const phase = this.phase(this.clock);
    if (phase.moving && !this.aboard) this.clock += phase.remaining + 0.01;
  }

  board(from: Station): void {
    const phase = this.phase(this.clock);
    if (phase.moving || this.passenger || !this.cars.length) return;
    const car = phase.f === from ? 0 : 1;
    this.passenger = { car, from };
    // Advance through the unused part of the stop once the rider is aboard.
    this.clock += Math.max(0, phase.departure - 6);
    this.cars[car].visible = false;
    this.group.add(this.cabin);
  }

  leave(): void {
    if (!this.passenger) return;
    this.cars[this.passenger.car].visible = true;
    this.cabin.removeFromParent();
    this.passenger = null;
  }

  trip() {
    if (!this.passenger) return null;
    const { car, from } = this.passenger;
    const phase = this.phase(this.clock);
    const f = car === 0 ? phase.f : 1 - phase.f;
    const progress = from === 0 ? f : 1 - f;
    const dest: Station = from === 0 ? 1 : 0;
    return {
      from, dest, progress, arrived: !phase.moving && progress === 1,
      moving: phase.moving, seconds: Math.ceil(phase.moving ? phase.remaining : phase.departure),
    };
  }

  /** The passenger stands behind the leading windscreen, looking along the rails. */
  film(camera: THREE.PerspectiveCamera, yaw: number, pitch: number): void {
    const dir = this.passenger?.from === 0 ? 1 : -1;
    camera.position.set(0, 2.31, dir * (CAR_LENGTH / 2 - (camera.aspect < 1 ? 1.19 : 1.39)))
      .applyQuaternion(this.cabin.quaternion).add(this.cabin.position);
    camera.quaternion.copy(this.cabin.quaternion);
    camera.rotateY((dir > 0 ? Math.PI : 0) + yaw);
    camera.rotateX(-pitch);
    const fov = camera.aspect < 1 ? 84 : 72;
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  follow(position: THREE.Vector3): number {
    if (!this.passenger) return 0;
    position.copy(this.cabin.position);
    position.y += 0.8;
    return this.cars[this.passenger.car].rotation.y + (this.passenger.from === 0 ? Math.PI : 0);
  }

  update(dt: number, hour: number, viewX: number, viewZ: number): void {
    if (!this.cars.length) return;
    // Out of hours a run that is under way is finished, then both stand at the stations
    if (this.open(hour) || this.aboard || this.moving) this.clock += dt;
    const along = Math.abs(viewZ - this.mid[1]) - 640;
    this.near = FEATURES.summits && (this.aboard || Math.hypot(Math.max(0, along), viewX - this.mid[0]) < CAR_RANGE);
    this.group.visible = this.near;
    if (!this.near) return;
    const { main, west } = tracks();
    this.runLength = main.length - CAR_LENGTH * 2 - 2;
    const { f } = this.phase(this.clock);
    this.place(0, main, f);
    this.place(1, west, 1 - f);
    if (this.passenger) {
      const car = this.cars[this.passenger.car];
      this.cabin.position.copy(car.position);
      this.cabin.quaternion.copy(car.quaternion);
    }
  }

  private place(i: number, t: Track, f: number): void {
    const a = (CAR_LENGTH + 1) / t.length;
    const g = (a + f * (1 - 2 * a)) * (t.n - 1);
    const at = (k: number): V3 => {
      const c = Math.max(0, Math.min(t.n - 1.001, k));
      const j = Math.floor(c);
      const u = c - j;
      return [t.x[j] + (t.x[j + 1] - t.x[j]) * u, t.y[j] + (t.y[j + 1] - t.y[j]) * u, t.z[j] + (t.z[j + 1] - t.z[j]) * u];
    };
    // On its two bogies
    const d = (CAR_LENGTH * 0.33 * (t.n - 1)) / t.length;
    const lo = at(g - d);
    const hi = at(g + d);
    const car = this.cars[i];
    car.position.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2 + 0.12, (lo[2] + hi[2]) / 2);
    const flat = Math.hypot(hi[0] - lo[0], hi[2] - lo[2]);
    car.rotation.set(-Math.atan2(hi[1] - lo[1], flat), Math.atan2(hi[0] - lo[0], hi[2] - lo[2]), 0, 'YXZ');
    const ux = (hi[0] - lo[0]) / flat;
    const uz = (hi[2] - lo[2]) / flat;
    const seg = CAR_LENGTH / 5;
    for (let b = 0; b < 5; b++) {
      const c = this.boxes[i * 5 + b];
      const off = (b - 2) * seg;
      const x = car.position.x + ux * off;
      const z = car.position.z + uz * off;
      const hx = (CAR_WIDTH / 2) * Math.abs(uz) + (seg / 2) * Math.abs(ux);
      const hz = (CAR_WIDTH / 2) * Math.abs(ux) + (seg / 2) * Math.abs(uz);
      c.minX = x - hx;
      c.maxX = x + hx;
      c.minZ = z - hz;
      c.maxZ = z + hz;
    }
  }

  collect(x: number, z: number, pad: number, out: ColliderBox[]): void {
    if (!this.near) return;
    for (const c of this.boxes) {
      if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) out.push(c);
    }
  }

  /** Debug read-out and control: the clock in seconds, and where the cars are. */
  state(setClock?: number) {
    if (setClock !== undefined) this.clock = setClock;
    return { clock: this.clock, ...this.phase(this.clock), trip: this.trip(), cars: this.cars.map((c) => [c.position.x, c.position.y, c.position.z]) };
  }
}

/** Height variation for tests of the track: the slab never under the ground, its steepest grade. */
export function funicularProfile(): { length: number; minClear: number; maxClear: number; maxGrade: number; rise: number } {
  const { main } = tracks();
  let minClear = Infinity;
  let maxClear = -Infinity;
  let maxGrade = 0;
  for (let i = 0; i < main.n; i++) {
    const c = main.y[i] - getTerrainHeight(main.x[i], main.z[i]);
    minClear = Math.min(minClear, c);
    maxClear = Math.max(maxClear, c);
    if (i) maxGrade = Math.max(maxGrade, Math.abs(main.y[i] - main.y[i - 1]) / STEP);
  }
  return { length: main.length, minClear, maxClear, maxGrade, rise: main.y[main.n - 1] - main.y[0] };
}
