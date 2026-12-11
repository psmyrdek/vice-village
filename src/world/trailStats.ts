import { MTB_TRAILS, pointOnTrail, type MtbTrail } from './mtbTrails';

/**
 * How much of each MTB trail actually goes downhill (scripts/trail-report.mjs in node,
 * __vv.trailStats() in the game). Measured on the bench (the riding surface without the built
 * jumps, mtbTrails.ts) every 2 m, grades over 10 m. The bench never rises (it is filled up where
 * the ground would), so climbs are also measured on the natural ground at the line, and the fill
 * that hides them is reported (`maxFill`).
 */
export interface TrailStats {
  id: string;
  length: number;
  /** Bench height start minus finish (m). */
  drop: number;
  /** drop / length (%). */
  avgGrade: number;
  /** Shares of the length (%) descending over 6 % / over 12 %, steeper than 20 %, and near flat (|grade| < 4 %). */
  over6: number;
  over12: number;
  over20: number;
  flat: number;
  /** Longest continuous stretch under 4 % either way (m) and where it starts (arc length). */
  longestFlat: number;
  longestFlatAt: number;
  /** Steepest grade over 10 m (%, negative is down). */
  steepest: number;
  /** Ground at the line: sum of rises (m, over 10 m windows) and the steepest rise (%). */
  groundClimb: number;
  groundMaxRise: number;
  /** Arc length (m) where the ground's steepest rise ends. */
  groundMaxRiseAt: number;
  /** Most the bench stands above the ground at the line (m). */
  maxFill: number;
}

const STEP = 2;
const WIN = 5; // samples: 10 m

export function trailStats(t: MtbTrail, terrain: (x: number, z: number) => number): TrailStats {
  const p = { x: 0, z: 0, nx: 0, nz: 0 };
  const bench: number[] = [];
  const ground: number[] = [];
  const onRoad: boolean[] = [];
  const n = Math.floor(t.length / STEP) + 1;
  for (let i = 0; i < n; i++) {
    const s = Math.min(t.length, i * STEP);
    pointOnTrail(t, s, p);
    const k = Math.min(t.bench.length - 1, Math.round(s / 0.5));
    const g = terrain(p.x, p.z);
    const road = t.road.some(([a, b]) => s >= a - 1 && s <= b + 1);
    onRoad.push(road);
    // On a road span the surface is the road (the ground there)
    bench.push(road ? g : Math.max(t.bench[k], g));
    ground.push(g);
  }
  let over6 = 0;
  let over12 = 0;
  let over20 = 0;
  let flat = 0;
  let steepest = 0;
  let run = 0;
  let longest = 0;
  let longestAt = 0;
  let groundClimb = 0;
  let groundMaxRise = -1;
  let groundMaxRiseAt = 0;
  let maxFill = 0;
  const half = Math.floor(WIN / 2);
  for (let i = 0; i < n - 1; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n - 1, a + WIN);
    const gr = (bench[b] - bench[a]) / ((b - a) * STEP);
    const seg = STEP;
    if (gr < -0.06) over6 += seg;
    if (gr < -0.12) over12 += seg;
    if (gr < -0.2) over20 += seg;
    if (Math.abs(gr) < 0.04) {
      flat += seg;
      run += seg;
      if (run > longest) {
        longest = run;
        longestAt = (i + 1) * STEP - run;
      }
    } else run = 0;
    steepest = Math.min(steepest, gr);
    if (!onRoad[i]) maxFill = Math.max(maxFill, bench[i] - ground[i]);
  }
  for (let i = WIN; i < n; i += WIN) {
    const d = ground[i] - ground[i - WIN];
    if (d > 0) groundClimb += d;
    if (d / (WIN * STEP) > groundMaxRise) {
      groundMaxRise = d / (WIN * STEP);
      groundMaxRiseAt = i * STEP;
    }
  }
  const L = t.length;
  const pc = (v: number): number => Math.round((v / L) * 1000) / 10;
  const drop = bench[0] - bench[n - 1];
  return {
    id: t.id,
    length: Math.round(L),
    drop: Math.round(drop * 10) / 10,
    avgGrade: Math.round((drop / L) * 1000) / 10,
    over6: pc(over6),
    over12: pc(over12),
    over20: pc(over20),
    flat: pc(flat),
    longestFlat: longest,
    longestFlatAt: longestAt,
    steepest: Math.round(steepest * 1000) / 10,
    groundClimb: Math.round(groundClimb * 10) / 10,
    groundMaxRise: Math.round(groundMaxRise * 1000) / 10,
    groundMaxRiseAt,
    maxFill: Math.round(maxFill * 100) / 100,
  };
}

export function allTrailStats(terrain: (x: number, z: number) => number): TrailStats[] {
  return MTB_TRAILS.map((t) => trailStats(t, terrain));
}
