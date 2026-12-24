import { BRIDGE_BARRIERS, isBelowBarrier, type ColliderBox } from '../world/mapData';
import {
  type Pt,
  type RideEnd,
  type RideExit,
  findRideSpot,
  rideExits,
  ridePoints,
  wrapAngle,
} from '../world/rideNetwork';

/**
 * Steers a bike whose rider only pedals (the turbo trainer): down the middle of the road or
 * trail, through the exit the rider picked at each junction, round anything in the way, slowing
 * for bends, closed level crossings and whatever cannot be passed. It only produces steering and
 * braking: the bike itself stays on its ordinary physics.
 */

export interface RideControls {
  steer: number;
  brake: number;
  /** The rider's power goes to the wheel (false while holding back for something ahead). */
  drive: boolean;
}

export interface RideChoice {
  exits: readonly RideExit[];
  chosen: number;
  /** Metres to the junction (negative just past it). */
  dist: number;
  /** Too late to pick: the bike is already turning in. */
  locked: boolean;
}

interface Leg {
  pts: Pt[];
  end: RideEnd;
  half: number;
  /** Points that stay exactly as they are: a trail's own line, a turning loop. */
  fixed: (i: number) => boolean;
}

interface Decision {
  exits: RideExit[];
  chosen: number;
  /** First leg of the chosen exit. */
  leg: number;
}

/** A run's route (RunRoute in src/world/Runs.ts), as far as the guide needs it. */
interface RunLine {
  project(x: number, z: number, sMin: number, sMax: number, out: { s: number; d: number }): void;
}

interface Mover {
  position: { x: number; y: number; z: number };
  heading: number;
  forwardSpeed: number;
}

