/**
 * The Skyline on its tyres: two axles, each with its own load, slip angle and share of the grip
 * (no three.js, no world: `CarPhysics` says what the driver does and what is under the wheels).
 *
 *  - A tyre pulls sideways in proportion to its slip angle up to about 8°, then a little less: past
 *    that the front washes out or the tail comes round.
 *  - Braking and drive use up grip that cornering then does not have (friction circle).
 *  - Braking loads the front axle and unloads the rear, power the other way. Lifting off or
 *    braking in a bend therefore tightens the line, and power pushes the tail out.
 *  - Four-wheel drive sends more to the front as the rear lets go, so a slide can be held on the gas.
 *  - A locked rear axle (handbrake) only drags against the way it slides and steers nothing.
 *
 * How much of this is a real car and how much is help for the driver is `CarFeel`: it must go where
 * the keys point, also with the gas held.
 * Speeds and forces are per kilogram of car, sideways is positive to the LEFT, as steering is.
 */

/** Share of it left on grass, fields and trails. */
export const GRASS_GRIP = 0.58;

/** One way for the car to drive: the same tyres and masses, with more or less help for the driver. */
export interface CarFeel {
  name: string;
  /** Grip of the tyres on dry asphalt (m/s²): what they brake and pull away with. */
  grip: number;
  /**
   * Sideways the tyres hold this many times that. No road tyre does, but with keys and a chase
   * camera a car on true grip feels as if it only wants to go straight.
   */
  sideBite: number;
  /** How hard the car is helped to turn at the rate its bend needs (1/s): turn-in without the wait. */
  turnIn: number;
  /** ...and the most it asks for (rad/s): quicker than this throws the tail out in a tight street. */
  mostYaw: number;
  /** Share of the tyres' grip the engine leaves to the bend, so that gas does not push the car wide. */
  gasGivesWay: number;
  /** How far a slide on the gas is held for the driver, and how strongly stability control works (0..1). */
  driftHelp: number;
  stability: number;
  /** Turns of the wheel from straight to full, per second: standing, at 140 km/h, and letting go. */
  hands: readonly [number, number, number];
  /** Body roll per m/s² of cornering, against the arcade car's. */
  roll: number;
  /** How hard grass and soft ground hold the wheels, per m/s of speed. */
  softDrag: number;
}

/** What `?drive=1`, `2` and `3` in the address pick (`carFeelFromUrl()`). */
export const CAR_FEELS: readonly CarFeel[] = [
  { name: 'arcade', grip: 14.8, sideBite: 2.2, turnIn: 9, mostYaw: 2.4, gasGivesWay: 0.62, driftHelp: 1, stability: 1, hands: [9, 5, 11], roll: 1, softDrag: 0.2 },
  { name: 'between', grip: 13, sideBite: 1.6, turnIn: 7, mostYaw: 2.1, gasGivesWay: 0.75, driftHelp: 0.75, stability: 0.9, hands: [7.5, 4, 10], roll: 1.6, softDrag: 0.14 },
  { name: 'simulator', grip: 11.2, sideBite: 1.22, turnIn: 5, mostYaw: 1.8, gasGivesWay: 0.86, driftHelp: 0.55, stability: 0.7, hands: [7, 3.5, 9.5], roll: 2.4, softDrag: 0.07 },
];

export function carFeelFromUrl(search: string): CarFeel {
  return CAR_FEELS[Number(new URLSearchParams(search).get('drive')) - 1] ?? CAR_FEELS[0];
}

const WHEELBASE = 2.64;
/** Centre of gravity to the front and rear axle (55 % of the weight in front), and its height. */
const TO_FRONT = 1.19;
const TO_REAR = WHEELBASE - TO_FRONT;
const CG_HEIGHT = 0.46;
/** Yaw inertia per kilogram (m²). */
const YAW_INERTIA = 1.75;
const G = 9.81;
/** Slip angle of the most grip (rad), and the curve through it. */
const PEAK_SLIP = 0.14;
const SHAPE = 1.35;
const STIFF = Math.tan(Math.PI / (2 * SHAPE)) / PEAK_SLIP;
/** Front wheels hard over (rad). */
export const FULL_LOCK = 0.6;
/** ...and in a slide, where every degree of opposite lock counts (a drift car's rack). */
const SLIDE_LOCK = 0.85;
/** Grip of a locked, sliding tyre against a rolling one. */
const LOCKED = 0.8;
const STEP = 1 / 240;

