import { OSM_POLYLINES, getBridgeDeckAlong, getTerrainHeight } from './mapData';
import { PRZEGIBEK_ROUTE } from './przegibekCorridor';
import basinRoadIndex from './basinRoadIndex.json';

/**
 * Longitudinal smoothness of every road on the map, as drawn: every `step` m (default 5) along
 * each centreline (the core's OSM roads, every chunk road of basinRoadIndex.json and the
 * Przegibek road) the drawn surface height (bridge deck, else the drawn ground the ribbon drapes
 * on). Per road:
 *  - `step`: the largest height change between two samples (grade x step),
 *  - `curv`: the largest second difference |y[i+1] - 2 y[i] + y[i-1]| (m per step², a kink: a
 *    bump, a dip or one riser of a "stair"); a smooth vertical curve on a real road stays under
 *    ~0.05 m at 5 m, a 0.3 m one is a jolt in a car.
 * Totals count the samples whose curvature is over 0.1 / 0.2 / 0.4 m. Used by __vv.roadSteps()
 * and artifacts/real-relief/scripts/road-steps.mjs (the same numbers in node).
 */
export interface RoadStepsRoad {
  name: string;
  length: number;
  step: number;
  curv: number;
  at: [number, number];
}

export interface RoadStepsReport {
  roads: number;
  km: number;
  samples: number;
  over: { c010: number; c020: number; c040: number };
  p99: number;
  maxCurv: number;
  maxStep: number;
  rms: number;
  worst: RoadStepsRoad[];
}

export function roadLines(): Array<{ name: string; points: ReadonlyArray<readonly number[]> }> {
  const out: Array<{ name: string; points: ReadonlyArray<readonly number[]> }> = [];
  for (const p of OSM_POLYLINES) out.push({ name: p.name, points: p.points });
  for (const r of basinRoadIndex as unknown as Array<[string, number, number[][]]>) out.push({ name: r[0], points: r[2] });
  out.push({ name: 'Przegibek (DW 948 / ul. Bielska)', points: PRZEGIBEK_ROUTE });
  return out;
}

const r2 = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

export function measureRoadSteps(
  opts: { step?: number; x?: number; z?: number; r?: number; top?: number } = {}
): RoadStepsReport {
  const step = opts.step ?? 5;
  const r = opts.r ?? Infinity;
  const cx = opts.x ?? 0;
  const cz = opts.z ?? 0;
  // On a bridge deck the road is the deck, unless it passes under it
  const surface = (x: number, z: number, dx: number, dz: number) => getBridgeDeckAlong(x, z, dx, dz) ?? getTerrainHeight(x, z);
  const all: number[] = [];
  const worst: RoadStepsRoad[] = [];
  let km = 0;
  let samples = 0;
  let sumSq = 0;
  let c010 = 0;
  let c020 = 0;
  let c040 = 0;
  let maxStep = 0;
  let maxCurv = 0;
  let roads = 0;
  for (const line of roadLines()) {
    const pts = line.points;
    // Resample by arc length (the road as one curve, not per segment)
    const xs: number[] = [];
    const zs: number[] = [];
    const ux: number[] = [];
    const uz: number[] = [];
    let carry = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      let s = carry;
      for (; s < len; s += step) {
        xs.push(ax + ((bx - ax) * s) / len);
        zs.push(az + ((bz - az) * s) / len);
        ux.push((bx - ax) / len);
        uz.push((bz - az) / len);
      }
      carry = s - len;
    }
    if (xs.length < 3) continue;
    let rStep = 0;
    let rCurv = 0;
    let at: [number, number] = [xs[0], zs[0]];
    let counted = 0;
    let prev2 = NaN;
    let prev1 = NaN;
    for (let i = 0; i < xs.length; i++) {
      if (Math.hypot(xs[i] - cx, zs[i] - cz) > r) {
        prev1 = prev2 = NaN;
        continue;
      }
      const y = surface(xs[i], zs[i], ux[i], uz[i]);
      counted++;
      if (!Number.isNaN(prev1)) {
        const d = Math.abs(y - prev1);
        if (d > rStep) rStep = d;
      }
      if (!Number.isNaN(prev2)) {
        const c = Math.abs(y - 2 * prev1 + prev2);
        all.push(c);
        sumSq += c * c;
        if (c > 0.1) c010++;
        if (c > 0.2) c020++;
        if (c > 0.4) c040++;
        if (c > rCurv) {
          rCurv = c;
          at = [xs[i - 1], zs[i - 1]];
        }
      }
      prev2 = prev1;
      prev1 = y;
    }
    if (counted < 3) continue;
    roads++;
    km += (counted * step) / 1000;
    samples += counted;
    maxStep = Math.max(maxStep, rStep);
    maxCurv = Math.max(maxCurv, rCurv);
    worst.push({ name: line.name, length: Math.round(xs.length * step), step: r2(rStep), curv: r2(rCurv), at: [r2(at[0], 1), r2(at[1], 1)] });
  }
  all.sort((a, b) => a - b);
  worst.sort((a, b) => b.curv - a.curv);
  return {
    roads,
    km: r2(km, 1),
    samples,
    over: { c010, c020, c040 },
    p99: r2(all[Math.floor(all.length * 0.99)] ?? 0, 3),
    maxCurv: r2(maxCurv, 2),
    maxStep: r2(maxStep, 2),
    rms: r2(Math.sqrt(sumSq / Math.max(1, all.length)), 4),
    worst: worst.slice(0, opts.top ?? 15),
  };
}