/** How near a path has to be for the guide to take the bike up (m), and how far off it lets go. */
export const RIDE_REACH = 8;
const LOST = 12;
/** Route kept ahead of the bike, and behind it (m). */
const AHEAD = 270;
const BEHIND = 25;
/** Corner rounding: half window of the running average (points, about a metre each). */
const ROUND = 5;
/** Trusted lateral grip and braking (m/s²). */
const LATERAL = 2.7;
const BRAKING = 3.2;
/** On the MTB trails: a hop takes away steering and brakes for a moment, so everything is done earlier. */
const TRAIL_LATERAL = 2.8;
const TRAIL_BRAKING = 2;
const TRAIL_MAX = 7;
/** Clearance kept from the middle of the bike to a solid (the bike's own radius is 0.48). */
const CLEAR = 0.9;
const TURN_TRIM = 5;
/** An exit can be picked this long before the junction (s), and never from nearer than this (m). */
const PICK_S = 16;
const PICK_M = 110;
/** A junction being ridden stays on show until this far past it (m), unless the next is this near (s, m). */
const SHOWN_PAST = 5;
const NEXT_S = 7;
const NEXT_M = 45;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class RideGuide {
  private run: RunLine | null = null;
  private mtb = false;
  private legs: Leg[] = [];
  private decisions: Decision[] = [];
  private xs: number[] = [];
  private zs: number[] = [];
  private cum: number[] = [];
  /** Index of each leg's first point in the line. */
  private legAt: number[] = [];
  private s = 0;
  private side = 0;
  private blockedFor = 0;
  private offLine = 0;
  private limit = Infinity;
  private lookIn = 0;
  private readonly onRun = { s: 0, d: 0 };
  /** Where the bike was when last placed on the line. */
  private last: Pt = [0, 0];

  public get active(): boolean {
    return this.legs.length > 0;
  }

  public reset(): void {
    this.legs = [];
    this.decisions = [];
    this.s = this.side = this.blockedFor = this.offLine = this.lookIn = 0;
  }

  /** The route of the timed run under way: junctions go its way unless the rider picks otherwise. */
  public followRun(route: RunLine | null): void {
    if (route === this.run) return;
    this.run = route;
    this.reset();
  }

  /** For the debug API. */
  public get debug() {
    return {
      active: this.active,
      offLine: this.offLine,
      side: this.side,
      limitKmh: Number.isFinite(this.limit) ? this.limit * 3.6 : null,
      path: this.active ? this.legs[this.legIndex()].end.path.name : null,
    };
  }

  /** The junction ahead, or the one being ridden through (`locked`), else null. */
  public choice(speed: number): RideChoice | null {
    let riding: RideChoice | null = null;
    for (const d of this.decisions) {
      const dist = this.cum[this.legAt[d.leg]] - this.s;
      if (dist < 2.5 + speed) {
        if (dist > -SHOWN_PAST) riding = { exits: d.exits, chosen: d.chosen, dist, locked: true };
        continue;
      }
      const within = riding ? Math.max(NEXT_M, speed * NEXT_S) : Math.max(PICK_M, speed * PICK_S);
      return dist < within ? { exits: d.exits, chosen: d.chosen, dist, locked: false } : riding;
    }
    return riding;
  }

  /** Picks exit `index` of the junction `choice()` reports. */
  public choose(index: number, speed: number): void {
    const choice = this.choice(speed);
    const d = choice && !choice.locked && this.decisions.find((o) => o.exits === choice.exits);
    if (!d || index === d.chosen || !d.exits[index]) return;
    d.chosen = index;
    this.legs.length = d.leg;
    this.decisions.length = this.decisions.indexOf(d) + 1;
    for (const end of d.exits[index].ends) this.legs.push(this.legOf(end));
    this.extend();
    this.relocate();
  }

  /** Next exit to the left (-1) or to the right (+1) of the one picked. */
  public shift(step: -1 | 1, speed: number): void {
    const c = this.choice(speed);
    if (c) this.choose(clamp(c.chosen + step, 0, c.exits.length - 1), speed);
  }

  /**
   * Keeps the line on the path the bike is on, without steering it (a rider who steers: the bike
   * computer's profile). False where there is none within reach, or more than `lost` m off it.
   */
  public track(dt: number, m: Mover, mtb: boolean, lost: number): boolean {
    const { x, z } = m.position;
    const speed = Math.max(0, m.forwardSpeed);
    if (this.active && mtb !== this.mtb) this.reset();
    if (this.active) {
      this.project(x, z, 3, 8 + speed * dt * 3);
      if (this.offLine > lost) this.reset(); // put down somewhere else
    }
    if (!this.active) {
      // Off the paths: look for one a few times a second, the rider steers until then
      this.lookIn -= dt;
      if (this.lookIn > 0) return false;
      this.lookIn = 0.25;
      if (!this.takeUp(x, z, m.heading, mtb)) return false;
    }
    this.extend();
    return true;
  }

  /** The bike rides its line the other way (the rider has turned round). */
  public opposes(heading: number): boolean {
    const i = Math.min(this.indexAt(this.s), this.xs.length - 4);
    return this.active && i >= 0 && Math.cos(this.heading(i, i + 3) - heading) < -0.2;
  }

  /** The point of the line `d` metres ahead of the bike, or null beyond its end. */
  public ahead(d: number): Pt | null {
    return this.active && this.s + d <= this.cum[this.cum.length - 1] ? this.at(this.s + d, 0) : null;
  }

  /**
   * Controls for this frame, or null where there is no path to follow (the rider steers then).
   * `solids`: what the bike collides with; `gates`: level crossings not to be entered.
   */
  public update(
    dt: number,
    m: Mover,
    mtb: boolean,
    grip: number,
    solids: readonly ColliderBox[],
    gates: ReadonlyArray<{ x: number; z: number; half: number }>
  ): RideControls | null {
    const { x, z } = m.position;
    const speed = Math.max(0, m.forwardSpeed);
    if (!this.track(dt, m, mtb, LOST)) return null;

    const { half, end } = this.legs[this.legIndex()];
    const braking = (end.path.trail ? TRAIL_BRAKING : BRAKING) * grip;
    const lateral = (end.path.trail ? TRAIL_LATERAL : LATERAL) * grip;
    // Speed for the bends ahead, the crossing and the obstacle: v² <= v_there² + 2 b d
    let limit = end.path.trail ? TRAIL_MAX * grip : Infinity;
    const hold = (v: number, d: number): void => {
      limit = Math.min(limit, Math.sqrt(v * v + 2 * braking * Math.max(0, d)));
    };
    const i0 = this.indexAt(this.s);
    const stopFrom = 10 + (speed * speed) / (2 * braking);
    for (let i = Math.max(3, i0); i < this.xs.length - 3 && this.cum[i] - this.s < stopFrom; i++) {
      const bend = Math.abs(wrapAngle(this.heading(i, i + 3) - this.heading(i - 3, i)));
      const k = bend / Math.max(1, (this.cum[i + 3] - this.cum[i - 3]) / 2);
      if (k > 0.004) hold(Math.max(1.7, Math.sqrt(lateral / k)), this.cum[i] - this.s);
    }
    let gateAt = Infinity;
    for (const g of gates) {
      if (Math.hypot(g.x - x, g.z - z) < g.half + 1) continue; // on it already: clear it
      for (let i = i0; i < this.xs.length && this.cum[i] - this.s < stopFrom + 4; i++) {
        if (Math.hypot(g.x - this.xs[i], g.z - this.zs[i]) > g.half + 1) continue;
        gateAt = Math.min(gateAt, this.cum[i] - this.s);
        break;
      }
    }
    if (gateAt < Infinity) hold(0, gateAt - 1.5);
    // Nothing past a closed crossing is to be ridden round, its half barriers least of all
    const shut = gateAt < Infinity ? gates : [];
    const before = shut.length === 0 ? solids : solids.filter((b) =>
      !shut.some((g) => Math.hypot(g.x - (b.minX + b.maxX) / 2, g.z - (b.minZ + b.maxZ) / 2) < g.half + 5));
    const free = this.avoid(dt, x, m.position.y, z, speed, half, before, gateAt);
    if (free < Infinity) hold(0, free - 1.6);
    this.limit = limit;

    const [tx, tz] = this.at(this.s + Math.max(3.2, speed * 0.65), this.side);
    const err = wrapAngle(Math.atan2(-(tx - x), -(tz - z)) - m.heading);
    const holding = speed >= limit - 0.05 || limit < 0.4;
    return {
      // At walking pace steer by the bars. At speed a smaller maximum lean
      // needs more steering input to correct the same heading error.
      steer: clamp(err * (2.6 + 3.2 * clamp((speed - 3) / 5, 0, 1)), -1, 1),
      brake: limit < 0.4 ? 0.6 : speed > limit + 0.25 ? clamp((speed - limit) * 0.7, 0.05, 0.8) : 0,
      drive: !holding,
    };
  }

  /** Lateral offset that clears everything ahead; returns the free metres (Infinity: all clear). */
  private avoid(dt: number, x: number, y: number, z: number, speed: number, half: number, solids: readonly ColliderBox[], upTo: number): number {
    const look = Math.min(32, 7 + speed * 2.2, upTo);
    const reach = look + 6;
    const near = solids.filter((b) => b.maxX > x - reach && b.minX < x + reach && b.maxZ > z - reach && b.minZ < z + reach
      && !(x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ)); // put down inside something: ride out of it
    // Bridge rails live outside the box colliders. A line through a tight
    // junction can graze a rail end even when the centre of the road is clear.
    const rails = BRIDGE_BARRIERS.filter((b) => b.maxX > x - reach && b.minX < x + reach && b.maxZ > z - reach && b.minZ < z + reach);
    const clearAt = (side: number): number => {
      if (!near.length && !rails.length) return Infinity;
      for (let d = 0.8; d < look; d += 0.8) {
        // Ease from where the bike is to the offset asked for
        const f = Math.min(1, d / Math.max(3, speed));
        const [px, pz] = this.at(this.s + d, this.side + (side - this.side) * f);
        for (const b of rails) {
          const dx = b.bx - b.ax, dz = b.bz - b.az;
          const t = clamp(((px - b.ax) * dx + (pz - b.az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
          const gap = (px - b.ax - t * dx) ** 2 + (pz - b.az - t * dz) ** 2;
          if (gap < (CLEAR + b.halfThick) ** 2 && !isBelowBarrier(b, t, y)) return d;
        }
        for (const b of near) {
          const dx = px - clamp(px, b.minX, b.maxX);
          const dz = pz - clamp(pz, b.minZ, b.maxZ);
          if (dx * dx + dz * dz < CLEAR * CLEAR) return d;
        }
      }
      return Infinity;
    };
    // The middle first, then to the right (an oncoming car keeps to the left half), then left.
    // Held up for a while, the verge will do as well.
    const room = Math.max(0, half - 0.5) + (this.blockedFor > 4 ? 2.5 : 0);
    let target = 0;
    let free = clearAt(0);
    for (let o = 0.4; free < Infinity && o <= room + 0.01; o += 0.4) {
      for (const side of [o, -o]) {
        const d = clearAt(side);
        if (d > free) {
          free = d;
          target = side;
        }
        if (d === Infinity) break;
      }
    }
    this.blockedFor = free < Infinity && speed < 0.6 ? this.blockedFor + dt : free < Infinity ? this.blockedFor : 0;
    const step = dt * (0.6 + Math.min(1.4, speed * 0.25));
    this.side += clamp(target - this.side, -step, step);
    return free;
  }

  private takeUp(x: number, z: number, heading: number, mtb: boolean): boolean {
    const spot = findRideSpot(x, z, heading, mtb, RIDE_REACH);
    if (!spot) return false;
    this.reset();
    this.mtb = mtb;
    this.legs = [this.legOf(spot)];
    this.build();
    this.s = spot.s;
    this.project(x, z, 12, 12);
    return true;
  }

  private legOf(end: RideEnd): Leg {
    const pts = ridePoints(end);
    const { path } = end;
    const soft = end.forward ? path.link : 0;
    const n = pts.length;
    return {
      pts,
      end: { path, forward: end.forward },
      half: path.width / 2,
      fixed: path.trail && path.link < Infinity ? (i) => i > soft + 5 && i < n - 8 : () => false,
    };
  }

  /** Grows the route to AHEAD metres, drops what is behind, rebuilds the line if it changed. */
  private extend(): void {
    let changed = false;
    while (this.legs.length > 1 && this.cum[this.legAt[1]] < this.s - BEHIND) {
      this.s -= this.cum[this.legAt[1]];
      this.legs.shift();
      for (const d of this.decisions) d.leg--;
      this.decisions = this.decisions.filter((d) => d.leg > 0);
      this.build();
      changed = true;
    }
    let length = this.legs.reduce((sum, l) => sum + l.pts.length - 1, 0);
    while (length < this.s + AHEAD) {
      const last = this.legs[this.legs.length - 1];
      const exits = rideExits(last.end, this.mtb);
      if (exits.length === 0) this.turnRound(last);
      else {
        const chosen = this.defaultExit(exits, last.end.path.name);
        if (exits.length > 1) this.decisions.push({ exits, chosen, leg: this.legs.length });
        for (const end of exits[chosen].ends) this.legs.push(this.legOf(end));
      }
      length = this.legs.reduce((sum, l) => sum + l.pts.length - 1, 0);
      changed = true;
    }
    if (changed) this.relocate();
  }

  /** Dead end: a tight loop within the road, then back along it. */
  private turnRound(last: Leg): void {
    const back = this.legOf({ path: last.end.path, forward: !last.end.forward });
    const trim = Math.min(TURN_TRIM, Math.floor((last.pts.length - 1) / 2));
    if (trim < 1) {
      this.legs.push(back);
      return;
    }
    const [ex, ez] = last.pts[last.pts.length - 1];
    last.pts = last.pts.slice(0, -trim);
    back.pts = back.pts.slice(trim);
    const [sx, sz] = last.pts[last.pts.length - 1];
    const l = Math.hypot(ex - sx, ez - sz) || 1;
    const ux = (ex - sx) / l;
    const uz = (ez - sz) / l;
    // Out to the right, round to the left: right of (ux, uz) is (-uz, ux)
    const wide = clamp(last.half * 1.9, 2.5, 5);
    const loop: Pt[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const fwd = 3 * t * (1 - t) * (l + 0.5);
      const right = 3 * t * (1 - t) * (1 - 2 * t) * wide;
      loop.push([sx + ux * fwd - uz * right, sz + uz * fwd + ux * right]);
    }
    this.legs.push({ pts: loop, end: last.end, half: last.half, fixed: () => true }, back);
  }

  /** Straight on, or along the same street; on a timed run, the way its route goes. */
  private defaultExit(exits: RideExit[], name: string): number {
    const cost = (e: RideExit): number => {
      if (this.run) {
        const pts = ridePoints(e.ends[e.ends.length - 1]);
        const [px, pz] = pts[Math.min(pts.length - 1, 20)];
        this.run.project(px, pz, 0, Infinity, this.onRun);
        if (this.onRun.d < 6) return this.onRun.d - 100;
      }
      return Math.abs(e.angle) - (e.name === name ? 0.5 : 0);
    };
    let best = 0;
    for (let i = 1; i < exits.length; i++) if (cost(exits[i]) < cost(exits[best])) best = i;
    return best;
  }

  /** Rebuilds the line and finds the bike's place on it again (corners may have moved a little). */
  private relocate(): void {
    const [x, z] = this.last;
    this.build();
    this.project(x, z, 12, 12);
  }

  /** The legs as one line, its corners rounded by a running average. */
  private build(): void {
    const raw: Pt[] = [];
    const fixed: boolean[] = [];
    this.legAt = [];
    this.legs.forEach((leg, k) => {
      this.legAt.push(Math.max(0, raw.length - 1));
      leg.pts.forEach((p, i) => {
        if (k > 0 && i === 0) return; // shared with the leg before
        raw.push(p);
        fixed.push(leg.fixed(i));
      });
    });
    const n = raw.length;
    const window = new Array<number>(n);
    let run = 0;
    for (let i = 0; i < n; i++) window[i] = run = fixed[i] ? 0 : i === 0 ? 0 : Math.min(ROUND, run + 1);
    run = 0;
    for (let i = n - 1; i >= 0; i--) {
      run = fixed[i] || i === n - 1 ? 0 : Math.min(ROUND, run + 1);
      window[i] = Math.min(window[i], run);
    }
    this.xs = new Array<number>(n);
    this.zs = new Array<number>(n);
    this.cum = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const w = window[i];
      let x = 0;
      let z = 0;
      for (let j = i - w; j <= i + w; j++) {
        x += raw[j][0];
        z += raw[j][1];
      }
      this.xs[i] = x / (2 * w + 1);
      this.zs[i] = z / (2 * w + 1);
      this.cum[i] = i === 0 ? 0 : this.cum[i - 1] + Math.hypot(this.xs[i] - this.xs[i - 1], this.zs[i] - this.zs[i - 1]);
    }
  }

  /** Moves `s` to the point of the line nearest to (x, z) within `back` / `ahead` metres of it. */
  private project(x: number, z: number, back: number, ahead: number): void {
    this.last = [x, z];
    const from = this.s;
    let best = Infinity;
    for (let i = this.indexAt(from - back); i < this.xs.length - 1 && this.cum[i] < from + ahead; i++) {
      const dx = this.xs[i + 1] - this.xs[i];
      const dz = this.zs[i + 1] - this.zs[i];
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-9) continue;
      const t = clamp(((x - this.xs[i]) * dx + (z - this.zs[i]) * dz) / l2, 0, 1);
      const d = Math.hypot(this.xs[i] + dx * t - x, this.zs[i] + dz * t - z);
      if (d < best) {
        best = d;
        this.s = this.cum[i] + Math.sqrt(l2) * t;
      }
    }
    this.offLine = best;
  }

  private indexAt(s: number): number {
    let lo = 0;
    let hi = this.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cum[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private legIndex(): number {
    const i = this.indexAt(this.s);
    let k = 0;
    while (k < this.legAt.length - 1 && this.legAt[k + 1] <= i) k++;
    return k;
  }

  private heading(i: number, j: number): number {
    return Math.atan2(-(this.xs[j] - this.xs[i]), -(this.zs[j] - this.zs[i]));
  }

  /** The point at arc length s, `side` metres to the right of the line. */
  private at(s: number, side: number): Pt {
    const i = Math.min(this.indexAt(clamp(s, 0, this.cum[this.cum.length - 1])), this.xs.length - 2);
    const dx = this.xs[i + 1] - this.xs[i];
    const dz = this.zs[i + 1] - this.zs[i];
    const l = Math.hypot(dx, dz) || 1;
    const t = (s - this.cum[i]) / l;
    return [this.xs[i] + dx * t - (dz / l) * side, this.zs[i] + dz * t + (dx / l) * side];
  }
}
