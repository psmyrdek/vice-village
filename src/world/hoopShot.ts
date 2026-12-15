/**
 * Rzuty do kosza: the rules and the ball, without three.js (scripts/check-hoops.mjs plays
 * thousands of rounds in node, HoopGame.ts shows one).
 *
 * A round is ten shots from ten spots. A shot is two reactions: a marker sweeps left and right
 * (direction), then down and up (power), and one press stops each. The two values, -1..1 with 0
 * perfect, offset the point the ball is thrown at; everything after that (clean, off the ring or
 * the board and in or out, or wide) is the ball's own flight against the hoop, stepped at a
 * fixed rate, so the same two values from the same spot always end the same way.
 *
 * Frame: metres, origin on the floor under the ring's centre, +z into the court, board behind
 * the ring at z = -0.375.
 */
export const SHOTS_PER_ROUND = 10;
export const BALL_R = 0.121;
const RING_Y = 3.05;
const RING_R = 0.225;
const TUBE = 0.012;
const G = 9.81;
/** Every throw comes down at this slope at the ring (51°), whatever the distance: steep enough to drop in clean. */
const ENTRY_SLOPE = 1.25;
export const RELEASE_Y = 2.2;

export interface Spot {
  /** Degrees round the ring from straight in front (+: toward +x), and the distance to its centre. */
  angle: number;
  dist: number;
}
/** From under the basket out to the three-point line, each a few steps from the one before. */
export const SPOTS: readonly Spot[] = [
  { angle: 0, dist: 3.2 },
  { angle: 28, dist: 3.6 },
  { angle: 0, dist: 4.2 },
  { angle: -30, dist: 4.2 },
  { angle: -48, dist: 4.6 },
  { angle: -14, dist: 5.2 },
  { angle: 14, dist: 5.6 },
  { angle: 36, dist: 5.8 },
  { angle: 18, dist: 6.4 },
  { angle: 0, dist: 6.9 },
];

/** Seconds of a full sweep there and back on shot `i` (0-based). */
export function sweepPeriod(i: number, axis: 'aim' | 'power'): number {
  const k = Math.min(1, i / (SHOTS_PER_ROUND - 1));
  return axis === 'aim' ? 2.1 - 0.75 * k : 1.95 - 0.75 * k;
}
/** The marker at `t` seconds into a sweep: -1 → 1 → -1 at an even speed. */
export function sweepAt(t: number, period: number): number {
  const p = (((t / period) % 1) + 1) % 1;
  return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
}
/**
 * Metres off the ring's centre a stopped marker is worth: more from farther out, and growing
 * towards the ends of the sweep, so a bad press goes wide (a long one over the board) instead
 * of coming back off the glass by luck.
 */
export const aimOffset = (aim: number, dist: number): number => (0.42 + 0.024 * dist) * aim + 1.1 * aim ** 3;
export const powerOffset = (power: number, dist: number): number => (0.48 + 0.027 * dist) * power + 2.6 * power ** 3;

export type Outcome = 'swish' | 'rim' | 'out' | 'miss';
export interface FlightEvent {
  t: number;
  kind: 'ring' | 'board' | 'net' | 'floor';
  /** How hard (m/s). */
  speed: number;
}
export interface Flight {
  /** x, y, z every 1/60 s from the release. */
  path: Float32Array;
  duration: number;
  events: FlightEvent[];
  made: boolean;
  outcome: Outcome;
  /** When it is settled whether the ball is in (s). */
  decidedAt: number;
}
export interface SolidBox {
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
}

const HOOP_BOXES: readonly SolidBox[] = [
  { minX: -0.9, maxX: 0.9, minY: 2.9, maxY: 3.95, minZ: -0.415, maxZ: -0.375 }, // board
  { minX: -0.06, maxX: 0.06, minY: 3.015, maxY: 3.045, minZ: -0.375, maxZ: -0.235 }, // ring's bracket
  { minX: -0.07, maxX: 0.07, minY: 0, maxY: 3.75, minZ: -2.22, maxZ: -2.08 }, // pole
];
export const PATH_HZ = 60;
const STEP = 1 / 480;
const MAX_T = 4.5;

/** Where the shooter stands for a spot. */
export function spotPosition(s: Spot): [x: number, z: number] {
  const a = (s.angle * Math.PI) / 180;
  return [Math.sin(a) * s.dist, Math.cos(a) * s.dist];
}

/**
 * The whole flight of a shot thrown from (x, z) at height `releaseY`. `boxes`: other solids it
 * may land on (a parked car); `bounce`: how lively the floor is (settled snow takes it away).
 */
