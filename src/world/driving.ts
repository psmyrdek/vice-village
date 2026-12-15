/**
 * How NPC drivers drive: the temper each one has, how hard they speed up and brake for what is
 * ahead (the Intelligent Driver Model), and where something lies along the way they are going.
 * TrafficSystem.ts decides what matters to a driver; this file holds the numbers and the maths.
 */

export interface DriverTemper {
  /** Seconds kept to the vehicle ahead. */
  headway: number;
  /** Comfortable acceleration, m/s². */
  accel: number;
  /** How fast they drive against the usual speed of the road. */
  pace: number;
  /** Seconds before they protest at someone blocking the road for no reason. */
  patience: number;
  /** Lets a waiting driver out of a side road now and then. */
  courteous: boolean;
}

export function makeTemper(): DriverTemper {
  const haste = Math.random(); // 0 calm, 1 in a hurry
  return {
    headway: 1.8 - 0.8 * haste + Math.random() * 0.2,
    accel: 1.5 + 1.1 * haste,
    pace: 0.9 + 0.2 * haste,
    patience: 6.5 - 4.5 * haste,
    courteous: haste < 0.45,
  };
}

/** Comfortable braking the model aims for, m/s² (it brakes harder when it must). */
const COMFORT_BRAKE = 2.4;
/** What the tyres give on a dry road, m/s². */
export const MAX_BRAKE = 8.5;

/**
 * Acceleration (m/s²) for a vehicle `gap` m ahead, bumper to bumper, moving at `vLead` along our
 * way (negative: coming at us). `standstill` is the gap left when both stand.
 */
export function followAccel(v: number, gap: number, vLead: number, t: DriverTemper, headwayFactor = 1, standstill = 2): number {
  const closing = (v * (v - vLead)) / (2 * Math.sqrt(t.accel * COMFORT_BRAKE));
  const want = standstill + Math.max(0, v * t.headway * headwayFactor + closing);
  const ratio = want / Math.max(0.2, gap);
  return t.accel * (1 - ratio * ratio);
}

/** Acceleration toward a speed allowed by the road (a bend, a stop line). */
export function cruiseAccel(v: number, target: number, t: DriverTemper): number {
  if (target >= v) return Math.min(t.accel, (target - v) * 1.4);
  return Math.max(-MAX_BRAKE, (target - v) / 0.3);
}

/** The shape of a planned way that the projection needs. */
export interface PlannedPath {
  xs: number[];
  zs: number[];
  cum: number[];
}

export interface PathPlace {
  /** Distance along the path from where we are (negative: behind). */
  ahead: number;
  /** Distance off the path's line, + = right. */
  side: number;
  /** Unit direction of the path there. */
  dx: number;
  dz: number;
}

/**
 * Where (x, z) lies against the stretch of path from `from` to `to` (path distances), measured
 * from `at`: nearest point of the polyline, so a car round the bend is ahead and one on the
 * road beside it is not. False when it is more than `reach` m off the line or past an end.
 */
export function placeOnPath(p: PlannedPath, from: number, to: number, at: number, x: number, z: number, reach: number, out: PathPlace): boolean {
  const { xs, zs, cum } = p;
  let best = reach * reach;
  let found = false;
  for (let i = 0; i < xs.length - 1; i++) {
    if (cum[i + 1] < from) continue;
    if (cum[i] > to) break;
    const len = cum[i + 1] - cum[i];
    if (len < 1e-4) continue;
    const dx = (xs[i + 1] - xs[i]) / len;
    const dz = (zs[i + 1] - zs[i]) / len;
    const rx = x - xs[i];
    const rz = z - zs[i];
    const along = rx * dx + rz * dz;
    const t = Math.max(0, Math.min(len, along));
    const ox = rx - dx * t;
    const oz = rz - dz * t;
    const d2 = ox * ox + oz * oz;
    if (d2 >= best) continue;
    best = d2;
    found = true;
    out.ahead = cum[i] + t - at;
    out.side = rz * dx - rx * dz;
    out.dx = dx;
    out.dz = dz;
  }
  return found && out.ahead > from - at + 0.01 && out.ahead < to - at - 0.01;
}
