import { getWheelSurfaceY } from '../world/mapData';
import type { RideGuide } from './RideGuide';

/** What the profile shows of the road ridden and the road ahead, a point every STEP metres. */
export const PROFILE_BEHIND = 70;
export const PROFILE_AHEAD = 230;
export const PROFILE_STEP = 5;

/**
 * The road's profile round a bike: the heights it has ridden over, and those of the path the
 * guide expects it to take (the exit picked on the trainer, else straight on). Off every path only
 * what was ridden is known. Points sit on whole multiples of PROFILE_STEP of the distance ridden,
 * so the picture glides instead of flickering.
 */
export class RideProfile {
  /** [metres from the bike (ahead > 0), height], in order. */
  public points: Array<[number, number]> = [];
  public height = 0;
  /** Gradient under the bike (rise per metre ahead). */
  public slope = 0;

  private ridden = 0;
  private past: Array<[number, number]> = [];
  private x = NaN;
  private z = NaN;

  /** Every frame on the bike: cheap, so the stretch behind is there when the player looks. */
  public ride(x: number, y: number, z: number, forwardSpeed: number, slope: number, dt: number): void {
    // Put down somewhere else
    if (!(Math.hypot(x - this.x, z - this.z) < 3 + Math.abs(forwardSpeed) * dt * 3)) {
      this.past = [];
      this.points = [];
      this.slope = slope;
    }
    this.x = x;
    this.z = z;
    this.height = y;
    this.slope += (slope - this.slope) * Math.min(1, dt * 4);
    this.ridden += forwardSpeed * dt;
    while (this.past.length > 0 && this.past[this.past.length - 1][0] > this.ridden) this.past.pop(); // rolled back
    const last = this.past[this.past.length - 1];
    const mark = Math.floor(this.ridden / PROFILE_STEP) * PROFILE_STEP;
    if (!last || mark > last[0]) this.past.push([mark, y]);
    while (this.past.length > 0 && this.past[0][0] < this.ridden - PROFILE_BEHIND - PROFILE_STEP) this.past.shift();
  }

  /** The points as of now; `guide`: following the bike's path, or null off every path. */
  public sample(guide: RideGuide | null): void {
    const out: Array<[number, number]> = this.past.map(([d, y]) => [d - this.ridden, y]);
    if (!guide) out.push([0, this.height]);
    else {
      let level = this.height;
      const first = (Math.floor(this.ridden / PROFILE_STEP) + 1) * PROFILE_STEP - this.ridden;
      for (let d = first; d <= PROFILE_AHEAD + PROFILE_STEP; d += PROFILE_STEP) {
        const p = guide.ahead(d);
        if (!p) break;
        // On a bridge or under it: the level the road before it was on
        level = getWheelSurfaceY(p[0], p[1], true, level);
        out.push([d, level]);
      }
    }
    this.points = out;
  }

  /** Gradient of the stretch that ends at point `i`, over its neighbours too. */
  public slopeAt(i: number): number {
    const a = this.points[Math.max(0, i - 4)];
    const b = this.points[Math.min(this.points.length - 1, i + 3)];
    return b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0;
  }
}
