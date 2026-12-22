/**
 * The Skyline's RB26DETT as a running engine, one sample at a time (no Web Audio in here, so
 * node can render and measure it: `npm run test:engine`). Nothing is recorded: the sound is what
 * the parts below do to the pressure pulses of six cylinders.
 *
 *  - Firing order 1-5-3-6-2-4, a cylinder every 120° of crank. Consecutive cylinders sit on
 *    opposite manifolds (1-2-3 / 4-5-6), each with its own turbo, and the two downpipes differ in
 *    length. So the pulses do not line up again where they join: that leaves the half orders
 *    (1.5, 4.5, 7.5) under the smooth third order, which is the hollow RB growl.
 *  - Exhaust: blowdown pulse → manifold → turbine (smears the pulse, less so at full gas) →
 *    main pipe as a waveguide with an open end → silencer → tailpipe.
 *  - Engine bay: six throttle bodies breathing in, valve gear, twin turbo whistle, and the
 *    compressor flutter when the throttle shuts on boost.
 *  - Ignition: every firing differs a little (most at idle), closing the throttle cuts the fuel,
 *    the limiter cuts it in bursts, and unburnt fuel goes off in the hot pipe.
 */

export interface EngineInput {
  /** The car is occupied and out of the water. False fades out, then costs nothing. */
  on: boolean;
  rpm: number;
  /** Accelerator, 0..1. */
  throttle: number;
  /** Clutch in for a gear change: throttle shut, short dump valve sound. */
  shifting: boolean;
  /** Held against the rev limiter. */
  limiter: boolean;
}

const clamp = (n: number, min = 0, max = 1): number => Math.max(min, Math.min(max, n));

export const IDLE_RPM = 950;
/** Seconds from turning the key until the engine follows the car's own revs. */
const CRANK_TIME = 0.55;
const START_TIME = 1.7;
/** Extra pipe behind the front turbo, seconds of travel. */
const BANK_DELAY = 0.00045;