export function flyShot(x: number, z: number, aim: number, power: number, releaseY = RELEASE_Y, boxes: readonly SolidBox[] = [], bounce = 0.74): Flight {
  const dist = Math.hypot(x, z) || 1e-6;
  const dx = -x / dist;
  const dz = -z / dist;
  // Aimed at the ring's centre, off by the two markers: sideways (right of the throw) and long / short
  const long = powerOffset(power, dist);
  const right = aimOffset(aim, dist);
  const tx = dx * long - dz * right;
  const tz = dz * long + dx * right;
  const p = [x + dx * 0.25, releaseY, z + dz * 0.25];
  const run = Math.hypot(tx - p[0], tz - p[2]);
  const rise = RING_Y - releaseY;
  const slope = ENTRY_SLOPE + (2 * rise) / run;
  const flat = Math.sqrt((G * run * run) / (2 * (run * slope - rise)));
  const v = [((tx - p[0]) / run) * flat, slope * flat, ((tz - p[2]) / run) * flat];

  const events: FlightEvent[] = [];
  const path: number[] = [];
  let touched = false;
  let entered = false; // through the ring's plane from above, not yet out of the net
  let madeAt = -1;
  let fellAt = -1;
  let floors = 0;
  let t = 0;
  let next = 0;
  const note = (kind: FlightEvent['kind'], s: number): void => {
    const last = events[events.length - 1];
    if (s > 0.35 && !(last && last.kind === kind && t - last.t < 0.06)) events.push({ t, kind, speed: s });
  };
  const bounceOff = (nx: number, ny: number, nz: number, depth: number, e: number, drag: number): number => {
    p[0] += nx * depth;
    p[1] += ny * depth;
    p[2] += nz * depth;
    const vn = v[0] * nx + v[1] * ny + v[2] * nz;
    if (vn >= 0) return 0;
    // The normal part turns round, the rest is braked a little
    const n = [nx, ny, nz];
    for (let i = 0; i < 3; i++) {
      const along = v[i] - vn * n[i];
      v[i] = along * drag - e * vn * n[i];
    }
    return -vn;
  };

  while (t < MAX_T) {
    if (t >= next - 1e-9) {
      path.push(p[0], p[1], p[2]);
      next += 1 / PATH_HZ;
    }
    const y0 = p[1];
    v[1] -= G * STEP;
    for (let i = 0; i < 3; i++) p[i] += v[i] * STEP;
    t += STEP;

    const rho = Math.hypot(p[0], p[2]);
    if (entered && p[1] > 2.6) {
      // In the net: it takes the sideways speed and slows the fall
      const k = Math.exp(-14 * STEP);
      v[0] *= k;
      v[2] *= k;
      if (v[1] < -2.6) v[1] += (-2.6 - v[1]) * (1 - k);
      const free = Math.max(0.02, RING_R - BALL_R - (RING_Y - p[1]) * 0.12);
      if (rho > free && p[1] < RING_Y) {
        p[0] *= free / rho;
        p[2] *= free / rho;
      }
    } else if (!entered && y0 >= RING_Y && p[1] < RING_Y && rho < RING_R) {
      entered = true;
    } else if (entered && p[1] > RING_Y && madeAt < 0) {
      entered = false; // popped back out before it dropped
    }
    if (entered && madeAt < 0 && p[1] < RING_Y - 0.12) {
      madeAt = t;
      events.push({ t, kind: 'net', speed: -v[1] });
    }

    if (p[1] > 2.4 && madeAt < 0) {
      // The ring: a circle of thin tube
      if (rho > 1e-5) {
        const qx = (p[0] / rho) * RING_R;
        const qz = (p[2] / rho) * RING_R;
        const ex = p[0] - qx;
        const ey = p[1] - RING_Y;
        const ez = p[2] - qz;
        const d = Math.hypot(ex, ey, ez);
        if (d < BALL_R + TUBE && d > 1e-6) {
          const s = bounceOff(ex / d, ey / d, ez / d, BALL_R + TUBE - d, 0.5, 0.97);
          touched = true;
          note('ring', s);
        }
      }
    }
    for (const list of [HOOP_BOXES, boxes]) {
      for (const b of list) {
        const cx = Math.min(b.maxX, Math.max(b.minX, p[0]));
        const cy = Math.min(b.maxY, Math.max(b.minY, p[1]));
        const cz = Math.min(b.maxZ, Math.max(b.minZ, p[2]));
        const ex = p[0] - cx;
        const ey = p[1] - cy;
        const ez = p[2] - cz;
        const d = Math.hypot(ex, ey, ez);
        if (d >= BALL_R || d < 1e-6) continue;
        const s = bounceOff(ex / d, ey / d, ez / d, BALL_R - d, 0.62, 0.95);
        if (list === HOOP_BOXES && madeAt < 0) touched = true;
        note(list === HOOP_BOXES ? 'board' : 'floor', s);
      }
    }
    if (p[1] < BALL_R) {
      note('floor', bounceOff(0, 1, 0, BALL_R - p[1], bounce, 0.84));
      floors++;
    }
    if (madeAt < 0 && fellAt < 0 && v[1] < 0 && p[1] < 2.5) fellAt = t;
    if (floors >= 3 && t > 2) break;
  }
  const made = madeAt >= 0;
  return {
    path: Float32Array.from(path),
    duration: (path.length / 3 - 1) / PATH_HZ,
    events,
    made,
    outcome: made ? (touched ? 'rim' : 'swish') : touched ? 'out' : 'miss',
    decidedAt: made ? madeAt : fellAt >= 0 ? fellAt : t,
  };
}