const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));
const smooth = (x: number, a: number, b: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Share of an axle's grip it gives sideways at slip angle `a`. */
const bite = (a: number): number => Math.sin(SHAPE * Math.atan(STIFF * a));

export interface TyreInput {
  /** -1 (right) .. 1 (left), already wound on at the speed of a driver's hands. */
  steer: number;
  /** Pull of the engine at the wheels before the tyres have their say (m/s²). */
  drive: number;
  /** Accelerator 0..1 (spinning tyres go on sliding through a gear change). */
  throttle: number;
  /** Brake pedal 0..1. */
  brake: number;
  handbrake: boolean;
  /** Grip of the ground under the car (m/s²). */
  grip: number;
}

export class CarTyres {
  /** Speeds along and across the car (m/s), and how fast it turns (rad/s, + left). */
  forward = 0;
  side = 0;
  yaw = 0;
  /** What the front wheels point at (rad, + left). */
  steerAngle = 0;
  /** Sideways and lengthways acceleration (m/s²), eased as the load shifts on the springs. */
  sideAccel = 0;
  longAccel = 0;
  /** 0..1: how far the tyres are past easy rolling, for the squeal. 1 is a full slide or locked wheels. */
  scrub = 0;
  /** Slip angle of the rear tyres (rad, + when the tail hangs out to the left). */
  tail = 0;

  constructor(readonly feel: CarFeel = CAR_FEELS[0]) {}

  reset(): void {
    this.forward = this.side = this.yaw = this.steerAngle = this.sideAccel = this.longAccel = this.scrub = this.tail = 0;
  }

  /** Advances the car's speeds; returns how far it turned (rad, + left). */
  update(dt: number, input: TyreInput): number {
    const steps = Math.max(1, Math.ceil(dt / STEP - 1e-6));
    let turned = 0;
    for (let i = 0; i < steps; i++) turned += this.step(dt / steps, input);
    return turned;
  }

  private step(h: number, { steer, drive, throttle, brake, handbrake, grip }: TyreInput): number {
    const along = Math.abs(this.forward);
    const sideGrip = grip * this.feel.sideBite;
    const speed = Math.hypot(this.forward, this.side);
    /** How far the car travels off its nose, and the rear tyres off theirs (a tight turn is no slide). */
    const drift = speed > 2 ? Math.atan2(this.side, along) : 0;
    const tail = speed > 2 ? Math.atan2(this.side - TO_REAR * this.yaw, along) : 0;

    // ---- front wheels. The keys give full or nothing, so full means "as hard as the tyres will":
    // the angle the bend needs plus the slip of the most grip, not the steering stop. In a slide
    // the wheels follow the way the car is going (castor does this in a real one), so letting go
    // of the keys catches it and steering the other way catches it faster.
    const free = Math.min(FULL_LOCK, (WHEELBASE * sideGrip) / Math.max(1, speed * speed) + PEAK_SLIP * 1.08);
    const sliding = smooth(Math.abs(tail), 0.14, 0.35) * (this.forward > 0 ? 1 : 0) * smooth(speed, 4, 8);
    // ...and in a slide the keys only trim that: half a tyre's worth against it, all of it into it
    const most = free + ((this.side * steer < 0 ? 0.16 : 0.07) - free) * sliding;
    const lock = FULL_LOCK + (SLIDE_LOCK - FULL_LOCK) * sliding;
    const castor = Math.atan2(this.side + TO_FRONT * this.yaw, Math.max(2, along));
    const target = clamp(steer * most + (0.95 - 0.2 * Math.abs(steer)) * sliding * castor, -lock, lock);
    this.steerAngle += (target - this.steerAngle) * (1 - Math.exp(-h * 30));
    const cos = Math.cos(this.steerAngle), sin = Math.sin(this.steerAngle);

    const gas = this.forward > 0 ? throttle : 0;

    // ---- load on each axle
    const shift = (clamp(this.longAccel, -grip, grip) * CG_HEIGHT) / WHEELBASE;
    const front = grip * clamp(TO_REAR / WHEELBASE - shift / G, 0.15, 0.85);
    // The big wing presses the rear axle down: next to nothing in town, a third more at 200 km/h
    const rear = (grip - front) * (1 + 0.00012 * along * along);

    // ---- slip angles, in each wheel's own direction
    const fSide = this.side + TO_FRONT * this.yaw;
    const rSide = this.side - TO_REAR * this.yaw;
    const fRoll = Math.abs(this.forward * cos + fSide * sin);
    const fSlip = -Math.atan2(fSide * cos - this.forward * sin, Math.max(0.5, fRoll));
    const rSlip = -Math.atan2(rSide, Math.max(0.5, along));

    // ---- lengthways. ABS and the drive's own control stop short of using all the grip, further
    // short when the driver is steering; once the tail is out the rear may spin more
    const turning = Math.min(1, Math.abs(steer));
    const way = Math.sign(this.forward);
    const abs = 0.97 - 0.13 * turning;
    const loose = smooth(Math.abs(rSlip), 0.1, 0.35);
    const toFront = 0.36 + 0.14 * loose;
    // The front keeps nearly all of its grip for the bend: gas held through it must not push the car wide
    const spin = 0.97 - turning * this.feel.gasGivesWay * (0.53 - 0.35 * loose);
    const pull = 0.97 - turning * this.feel.gasGivesWay * (1 - 0.73 * loose);
    let fLong = clamp(drive * toFront, -front * pull, front * pull) - way * brake * front * abs;
    let rLong = clamp(drive * (1 - toFront), -rear * spin, rear * spin) - way * brake * rear * (abs - 0.5 * Math.max(turning, loose));
    fLong = clamp(fLong, -front * 0.97, front * 0.97);
    rLong = clamp(rLong, -rear * 0.97, rear * 0.97);

    // ---- sideways, with what is left
    const fForce = this.feel.sideBite * front * bite(fSlip) * Math.sqrt(1 - (fLong / front) ** 2);
    // (the rear a little more than the front: the tail comes out when asked, not by itself)
    let rForce = 1.14 * this.feel.sideBite * rear * bite(rSlip) * Math.sqrt(1 - (rLong / rear) ** 2);
    // Rear tyres spinning on the gas hold the road less still: this is what keeps a drift going
    rForce *= 1 - 0.38 * loose * gas;
    if (handbrake) {
      const slide = Math.max(0.5, Math.hypot(this.forward, rSide));
      rLong = (-rear * LOCKED * this.forward) / slide;
      rForce = (-rear * LOCKED * rSide) / slide;
    }

    const along2 = fLong * cos - fForce * sin + rLong;
    const across = fForce * cos + fLong * sin + rForce;
    // Stability control damps a tail that is on its way out: always at road speed, in town only when
    // the driver has let go of the wheel or steers against it. Not with the handbrake pulled
    const into = this.yaw * steer > 0 ? Math.abs(steer) : 0;
    const esp = handbrake ? 0 : this.feel.stability * smooth(Math.abs(rSlip), 0.12, 0.26) * (5 * smooth(speed, 15, 32) + 3 * (1 - into) * (1 - 0.85 * gas) + 7 * (1 - gas));
    // The handbrake swings the tail at a pace that can still be caught
    const swing = handbrake ? 5 * Math.sign(this.yaw) * Math.max(0, Math.abs(this.yaw) - 1.25) : 0;
    let spinUp = (TO_FRONT * (fForce * cos + fLong * sin) - TO_REAR * rForce) / YAW_INERTIA - esp * (this.yaw - across / Math.max(4, speed)) - swing;

    // Turn-in: the yaw the bend needs, asked for at once. Fades as the tail goes, where the slide has its own rules
    if (this.forward > 0 && !handbrake) {
      const bend = clamp((this.forward * Math.tan(FULL_LOCK)) / WHEELBASE, 0, Math.min(this.feel.mostYaw, (0.93 * sideGrip) / Math.max(1, speed)));
      spinUp += this.feel.turnIn * (1 - sliding) * smooth(speed, 2, 5) * (steer * bend - this.yaw);
    }

    // On the gas in a slide the keys pick its angle, and the car settles there as it does under a
    // driver feathering the throttle: into the bend up to 32°, let go and it straightens
    const hold = handbrake ? 0 : this.feel.driftHelp * sliding * gas;
    if (hold > 0) {
      const wanted = -Math.sign(this.side) * clamp(-0.56 * steer * Math.sign(this.side), 0, 0.56);
      const path = across / Math.max(4, speed);
      spinUp += hold * 6 * (path + 2.6 * (wanted + drift) - this.yaw);
    }

    const before = this.forward;
    this.forward += (along2 + this.side * this.yaw) * h;
    // Brakes and a dragging axle stop the car, they do not throw it back
    if (drive === 0 && before !== 0 && Math.sign(this.forward) !== Math.sign(before)) this.forward = 0;
    this.side += (across - before * this.yaw) * h;
    this.yaw += spinUp * h;

    // ---- walking pace, and backing up: the wheels simply roll where they point
    const rolls = 1 - smooth(speed, 2, 5) * (this.forward < -0.3 && Math.abs(drift) < 0.3 && !handbrake ? 0 : 1);
    if (rolls > 0) {
      const ease = rolls * (1 - Math.exp(-h * 14));
      const turn = clamp((this.forward * Math.tan(this.steerAngle)) / WHEELBASE, -sideGrip / Math.max(1, speed), sideGrip / Math.max(1, speed));
      this.yaw += (turn - this.yaw) * ease;
      this.side += (TO_REAR * turn - this.side) * ease;
    }

    this.tail = -rSlip * smooth(speed, 3, 6);
    const ease = 1 - Math.exp(-h * 9);
    this.longAccel += (along2 - this.longAccel) * ease;
    this.sideAccel += ((rolls > 0.99 ? this.forward * this.yaw : across) - this.sideAccel) * ease;
    const worst = Math.max(Math.abs(fSlip), Math.abs(rSlip)) * smooth(speed, 4, 9);
    const wanted = Math.max(smooth(worst, 0.11, 0.3), handbrake ? 0.6 * smooth(speed, 3, 9) : 0, 0.35 * brake * smooth(speed, 6, 14) * smooth(brake, 0.8, 1));
    this.scrub += (wanted - this.scrub) * ease;
    return this.yaw * h;
  }
}