class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private z1 = 0; private z2 = 0;
  constructor(private readonly sr: number) {}

  set(type: 'lp' | 'hp' | 'bp', hz: number, q: number): this {
    const w = (2 * Math.PI * Math.min(hz, this.sr * 0.45)) / this.sr;
    const c = Math.cos(w), alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
    if (type === 'lp') { this.b1 = (1 - c) / a0; this.b0 = this.b2 = this.b1 / 2; }
    else if (type === 'hp') { this.b1 = -(1 + c) / a0; this.b0 = this.b2 = -this.b1 / 2; }
    else { this.b0 = alpha / a0; this.b1 = 0; this.b2 = -this.b0; }
    this.a1 = (-2 * c) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  run(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** Fractional delay line. */
class Delay {
  private readonly buf: Float32Array;
  private at = 0;
  constructor(size: number) { this.buf = new Float32Array(Math.ceil(size) + 4); }
  read(samples: number): number {
    const n = this.buf.length;
    let p = this.at - samples;
    if (p < 0) p += n;
    const i = Math.floor(p), f = p - i;
    return this.buf[i % n] * (1 - f) + this.buf[(i + 1) % n] * f;
  }
  write(x: number): void {
    this.buf[this.at] = x;
    if (++this.at === this.buf.length) this.at = 0;
  }
}

export class EngineSim {
  private input: EngineInput = { on: false, rpm: IDLE_RPM, throttle: 0, shifting: false, limiter: false };

  // Slow state, all smoothed so a 60 Hz caller never makes a step
  private level = 0;
  private rpm = IDLE_RPM;
  private load = 0;
  private wander = 0;
  private spool = 0;
  private heat = 0;
  /** Seconds since the key was turned; past START_TIME the engine just runs. */
  private startClock = START_TIME;
  private limiterClock = 0;
  private cut = false;
  private popQueue = 0;

  // Dump valve flutter
  private flutter = 0;
  private flutterFade = 0;
  private flutterHz = 0;
  private flutterPhase = 0;
  private throttleWas = 0;

  /** Position in the 720° cycle, 0..1. */
  private cycle = 0;
  private slot = 0;
  // One pulse per cylinder, indexed by its place in the firing order (even: rear manifold)
  private readonly age = new Float64Array(6).fill(1);
  private readonly power = new Float64Array(6);
  private readonly burst = new Float64Array(6);
  /** Build tolerance: no two cylinders are quite equal. */
  private readonly trim = [1, 0.93, 1.07, 0.9, 1.0, 0.98];
  private tick = 0;
  private tickSlot = 0;

  private readonly manifold: [Delay, Delay];
  private readonly manifoldLoss = [0, 0];
  private readonly turbine = [0, 0];
  private readonly downpipe: Delay;
  private readonly pipe: Delay;
  private pipeLoss = 0;
  private readonly dc: Biquad;
  private readonly boom: Biquad;
  private readonly growl: Biquad;
  private readonly howl: Biquad;
  private readonly rasp: Biquad;
  private readonly silencer: Biquad;
  private readonly gasNoise: Biquad;
  private readonly plenum: Biquad;
  private readonly trumpet: Biquad;
  private readonly suck: Biquad;
  private readonly valves: Biquad;
  private readonly rush: Biquad;
  private readonly dump: Biquad;
  private readonly whistle = [0, 0.37];
  private crank: Biquad;

  private seed: number;

  constructor(private readonly sr: number, seed = 0x2b26de77) {
    this.seed = seed | 0 || 1;
    this.manifold = [new Delay(sr * 0.004), new Delay(sr * 0.004)];
    this.downpipe = new Delay(sr * 0.004);
    this.pipe = new Delay(sr * 0.02);
    const f = (type: 'lp' | 'hp' | 'bp', hz: number, q: number): Biquad => new Biquad(sr).set(type, hz, q);
    this.dc = f('hp', 32, 0.7);
    this.boom = f('bp', 105, 1.1);
    this.growl = f('bp', 265, 1.3);
    this.howl = f('bp', 620, 1.5);
    this.rasp = f('bp', 1450, 1.2);
    this.silencer = f('lp', 1500, 0.6);
    this.gasNoise = f('bp', 1300, 0.5);
    this.plenum = f('bp', 210, 1.4);
    this.trumpet = f('bp', 520, 2.2);
    this.suck = f('bp', 900, 0.8);
    this.valves = f('bp', 3400, 1.6);
    this.rush = f('bp', 2400, 0.9);
    this.dump = f('bp', 1700, 1.5);
    this.crank = f('bp', 420, 2.5);
  }

  set(input: EngineInput): void { this.input = input; }

  /** Turn the key: the starter turns it over, it catches, flares and settles at idle. */
  start(): void {
    this.startClock = 0;
    this.spool = this.heat = this.load = 0;
    this.rpm = 220;
  }

  /** Unburnt fuel goes off in the exhaust at the next firing (a hard downshift). */
  pop(strength: number): void { this.popQueue = Math.max(this.popQueue, strength); }

  /** What the engine is doing, for tests and the debug API. */
  get state(): { rpm: number; load: number; spool: number; cut: boolean; level: number } {
    return { rpm: this.rpm, load: this.load, spool: this.spool, cut: this.cut, level: this.level };
  }

  private noise(): number {
    let s = this.seed;
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    this.seed = s;
    return s / 2147483648;
  }

  private chance(): number { return this.noise() * 0.5 + 0.5; }

  /** Everything that changes slowly: revs, load, boost, fuel cut. Runs every 32 samples. */
  private control(dt: number): void {
    const inp = this.input;
    const ease = (tau: number): number => 1 - Math.exp(-dt / tau);
    this.level += ((inp.on ? 1 : 0) - this.level) * ease(inp.on ? 0.03 : 0.05);

    const starting = this.startClock < START_TIME;
    let throttle = inp.shifting ? 0 : clamp(inp.throttle);
    let rpm = clamp(inp.rpm, 700, 8200);
    if (starting) {
      this.startClock += dt;
      const t = this.startClock;
      if (t < CRANK_TIME) { rpm = 230 + 40 * Math.sin(t * 38); throttle = 0; }
      else {
        const flare = 950 * Math.exp(-(((t - CRANK_TIME - 0.28) / 0.26) ** 2));
        rpm = Math.max(rpm, IDLE_RPM + flare);
        throttle = Math.max(throttle, (0.4 * flare) / 950);
      }
    }

    // Limiter: the ignition is cut in bursts, about ten a second, and the revs sag in each
    if (inp.limiter && throttle > 0.3) {
      this.limiterClock += dt;
      const beat = (this.limiterClock * 10.5) % 1;
      const cut = beat > 0.52;
      if (this.cut && !cut) this.popQueue = Math.max(this.popQueue, 0.35 + 0.4 * this.chance());
      this.cut = cut;
      if (cut) rpm -= 260;
    } else {
      this.limiterClock = 0;
      this.cut = false;
    }

    // Idle hunts slowly by a few rpm
    this.wander += (this.noise() * 90 - this.wander) * ease(0.35);
    const idle = clamp(1 - (rpm - 1000) / 900);
    this.rpm += (rpm + this.wander * idle - this.rpm) * ease(starting ? 0.05 : 0.022);
    this.load += (throttle - this.load) * ease(throttle > this.load ? 0.05 : 0.035);

    // Twin T28s: little below 2500 rpm, full from about 4500, and slow to run down
    const boost = this.load * clamp((this.rpm - 2300) / 2300) ** 1.3;
    if (this.throttleWas > 0.5 && throttle < 0.2 && this.spool > 0.3) {
      this.flutter = this.spool;
      this.flutterFade = inp.shifting ? 0.09 : 0.24;
      this.flutterHz = 30;
      this.flutterPhase = 0;
    }
    this.throttleWas = throttle;
    this.spool += (boost - this.spool) * ease(boost > this.spool ? 0.38 : 0.55);
    this.flutter *= Math.exp(-dt / Math.max(0.01, this.flutterFade));
    if (throttle > 0.4) this.flutter *= Math.exp(-dt / 0.03);
    this.flutterHz += (13 - this.flutterHz) * ease(0.22);
    this.heat += (this.load * clamp((this.rpm - 2500) / 3500) - this.heat) * ease(this.load > 0.5 ? 0.7 : 1.3);

    const rev = clamp((this.rpm - 900) / 7100);
    this.silencer.set('lp', 900 + rev * 1900 + this.load * 3000, 0.6);
    this.gasNoise.set('bp', 700 + rev * 1500, 0.5);
    this.suck.set('bp', 550 + rev * 900, 0.8);
    this.rush.set('bp', 1800 + this.spool * 2600, 0.9);
    this.dump.set('bp', 1050 + this.flutter * 1100, 1.5);
  }

  /** The next cylinder in the order fires. `late` is how long ago within this sample, seconds. */
  private fire(slot: number, late: number): void {
    const cranking = this.startClock < CRANK_TIME;
    const rough = 0.1 + 0.2 * clamp(1 - this.load * 2) * clamp(1 - (this.rpm - 900) / 1800);
    // Fuel is cut when coasting above ~1500 rpm: only the pumped air is left
    const coast = clamp((this.rpm - 1300) / 700) * clamp(1 - this.load * 8);
    let p = 0.55 + 0.45 * this.load ** 0.8;
    p *= 1 - 0.2 * coast;
    if (cranking) p = 0.1;
    if (this.cut) p = 0.09;
    p *= this.trim[slot] * (1 + this.noise() * rough);
    let burst = 0;
    if (this.popQueue > 0) {
      burst = this.popQueue;
      this.popQueue = 0;
    } else if (coast > 0.8 && this.rpm > 2900 && this.heat > 0.12 && this.chance() < this.heat * 0.085) {
      // Overrun crackle while the pipe is still hot
      burst = (0.18 + 0.5 * this.chance() ** 2) * clamp(this.heat * 1.6);
    }
    this.age[slot] = late;
    this.power[slot] = p;
    this.burst[slot] = burst;
  }

  /** Fill both buffers: what leaves the tailpipe, and what comes off the engine itself. */
  render(exhaust: Float32Array, bay: Float32Array): void {
    const { sr } = this;
    const n = exhaust.length;
    if (!this.input.on && this.level < 1e-4) {
      exhaust.fill(0);
      bay.fill(0);
      return;
    }
    const dt = 1 / sr;
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) this.control(Math.min(32, n - i) * dt);
      const { rpm, load, spool } = this;
      const rev = clamp((rpm - 900) / 7100);

      // ---- crank
      const step = (rpm / 120) * dt;
      this.cycle += step;
      const slot = Math.floor(this.cycle * 6);
      if (slot !== this.slot) {
        const late = (this.cycle * 6 - slot) / (step * 6) * dt;
        if (this.cycle >= 1) this.cycle -= 1;
        this.slot = slot % 6;
        this.fire(this.slot, late);
      }

      // ---- cylinders: a sharp blowdown when the valve cracks open, then the piston's push
      const degree = 1 / (rpm * 6);
      const tau = 0.00012 + (14 - 5 * load) * degree;
      const push = 190 * degree;
      let rear = 0, front = 0, gas = 0;
      const white = this.noise();
      for (let c = 0; c < 6; c++) {
        const t = this.age[c];
        this.age[c] = t + dt;
        let v = 0;
        const x = t / tau;
        if (x < 14) v = x * Math.exp(1 - x);
        if (t < push) v += 0.3 * Math.sin((Math.PI * t) / push) ** 2;
        v *= this.power[c];
        if (this.burst[c] > 0 && t < 0.05) {
          const b = t / 0.0011;
          v += this.burst[c] * (1.9 * b * Math.exp(1 - b) + white * 1.5 * Math.exp(-t / 0.009) * Math.min(1, b));
        }
        gas += v;
        if (c & 1) front += v; else rear += v;
      }

      // ---- manifolds and turbines
      const spin = 1 - Math.exp(-2 * Math.PI * (900 + 3600 * load + 900 * rev) * dt);
      for (let b = 0; b < 2; b++) {
        const back = this.manifold[b].read(sr * 0.0017);
        this.manifoldLoss[b] += (back - this.manifoldLoss[b]) * 0.42;
        const v = (b ? front : rear) - 0.34 * this.manifoldLoss[b];
        this.manifold[b].write(v);
        this.turbine[b] += (v - this.turbine[b]) * spin;
      }
      const longWay = this.downpipe.read(sr * BANK_DELAY);
      this.downpipe.write(this.turbine[1]);
      // Gas rushing past the pulses: noise that opens and shuts with them, not a steady hiss
      const hiss = this.gasNoise.run(white) * gas * (0.1 + 0.12 * load + 0.06 * rev);
      let y = this.turbine[0] + 0.9 * longWay + hiss;

      // ---- main pipe: the open end sends the pulse back inverted, minus its top end
      const echo = this.pipe.read(sr * 0.0118);
      this.pipeLoss += (echo - this.pipeLoss) * 0.2;
      y -= 0.24 * this.pipeLoss;
      this.pipe.write(y);

      // Loud pulses steepen on the way out, which is where the full-gas edge comes from
      y = this.dc.run(y);
      const drive = 0.4 + 0.45 * load;
      y = Math.tanh(y * drive + 0.16 * y * y * load) / (0.55 + 0.45 * drive);
      const body = 0.5 * y + (0.7 - 0.45 * rev) * this.boom.run(y) + (0.7 + 0.5 * load) * this.growl.run(y);
      const edge = (0.5 + 1.1 * load) * this.howl.run(y) + (0.3 + 1.5 * load * (0.3 + 0.7 * rev)) * this.rasp.run(y);
      const out = this.silencer.run(body + edge);

      // ---- intake: each cylinder draws half a turn after it fires
      const draw = Math.max(0, Math.sin(2 * Math.PI * (this.cycle * 6 + 0.35)));
      const odd = this.trim[(this.slot + 3) % 6];
      const pull = draw * draw * odd * (0.08 + load * (0.6 + 0.4 * rev));
      let b = 0.55 * this.plenum.run(pull) + (0.4 + 0.5 * rev) * this.trumpet.run(pull) + this.suck.run(this.noise()) * pull * 0.6;

      // ---- valve gear: 24 seats a cycle
      const seat = Math.floor(this.cycle * 24);
      if (seat !== this.tickSlot) {
        this.tickSlot = seat;
        this.tick = 0.6 + 0.4 * this.chance();
      }
      this.tick *= 1 - dt / 0.0007;
      b += this.valves.run(this.noise() * this.tick) * (0.12 + 0.1 * rev);

      // ---- turbos: two shafts that never spin quite alike, and the air they move
      if (spool > 0.01) {
        const hz = 1500 + 5200 * Math.sqrt(spool);
        this.whistle[0] = (this.whistle[0] + hz * (1 + 0.004 * this.wander / 90) * dt) % 1;
        this.whistle[1] = (this.whistle[1] + hz * 1.013 * dt) % 1;
        const tone = Math.sin(2 * Math.PI * this.whistle[0]) + 0.7 * Math.sin(2 * Math.PI * this.whistle[1]);
        b += spool * spool * (tone * 0.0045 + this.rush.run(this.noise()) * 0.075);
      }
      if (this.flutter > 0.004) {
        this.flutterPhase += this.flutterHz * dt;
        const chop = 0.5 + 0.5 * Math.cos(2 * Math.PI * this.flutterPhase);
        b += this.dump.run(this.noise()) * this.flutter * (0.12 + 0.88 * chop * chop) * 1.3;
      }
      if (this.startClock < CRANK_TIME + 0.05) {
        // Starter motor: gear whine that labours over each compression
        const labour = 0.6 + 0.4 * Math.sin(2 * Math.PI * this.cycle * 6);
        b += this.crank.run(Math.sin(2 * Math.PI * this.cycle * 132) * 0.5 + this.noise() * 0.5) * labour * 0.35;
      }

      // Idle and overrun lifted, or a phone speaker would lose them next to full gas
      exhaust[i] = out * (1.45 - 0.55 * load) * this.level;
      bay[i] = b * this.level;
    }
  }
}