export type Phase = 'walk' | 'aim' | 'power' | 'throw' | 'flight' | 'after' | 'done';
/** Seconds of the phases that end by themselves. */
export const PHASE_S = { walk: 0.95, throw: 0.42, after: 0.75 } as const;
/** The result ignores presses this long, so a late tap does not start a new round. */
const DONE_HOLD = 0.7;

/** One round: what the player is doing now, what they did, and when the next thing starts. */
export class HoopRound {
  phase: Phase = 'walk';
  /** Seconds in the phase. */
  t = 0;
  /** The shot under way, 0-based; SHOTS_PER_ROUND once the round is over. */
  shot = 0;
  readonly results: boolean[] = [];
  aim = 0;
  power = 0;
  flight: Flight | null = null;
  private offset = 0;

  /** `fly` makes the flight of the shot (with the world's extras); `random` starts each sweep somewhere else. */
  constructor(private readonly fly: (spot: number, aim: number, power: number) => Flight, private readonly random: () => number = Math.random) {}

  get made(): number {
    return this.results.filter(Boolean).length;
  }
  get over(): boolean {
    return this.phase === 'done';
  }
  /** The marker of the axis being swept, or where it was stopped. */
  marker(axis: 'aim' | 'power'): number {
    if (this.phase === axis) return sweepAt(this.t + this.offset, sweepPeriod(this.shot, axis));
    return axis === 'aim' ? this.aim : this.power;
  }

  private enter(phase: Phase): void {
    this.phase = phase;
    this.t = 0;
    if (phase === 'aim' || phase === 'power') {
      // From one of the ends inwards: never already in the middle
      this.offset = (this.random() < 0.5 ? 0 : 0.5) * sweepPeriod(this.shot, phase);
    }
  }

  /** The one button. Returns whether it did something. */
  press(): boolean {
    if (this.phase === 'aim') {
      this.aim = this.marker('aim');
      this.enter('power');
    } else if (this.phase === 'power') {
      this.power = this.marker('power');
      this.enter('throw');
    } else return false;
    return true;
  }

  /** Takes the shot with chosen values, from wherever the round is before the throw. */
  shoot(aim: number, power: number): boolean {
    if (this.phase !== 'walk' && this.phase !== 'aim' && this.phase !== 'power') return false;
    this.aim = Math.max(-1, Math.min(1, aim));
    this.power = Math.max(-1, Math.min(1, power));
    this.enter('throw');
    return true;
  }

  /** The result has been up long enough for a press to mean a new round. */
  get canRestart(): boolean {
    return this.phase === 'done' && this.t >= DONE_HOLD;
  }

  update(dt: number): void {
    this.t += dt;
    if (this.phase === 'walk' && this.t >= PHASE_S.walk) this.enter('aim');
    else if (this.phase === 'throw' && this.t >= PHASE_S.throw) {
      const over = this.t - PHASE_S.throw;
      this.flight = this.fly(this.shot, this.aim, this.power);
      this.enter('flight');
      this.t = over;
    } else if (this.phase === 'flight' && this.t >= this.flight!.decidedAt) {
      this.results.push(this.flight!.made);
      const t = this.t;
      this.enter('after');
      this.sinceRelease = t;
    } else if (this.phase === 'after') {
      this.sinceRelease += dt;
      if (this.t >= PHASE_S.after) {
        this.shot++;
        this.enter(this.shot >= SHOTS_PER_ROUND ? 'done' : 'walk');
      }
    }
  }

  private sinceRelease = 0;
  /** Seconds since the ball left the hands, NaN while it is in them. */
  get ballTime(): number {
    return this.phase === 'flight' ? this.t : this.phase === 'after' ? this.sinceRelease : NaN;
  }
}
