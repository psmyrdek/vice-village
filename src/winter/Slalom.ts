export type WinterSport = 'ski' | 'snowboard';
export type Phase = 'choose' | 'ready' | 'race' | 'finish';

export const GATE_HALF = 0.74;
export const PENALTY = 3;

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));

/** Arcade slalom. Progress follows the run's centreline. Edging moves the rider
 * between the two shoulders of the piste, releasing settles them back in the groove. */
export class Slalom {
  phase: Phase = 'choose';
  sport: WinterSport = 'ski';
  time = 0;
  countdown = 0;
  distance = 0;
  offset = 0;
  speed = 0;
  lean = 0;
  passed = 0;
  missed = 0;
  feedback = 0;
  hit = false;
  readonly gates: { distance: number; offset: number }[];
  get score() { return this.time + this.missed * PENALTY; }

  constructor(readonly length: number) {
    const count = Math.max(1, Math.floor(length / 32));
    const rhythm = [-1, 1, -1, 0, 1, -1, 1, 0];
    this.gates = Array.from({ length: count }, (_, i) => ({
      distance: (i + 1) * length / (count + 1),
      offset: rhythm[i % rhythm.length] * 1.05,
    }));
  }

  start(sport?: WinterSport): void {
    this.phase = sport ? 'ready' : 'choose';
    this.sport = sport ?? 'ski';
    this.countdown = sport ? 3 : 0;
    this.time = this.distance = this.offset = this.speed = this.lean = 0;
    this.passed = this.missed = this.feedback = 0;
    this.hit = false;
  }

  step(dt: number, steer: number, brake: boolean, grad: number): void {
    if (this.phase === 'ready') {
      this.countdown -= dt;
      if (this.countdown > 0) return;
      dt = -this.countdown;
      this.countdown = 0;
      this.phase = 'race';
      this.speed = 4;
    }
    if (this.phase !== 'race') return;
    // Small steps keep the gate crossing and finish time independent of render rate.
    while (dt > 0) {
      const t = Math.min(1 / 120, dt);
      dt -= t;
      const ski = this.sport === 'ski';
      this.lean += (steer - this.lean) * (1 - Math.exp(-(ski ? 12 : 8) * t));
      this.offset += (this.lean * 1.14 - this.offset) * (1 - Math.exp(-(ski ? 5 : 4) * t));
      const downhill = 9.81 * clamp(grad, -0.15, 0.6) / Math.hypot(1, grad);
      const drag = (ski ? 0.013 : 0.011) * this.speed ** 2 + Math.abs(this.lean) * 0.65;
      this.speed = clamp(this.speed + t * (downhill + 1.8 - drag - (brake ? 10 : 0)), 4, 22);
      const ds = this.speed * t / Math.hypot(1, grad);
      this.time += t * Math.min(1, (this.length - this.distance) / ds);
      this.distance = Math.min(this.length, this.distance + ds);
      this.feedback = Math.max(0, this.feedback - t);
      const gate = this.gates[this.passed];
      if (gate && this.distance >= gate.distance) {
        this.passed++;
        this.hit = Math.abs(this.offset - gate.offset) <= GATE_HALF;
        if (!this.hit) this.missed++;
        this.feedback = 0.85;
      }
      if (this.distance >= this.length) {
        this.phase = 'finish';
        this.speed = 0;
        return;
      }
    }
  }
}
