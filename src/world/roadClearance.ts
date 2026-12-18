/**
 * Every carriageway, track and river bed in the game in one spatial index, whatever file it
 * comes from: the Zarzecze core streets, every streamed chunk's roads (loaded or not, from
 * basinRoadIndex.json), the Przegibek road, the railway and the rivers. Used by anything that
 * must stand beside a road and never in it (street sign posts) and by the debug audit that
 * proves it.
 */
import roadIndex from './basinRoadIndex.json';
import { BASIN_RIVERS, OSM_RAILWAYS, PRZEGIBEK_ROUTE, ROADS, junctionAreaGap, pointToSegmentDistance, widenForDrift } from './mapData';

export type ClearKind = 'road' | 'rail' | 'river';

export interface ClearSegment {
  kind: ClearKind;
  name: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  /** Half width of the carriageway / track bed / river (m), as built. */
  half: number;
}

/** A basin road as built (drift-widened), for junction finding. */
export interface IndexedRoad {
  name: string;
  width: number;
  points: Array<[number, number]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const BASIN_ROADS: IndexedRoad[] = (roadIndex as Array<[string, number, number[][]]>).map(([name, w, pts]) => {
  const points = pts.map((p): [number, number] => [p[0], p[1]]);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { name: name.trim() || 'Droga lokalna', width: widenForDrift(w), points, minX, maxX, minZ, maxZ };
});

/** Names the expressway's carriageways and ramps go by: no street name plate carries one. */
export const EXPRESSWAY_NAMES: ReadonlySet<string> = new Set(
  (roadIndex as unknown as Array<[string, number, number[][], number?]>).filter((r) => ((r[3] ?? 0) & 8) !== 0).map((r) => r[0].trim())
);

/** A ramp's first metres off a street or roundabout: its mouth, which the street's pavement crosses. */
const RAMP_MOUTH = 7;
const EXP_CELL = 40;
/** The expressway's carriageways and ramps (without the ramps' mouths) by 40 m bins: [ax, az, bx, bz, half width, cut at a, cut at b]. */
const expresswayGrid = (() => {
  const all = roadIndex as unknown as Array<[string, number, number[][], number?]>;
  const streetEnds = new Set<string>();
  const key = (p: number[]): string => `${Math.round(p[0])},${Math.round(p[1])}`;
  for (const r of all) if (((r[3] ?? 0) & 8) === 0) for (const p of r[2]) streetEnds.add(key(p));
  const out = new Map<number, number[][]>();
  for (const r of all) {
    if (((r[3] ?? 0) & 8) === 0) continue;
    const pts = r[2];
    const half = widenForDrift(r[1]) / 2;
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const from = streetEnds.has(key(pts[0])) ? RAMP_MOUTH : 0;
    const to = total - (streetEnds.has(key(pts[pts.length - 1])) ? RAMP_MOUTH : 0);
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) || 1;
      const a = Math.max(0, from - s) / l;
      const b = Math.min(l, to - s) / l;
      s += l;
      if (b <= a) continue;
      const seg = [
        pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * a, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * a,
        pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * b, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * b,
        half,
        // Cut square where the mouth was taken off (no round end reaching back into it)
        a > 0 ? 1 : 0,
        b < 1 ? 1 : 0,
      ];
      const pad = half + 3;
      for (let cx = Math.floor((Math.min(seg[0], seg[2]) - pad) / EXP_CELL); cx <= Math.floor((Math.max(seg[0], seg[2]) + pad) / EXP_CELL); cx++) {
        for (let cz = Math.floor((Math.min(seg[1], seg[3]) - pad) / EXP_CELL); cz <= Math.floor((Math.max(seg[1], seg[3]) + pad) / EXP_CELL); cz++) {
          const k = (cx + 4096) * 8192 + (cz + 4096);
          const list = out.get(k);
          if (list) list.push(seg);
          else out.set(k, [seg]);
        }
      }
    }
  }
  return out;
})();

/**
 * (x, z) lies on a carriageway or ramp of the expressway, or within `margin` m of its edge, in
 * plan: where it runs on a viaduct the ground under it is another matter (getBridgeDeckHeight).
 */
export function isOnExpressway(x: number, z: number, margin = 0): boolean {
  const list = expresswayGrid.get((Math.floor(x / EXP_CELL) + 4096) * 8192 + (Math.floor(z / EXP_CELL) + 4096));
  if (!list) return false;
  for (const s of list) {
    if (pointToSegmentDistance(x, z, s[0], s[1], s[2], s[3]) > s[4] + margin) continue;
    const t = (x - s[0]) * (s[2] - s[0]) + (z - s[1]) * (s[3] - s[1]);
    if ((s[5] && t < 0) || (s[6] && t > (s[2] - s[0]) ** 2 + (s[3] - s[1]) ** 2)) continue;
    return true;
  }
  return false;
}

const CELL = 50;
const grid = new Map<string, ClearSegment[]>();
let built = false;

function add(seg: ClearSegment): void {
  const pad = seg.half;
  const c0x = Math.floor((Math.min(seg.x1, seg.x2) - pad) / CELL);
  const c1x = Math.floor((Math.max(seg.x1, seg.x2) + pad) / CELL);
  const c0z = Math.floor((Math.min(seg.z1, seg.z2) - pad) / CELL);
  const c1z = Math.floor((Math.max(seg.z1, seg.z2) + pad) / CELL);
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      const key = `${cx},${cz}`;
      const list = grid.get(key);
      if (list) list.push(seg);
      else grid.set(key, [seg]);
    }
  }
}

function addLine(kind: ClearKind, name: string, points: Array<[number, number]>, half: number): void {
  for (let i = 0; i < points.length - 1; i++) {
    const [x1, z1] = points[i];
    const [x2, z2] = points[i + 1];
    add({ kind, name, x1, z1, x2, z2, half });
  }
}

/** Built on first use (the core roads are filled in at module load of mapData). */
function ensureBuilt(): void {
  if (built) return;
  built = true;
  for (const r of ROADS) add({ kind: 'road', name: r.name, x1: r.x1, z1: r.z1, x2: r.x2, z2: r.z2, half: r.width / 2 });
  for (const r of BASIN_ROADS) addLine('road', r.name, r.points, r.width / 2);
  addLine('road', 'Przegibek', PRZEGIBEK_ROUTE as Array<[number, number]>, 5);
  for (const rail of OSM_RAILWAYS) addLine('rail', rail.name, rail.points, 2.5);
  for (const rv of BASIN_RIVERS) addLine('river', rv.name, rv.points, rv.width / 2);
}

/** Calls `fn` for every segment whose cell lies within `radius` of (x, z) (each once). */
export function forEachClearSegment(x: number, z: number, radius: number, fn: (s: ClearSegment) => void): void {
  ensureBuilt();
  const c0x = Math.floor((x - radius) / CELL);
  const c1x = Math.floor((x + radius) / CELL);
  const c0z = Math.floor((z - radius) / CELL);
  const c1z = Math.floor((z + radius) / CELL);
  const seen = new Set<ClearSegment>();
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      const list = grid.get(`${cx},${cz}`);
      if (!list) continue;
      for (const s of list) {
        if (seen.has(s)) continue;
        seen.add(s);
        fn(s);
      }
    }
  }
}

/**
 * Distance (m) from (x, z) to the nearest edge of any carriageway, track or river within
 * `radius`: negative inside one. `Infinity` when nothing is that close.
 */
export function clearanceAt(x: number, z: number, radius = 20): { gap: number; seg: ClearSegment | null } {
  let gap = Infinity;
  let seg: ClearSegment | null = null;
  forEachClearSegment(x, z, radius, (s) => {
    const g = pointToSegmentDistance(x, z, s.x1, s.z1, s.x2, s.z2) - s.half;
    if (g < gap) {
      gap = g;
      seg = s;
    }
  });
  // Junction corners reach past both roads' edges with their kerb fillets
  const jg = junctionAreaGap(x, z);
  if (jg < gap) {
    gap = jg;
    seg = null;
  }
  return { gap, seg };
}
