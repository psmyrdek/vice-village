import * as THREE from 'three';
import {
  BRIDGE_BARRIERS,
  isBelowBarrier,
  ColliderBox,
  HALNY_PIER,
  ROADS,
  ROAD_SURFACE_LIFT,
  clampToPlayableArea,
  getBridgeDeckHeight,
  moverResetLevel,
  getBridgeDeckNormal,
  getPierDeckHeight,
  getRaisedSurfaceLift,
  getStreamedRoadSegments,
  getTrailSurface,
  isOnPavement,
  isOnJunctionArea,
  getStreamedRoadsRevision,
  getTerrainHeight,
  getTerrainNormal,
  getTrailNormal,
  getWaterFloorY,
  isPointInLake,
  isPointInPlaza,
  pointToSegmentDistance,
} from '../world/mapData';
import { AsphaltProbe, holdAboveGround, type Contact } from './groundHold';
import { CarInput, CarState, SpeedBump } from './CarPhysics';

export type BikeType = 'road' | 'mtb';

export interface BikeInput extends CarInput {
  sprint?: boolean;
  /** Rider weight shift: +1 leans back (wheelie), -1 leans over the bars (stoppie). */
  pitch?: number;
  /** Turbo trainer: what the rider really puts out (W per kg of rider and bike), in place of the game's own power. */
  power?: number;
  /** Debug rides only: a speed (m/s) held whatever the slope, drag and surface do (DebugApi.autopilot `cruise`). */
  cruise?: number;
}

/** Half the distance between the wheels' contacts (m). */
const HALF_WHEELBASE = 0.5;
/** The two tyres' contacts (groundHold.ts). */
export const BIKE_CONTACTS: Record<BikeType, readonly Contact[]> = {
  road: [[0.52, 0], [-0.5, 0]],
  mtb: [[0.64, 0], [-0.59, 0]],
};

interface BikeTuning {
  /** Sustained cruise power-to-mass ratio (W/kg = m²/s³). */
  cruisePower: number;
  /** Out-of-the-saddle sprint power-to-mass ratio (W/kg = m²/s³). */
  sprintPower: number;
  /** Max launch acceleration from a standstill (m/s²). */
  maxLaunchAccel: number;
  /** Top speed where the rider spins out their highest gear (m/s); above this only gravity accelerates. */
  spinOutSpeed: number;
  /** Maximum physical terminal speed safety cap (m/s). */
  terminalMaxSpeed: number;
  maxReverseSpeed: number;
  /** Hardest braking on dry asphalt before the rear wheel lifts (m/s²). */
  brakeDecel: number;
  /** Rolling deceleration on hard surfaces (m/s²). */
  rollingDecel: number;
  /** Aerodynamic drag coefficient (1/m): a_aero = aeroDrag * v². */
  aeroDrag: number;
  /** Extra linear rolling drag off-road on grass/fields (1/s). */
  offRoadDrag: number;
  offRoadGrip: number;
  /** On the MTB trails' dirt (mtbTrails.ts): rolling drag (1/s), lateral grip factor, top speed (m/s). */
  trailDrag: number;
  trailGrip: number;
  trailMaxSpeed: number;
  maxSteerAngle: number;
  /** Distance between the wheels (m). */
  wheelbase: number;
  /** Rider’s full-lock lean on dry asphalt (radians), before surface and brake corrections. */
  maxLean: number;
  springK: number;
  damping: number;
  bounceMin: number;
  bounceMax: number;
  rumbleAmpScale: number;
  rumbleMax: number;
  bumpHopScale: number;
  gears: number;
}

/** Steeper than this, brakes held at a standstill keep a bike where it is (see update). */
const BRAKE_HOLD_GRADE = 0.03;

const BIKE_TUNING: Record<BikeType, BikeTuning> = {
  // Aero road bike: ~33 km/h flat cruise, ~42 km/h sprint, slows naturally on climbs, flies downhill
  road: {
    cruisePower: 2.6,
    sprintPower: 5.0,
    maxLaunchAccel: 4.4,
    spinOutSpeed: 16.8, // ~60 km/h top-gear spin-out
    terminalMaxSpeed: 24.0, // ~86 km/h steep descent safety cap
    maxReverseSpeed: 2.4,
    brakeDecel: 8.2,
    rollingDecel: 0.08,
    aeroDrag: 0.0024,
    offRoadDrag: 0.35,
    offRoadGrip: 0.66,
    // 25 mm slicks and no suspension on a dug singletrack: slow, skittish, rattled
    trailDrag: 0.55,
    trailGrip: 0.55,
    trailMaxSpeed: 5.5,
    maxSteerAngle: 0.76,
    wheelbase: 1.02,
    maxLean: 0.38,
    springK: 185,
    damping: 17,
    bounceMin: -0.04,
    bounceMax: 0.22,
    rumbleAmpScale: 0.0042,
    rumbleMax: 0.04,
    bumpHopScale: 0.75,
    gears: 11,
  },
  // Full-suspension enduro MTB: ~24 km/h flat cruise, ~31 km/h sprint, grinds climbs, rips descents
  mtb: {
    cruisePower: 2.1,
    sprintPower: 3.9,
    maxLaunchAccel: 4.2,
    spinOutSpeed: 13.0, // ~47 km/h top-gear spin-out
    terminalMaxSpeed: 19.5, // ~70 km/h steep descent safety cap
    maxReverseSpeed: 2.8,
    brakeDecel: 8.8,
    rollingDecel: 0.15,
    aeroDrag: 0.0042,
    offRoadDrag: 0.12,
    offRoadGrip: 0.82,
    // What it is built for: knobbly tyres bite in the packed dirt, and the bends are
    // banked, which holds a bike past what the dirt alone would
    trailDrag: 0.04,
    trailGrip: 1.45,
    trailMaxSpeed: Infinity,
    maxSteerAngle: 0.8,
    wheelbase: 1.23,
    maxLean: 0.40,
    springK: 52,
    damping: 9.5,
    bounceMin: -0.22,
    bounceMax: 0.44,
    rumbleAmpScale: 0.0011,
    rumbleMax: 0.012,
    bumpHopScale: 1.15,
    gears: 12,
  },
};

/**
 * Dual-profile Bicycle physics (Road Bike & Full-Suspension MTB) producing the same
 * `CarState` interface as `CarPhysics` so HUD, radar, and chase camera work seamlessly.
 */
export class BikePhysics {
  public readonly state: CarState = {
    position: new THREE.Vector3(-15, 0, -10),
    heading: 0,
    vx: 0,
    vz: 0,
    forwardSpeed: 0,
    lateralSpeed: 0,
    speedKmh: 0,
    steerAngle: 0,
    isDrifting: false,
    isBraking: false,
    isReversing: false,
    gear: 'N',
    lateralG: 0,
    accelG: 0,
    inWater: false,
    isOnRoad: true,
    suspensionBounce: 0,
    bodySag: 0,
    groundNormal: new THREE.Vector3(0, 1, 0),
  };

  public bikeType: BikeType = 'road';

  /** Target bicycle lean angle in radians (positive = leaning left into a left turn). */
  public leanAngle = 0;

  /** Front fork suspension compression (0 = extended, 1 = bottomed out). */
  public frontCompression = 0;

  /** Rear shock suspension compression (0 = extended, 1 = bottomed out). */
  public rearCompression = 0;

  /** True when rider is actively sprinting (Shift + throttle). */
  public isSprinting = false;

  /** Bike pitch in radians: positive = front wheel in the air (wheelie), negative = rear wheel up (stoppie). */
  public pitchAngle = 0;
  private pitchVel = 0;

  /** Weather grip multiplier (1 dry, ~0.75 wet). */
  public surfaceGrip = 1;

  /** Smoothed gradient along the direction of travel (+ uphill), for the climb and roll-out. */
  public grade = 0;

  /** The MTB trail surface under the bike ('dirt', 'wood' on a trail bridge), null elsewhere. */
  public trailSurface: 'dirt' | 'wood' | null = null;

  /** True while the MTB is airborne (bunny hop or ramp/tabletop launch). */
  public airborne = false;

  private prevForwardSpeed = 0;
  private steerInput = 0;
  private collisionCooldown = 0;
  private surfaceOffset = 0;
  private readonly asphalt = new AsphaltProbe();
  /** The bike's own height, so a deck counts only for a bike on it, not under it (getBridgeDeckHeight). */
  private level = 0;
  private readonly targetNormal = new THREE.Vector3(0, 1, 0);
  private bounceOffset = 0;
  private bounceVelocity = 0;
  private airHeight = 0;
  private airVel = 0;
  private airWorldY = 0;
  private jumpCooldown = 0;
  private jumpWasHeld = false;
  private prevGroundY = 0;
  private prevGroundRise = 0;
  private prevGroundValid = false;
  private bumpCooldown = 0;
  private rumblePhase = 0;

  /** Half the width of the handlebars and a hand: how near a wall, a tree or a railing it can pass. */
  private readonly bikeRadius = 0.48;

  public setBikeType(type: BikeType): void {
    this.bikeType = type;
  }

  private isOnPier(x: number, z: number): boolean {
    return (
      x >= HALNY_PIER.xStart &&
      x <= HALNY_PIER.xEnd &&
      Math.abs(z - HALNY_PIER.z) < HALNY_PIER.halfWidth
    );
  }

  private roadMemoX = NaN;
  private roadMemoZ = NaN;
  private roadMemoVal = false;
  private roadMemoRev = -1;

  private checkOnRoad(x: number, z: number): boolean {
    // Same spot queried repeatedly per frame (surface probe, status checks): memoize by
    // position — the answer only depends on the (static) road layout around it.
    // ...and on which streamed roads are loaded: a chunk arriving under a standing vehicle counts
    const rev = getStreamedRoadsRevision();
    if (x === this.roadMemoX && z === this.roadMemoZ && rev === this.roadMemoRev) return this.roadMemoVal;
    const res = this.computeOnRoad(x, z);
    this.roadMemoX = x;
    this.roadMemoZ = z;
    this.roadMemoVal = res;
    this.roadMemoRev = rev;
    return res;
  }

  private computeOnRoad(x: number, z: number): boolean {
    // Kostka pavements are a hard paved surface too (rolling drag, grip)
    if (this.isOnPier(x, z) || isPointInPlaza(x, z) || isOnPavement(x, z) || isOnJunctionArea(x, z, 0.65)) {
      return true;
    }
    for (const r of ROADS) {
      const dist = pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2);
      if (dist <= r.width * 0.5 + 0.65) {
        return true;
      }
    }
    for (const segs of getStreamedRoadSegments()) {
      for (const r of segs) {
        if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) <= r.width * 0.5 + 0.65) {
          return true;
        }
      }
    }
    return false;
  }

  private surfaceTargetY(x: number, z: number, onPier: boolean): number {
    if (onPier || this.isOnPier(x, z)) return getPierDeckHeight(x);
    const bridgeY = getBridgeDeckHeight(x, z, this.level);
    if (bridgeY !== null) return bridgeY;
    const lift = Math.max(getRaisedSurfaceLift(x, z), this.asphalt.lift(x, z));
    return Math.max(getWaterFloorY(x, z, 0.45), getTerrainHeight(x, z) + lift);
  }

  private computeSurfaceNormal(
    x: number,
    z: number,
    onPier: boolean,
    floating: boolean,
    out: THREE.Vector3
  ): void {
    if (floating) {
      out.set(0, 1, 0);
    } else if (onPier) {
      const slopeX = (getPierDeckHeight(x + 1) - getPierDeckHeight(x - 1)) / 2;
      out.set(-slopeX, 1, 0).normalize();
    } else {
      const bn = getBridgeDeckNormal(x, z, this.level);
      if (bn !== null) {
        out.set(bn.nx, bn.ny, bn.nz);
      } else {
        // On an MTB trail: the bench's own surface, not the hillside under it
        const n = getTrailNormal(x, z) ?? getTerrainNormal(x, z);
        out.set(n.nx, n.ny, n.nz);
      }
    }
  }

  public reset(x = -15, z = -10, heading = 0, levelY?: number): void {
    this.level = moverResetLevel(this.state.position, x, z, heading, levelY);
    const onPier = this.isOnPier(x, z);
    const onRoad = this.checkOnRoad(x, z);
    this.surfaceOffset = this.surfaceTargetY(x, z, onPier) - getTerrainHeight(x, z);
    const groundY = getTerrainHeight(x, z) + this.surfaceOffset;
    this.computeSurfaceNormal(x, z, onPier, false, this.state.groundNormal);
    this.grade = 0;
    this.trailSurface = getTrailSurface(x, z);

    this.bounceOffset = 0;
    this.bounceVelocity = 0;
    this.airborne = false;
    this.airHeight = 0;
    this.airVel = 0;
    this.jumpCooldown = 0;
    this.jumpWasHeld = false;
    this.prevGroundY = groundY;
    this.prevGroundRise = 0;
    this.prevGroundValid = false;
    this.bumpCooldown = 0;
    this.rumblePhase = 0;
    this.leanAngle = 0;
    this.pitchAngle = 0;
    this.pitchVel = 0;
    this.frontCompression = 0;
    this.rearCompression = 0;
    this.isSprinting = false;
    this.prevForwardSpeed = 0;
    this.steerInput = 0;

    this.state.position.set(x, groundY, z);
    this.state.heading = heading;
    if (getTerrainHeight(x, z) >= getWaterFloorY(x, z, 0.55)) holdAboveGround(BIKE_CONTACTS[this.bikeType], this.state.position, this.state.groundNormal, heading, (px, pz) => this.surfaceTargetY(px, pz, onPier));
    this.state.vx = 0;
    this.state.vz = 0;
    this.state.forwardSpeed = 0;
    this.state.lateralSpeed = 0;
    this.state.speedKmh = 0;
    this.state.steerAngle = 0;
    this.state.isDrifting = false;
    this.state.isBraking = false;
    this.state.isReversing = false;
    this.state.inWater = false;
    this.state.isOnRoad = onRoad;
    this.state.suspensionBounce = 0;
    this.state.bodySag = 0;
    this.state.gear = 'N';
  }

  /**
   * Advances bicycle physics by `dt` seconds.
   * Returns collision impact intensity (0..1) if a hit occurred.
   */
  public update(
    dt: number,
    input: BikeInput,
    colliders: ColliderBox[],
    speedBumps?: SpeedBump[]
  ): number {
    const s = this.state;
    const t = BIKE_TUNING[this.bikeType];
    this.collisionCooldown = Math.max(0, this.collisionCooldown - dt);
    this.bumpCooldown = Math.max(0, this.bumpCooldown - dt);
    this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);

    const onRoadNow = this.checkOnRoad(s.position.x, s.position.z);
    s.isOnRoad = onRoadNow;
    // Trail dirt: its own drag and grip, and in the rain it turns to mud (slower, slippier); a
    // timber bridge rolls like a hard surface
    const trail = onRoadNow ? null : getTrailSurface(s.position.x, s.position.z);
    const wet = THREE.MathUtils.clamp((1 - this.surfaceGrip) * 4, 0, 1);

    // Share of dry asphalt's grip the tyres have here, for cornering and braking alike
    const surfaceGripFactor = onRoadNow ? 1.0 : trail === 'wood' ? 0.95 : trail === 'dirt' ? t.trailGrip * (1 - 0.3 * wet) : t.offRoadGrip;
    const tyreGrip = surfaceGripFactor * this.surfaceGrip;
    // Banking helps a bike round a bend, not to stop
    const brakeGrip = Math.min(1, surfaceGripFactor) * this.surfaceGrip;

    // Local forward (-Z when heading=0) and right (+X when heading=0)
    const fwdX = -Math.sin(s.heading);
    const fwdZ = -Math.cos(s.heading);
    const rightX = Math.cos(s.heading);
    const rightZ = -Math.sin(s.heading);

    let vFwd = s.vx * fwdX + s.vz * fwdZ;
    let vLat = s.vx * rightX + s.vz * rightZ;

    const isSprinting = Boolean(input.sprint) && input.throttle > 0;
    this.isSprinting = isSprinting;
    // Gradient along the direction of travel (rise over run, + uphill), from the smoothed ground
    // normal: a climb lowers the speed the rider can hold, a descent rolls the bike faster
    const n = s.groundNormal;
    const rawGrade = s.inWater || n.y < 0.3 ? 0 : -(n.x * fwdX + n.z * fwdZ) / n.y;
    this.grade += (THREE.MathUtils.clamp(rawGrade, -0.35, 0.35) - this.grade) * Math.min(1, dt * 4);
    const grade = this.grade;
    // Constant-power cycling physics: a = P / (m * v).
    // Naturally balances against rolling resistance + aero v² drag + slope gravity (9.81 * grade):
    // climbs organically slow the bike down, flats hold cruise/sprint pace, descents accelerate
    // smoothly up to top-gear spin-out (and faster under gravity alone).
    const power = input.power ?? (isSprinting ? t.sprintPower : t.cruisePower);

    let braking = false;
    let brakeHeld = false;
    if (!this.airborne) {
      if (input.throttle > 0) {
        if (vFwd < -0.3) {
          vFwd += t.brakeDecel * brakeGrip * dt;
          braking = true;
        } else if (vFwd < t.spinOutSpeed) {
          const cadenceFade = 1 - THREE.MathUtils.smoothstep(vFwd, t.spinOutSpeed * 0.85, t.spinOutSpeed);
          // A real rider grinds up a steep ramp slower than the game's own ever does
          const slowest = input.power === undefined ? 0.75 : 0.25;
          const pedalAccel = Math.min(t.maxLaunchAccel, power / Math.max(vFwd, slowest)) * cadenceFade;
          vFwd += input.throttle * pedalAccel * dt;
        }
      }

      if (input.brake > 0) {
        if (vFwd > 0.45) {
          vFwd -= t.brakeDecel * brakeGrip * input.brake * dt;
          braking = true;
        } else if (Math.abs(grade) > BRAKE_HOLD_GRADE && input.throttle === 0) {
          // On a slope the brakes stop a bike rolling back and then hold it (a rider waiting at a
          // junction or in a start gate on a climb); walking it backwards is for level ground
          if (vFwd < -0.45) {
            vFwd = Math.min(0, vFwd + t.brakeDecel * brakeGrip * input.brake * dt);
            braking = true;
          } else {
            vFwd = 0;
            brakeHeld = true;
          }
        } else {
          vFwd -= input.brake * 5.2 * dt;
        }
      }
    }

    // Space: bunny-hop jump on MTB (when grounded & not in water); rear-wheel skid brake on road bike
    const isMtb = this.bikeType === 'mtb';
    if (isMtb) {
      const jumpPressed = input.handbrake && !this.jumpWasHeld;
      this.jumpWasHeld = input.handbrake;
      if (jumpPressed && !this.airborne && !s.inWater && this.jumpCooldown <= 0) {
        // Crisp, punchy bunny-hop (~0.45-0.55 m on flat, plus any ramp momentum if timed on a lip)
        const hopSpeed = 3.8 + Math.min(1.0, Math.max(0, vFwd) * 0.06) + Math.max(0, this.prevGroundRise * 0.65);
        this.airborne = true;
        this.airVel = Math.min(7.5, hopSpeed);
        this.airHeight = 0.02;
        this.airWorldY = this.prevGroundY + 0.02;
        this.jumpCooldown = 0.32;
        this.pitchVel += 2.6;
      }
    } else if (input.handbrake) {
      braking = true;
      vFwd *= Math.max(0, 1 - 2.4 * dt);
    }

    // Wheelie / stoppie (rider weight shift). Leaning back with some speed lifts the front
    // wheel, and pedalling holds it up; leaning forward brakes hard on the front wheel and
    // lifts the rear. Either wheel drops back under gravity once the rider lets go or the
    // bike runs out of speed.
    const pitchIn = s.inWater ? 0 : (input.pitch ?? 0);
    let pitchTarget = 0;
    if (pitchIn > 0 && vFwd > 1.2) {
      pitchTarget = (this.bikeType === 'mtb' ? 0.98 : 0.86) * Math.min(1, 0.55 + vFwd / 9);
    } else if (pitchIn < 0 && vFwd > 2.2) {
      pitchTarget = -0.5 * Math.min(1, vFwd / 6);
      // Most of what a front brake has; a rider already braking gains little by it
      vFwd -= t.brakeDecel * brakeGrip * (input.brake > 0 ? 0.15 : 0.9) * dt;
      braking = true;
    }
    const lifting = Math.abs(pitchTarget) > Math.abs(this.pitchAngle);
    const pitchK = lifting ? (input.throttle > 0 || pitchTarget < 0 ? 46 : 30) : 26;
    const pitchC = lifting ? 10 : 5.5;
    this.pitchVel += ((pitchTarget - this.pitchAngle) * pitchK - this.pitchVel * pitchC) * dt;
    const prevPitch = this.pitchAngle;
    this.pitchAngle += this.pitchVel * dt;
    if (pitchTarget === 0 && prevPitch !== 0 && Math.sign(this.pitchAngle) !== Math.sign(prevPitch)) {
      // The lifted wheel slaps back down: stop the rotation and let the suspension take the hit
      this.bounceVelocity -= Math.min(1.6, Math.abs(this.pitchVel) * 0.5);
      this.pitchAngle = 0;
      this.pitchVel = 0;
    }
    const frontAir = THREE.MathUtils.clamp(this.pitchAngle / 0.25, 0, 1);

    // Rolling resistance + aerodynamic v² drag (real momentum: glides when coasting,
    // accelerates naturally downhill, and slows smoothly on climbs or off-road surfaces)
    const offRoadDrag = onRoadNow || trail === 'wood' ? 0 : trail === 'dirt' ? t.trailDrag + 0.08 * wet : t.offRoadDrag;
    const dir = Math.sign(vFwd);
    const speedAbs = Math.abs(vFwd);
    // Aerodynamic drag scales with v²; rolling resistance opposes motion smoothly
    const aeroDecel = t.aeroDrag * speedAbs * speedAbs;
    const rollDecel = speedAbs > 0.05 && !this.airborne ? t.rollingDecel : 0;
    vFwd -= dir * (rollDecel + aeroDecel) * dt;
    if (offRoadDrag > 0 && !this.airborne) {
      vFwd *= Math.max(0, 1 - offRoadDrag * dt);
    }

    // Real gravity along the slope: fights climbs and accelerates descents naturally (in the air it
    // only pulls down, see the flight below)
    if (!brakeHeld && !this.airborne) vFwd -= 9.81 * grade * dt;
    // On a trainer nobody has a foot down or a hand on the brake: out of power on a climb the bike stands
    if (input.power !== undefined && vFwd < 0) vFwd = 0;

    // Road bike on dug dirt singletrack still gets slowed by rough ground
    if (trail === 'dirt' && Number.isFinite(t.trailMaxSpeed)) {
      const cap = t.trailMaxSpeed * (1 - 0.18 * wet);
      if (vFwd > cap) vFwd = THREE.MathUtils.lerp(vFwd, cap, Math.min(1, dt * 2.0));
    }

    if (input.cruise !== undefined) {
      const before = s.forwardSpeed;
      vFwd = before + THREE.MathUtils.clamp(input.cruise - before, -8 * dt, 6 * dt);
    }

    if (Math.abs(vFwd) < 0.06 && input.throttle === 0 && input.brake === 0 && Math.abs(grade) < 0.015) {
      vFwd = 0;
    }

    vFwd = THREE.MathUtils.clamp(vFwd, -t.maxReverseSpeed, t.terminalMaxSpeed);

    // A bike turns by leaning. The rider asks for a bend, the bike has to fall into the lean that
    // balances it (tan(lean) = v² / (r g)), and only that lean turns it: so it tips in first and
    // comes round after, wide at speed and tight when slow. What the tyres can hold is the limit:
    // less in the wet, on grass, and with the brakes on.
    const absSpeed = Math.abs(vFwd);
    const highSpeedBlend = THREE.MathUtils.smoothstep(absSpeed, 2.2, 5);
    const steerRise = THREE.MathUtils.lerp(6.5, 4.5, THREE.MathUtils.clamp((absSpeed - 3) / 14, 0, 1));
    const steerRate = Math.abs(input.steer) > Math.abs(this.steerInput) ? steerRise : 8.5;
    this.steerInput += (input.steer - this.steerInput) * Math.min(1, dt * steerRate);
    if (Math.abs(input.steer) < 0.01 && Math.abs(this.steerInput) < 0.005) this.steerInput = 0;

    const tightest = Math.tan(t.maxSteerAngle) / t.wheelbase; // 1/m, the bars hard over
    const brakeShare = 0.75 * (braking ? Math.max(input.brake, 0.4) : 0);
    // Bound the request before blending handlebar and lean steering. Clipping only
    // the rendered angle would leave the bike turning tighter than it can balance.
    const cornering = 9.81 * Math.tan(t.maxLean) * tyreGrip * Math.sqrt(1 - brakeShare * brakeShare);
    const wantedAccel = this.steerInput * Math.min(absSpeed * absSpeed * tightest, cornering);
    const leanTarget = Math.atan(wantedAccel / 9.81);
    this.leanAngle += (leanTarget - this.leanAngle) * (1 - Math.exp(-dt * (this.airborne ? 3.5 : 9.5)));

    const barCurve = this.steerInput * Math.min(tightest, cornering / Math.max(0.5, absSpeed * absSpeed));
    const leanCurve = (9.81 * Math.tan(this.leanAngle)) / Math.max(4, absSpeed * absSpeed);
    const curve = THREE.MathUtils.lerp(barCurve, leanCurve, highSpeedBlend);
    // The bars: turned as far as the bend needs, with the short push the other way that tips a bike in
    const counter = this.airborne ? 0 : (leanTarget - this.leanAngle) * 0.12 * highSpeedBlend;
    const targetSteerAngle = THREE.MathUtils.clamp(Math.atan(curve * t.wheelbase) - counter, -t.maxSteerAngle, t.maxSteerAngle);
    s.steerAngle = THREE.MathUtils.lerp(s.steerAngle, targetSteerAngle, Math.min(1, dt * 12));

    const skidTurnBoost = !isMtb && input.handbrake ? 1.35 : 1.0;
    // In the air the rider only twists the bike a little under them
    const yawRate = this.airborne
      ? this.steerInput * 0.75
      : curve * vFwd * skidTurnBoost * (1 - 0.65 * frontAir);
    s.heading += yawRate * dt;

    // Recompute basis after yaw
    const nFwdX = -Math.sin(s.heading);
    const nFwdZ = -Math.cos(s.heading);
    const nRightX = Math.cos(s.heading);
    const nRightZ = -Math.sin(s.heading);

    if (this.airborne) {
      // Nothing to push against: the flight goes on the way it left the ground, wherever the nose points
      const wx = fwdX * vFwd + rightX * vLat, wz = fwdZ * vFwd + rightZ * vLat;
      vFwd = wx * nFwdX + wz * nFwdZ;
      vLat = wx * nRightX + wz * nRightZ;
      // ...except over a trail: its jumps are set in bends, and a rider pumps and scrubs through them
      if (trail !== null) vLat *= Math.max(0, 1 - 12 * dt);
    } else {
      // High lateral grip normally; rear-wheel skid with Space
      vLat *= Math.max(0, 1 - (input.handbrake ? 2.1 : 12.8) * tyreGrip * dt);
    }

    if (!this.airborne && input.handbrake && Math.abs(vFwd) > 3.5 && Math.abs(input.steer) > 0.1) {
      vLat -= input.steer * Math.abs(vFwd) * 0.14 * dt * 8;
    }

    s.vx = nFwdX * vFwd + nRightX * vLat;
    s.vz = nFwdZ * vFwd + nRightZ * vLat;

    // Integrate position
    s.position.x += s.vx * dt;
    s.position.z += s.vz * dt;

    // World bounds clamp (basin rectangle + the mountain road corridors)
    clampToPlayableArea(s.position.x, s.position.z, s.position);

    // Water check (Jezioro Żywieckie, except on the Halny pier!)
    const onPier = this.isOnPier(s.position.x, s.position.z);
    if (isPointInLake(s.position.x, s.position.z) && !onPier) {
      s.inWater = true;
      s.vx *= Math.max(0, 1 - 6.5 * dt);
      s.vz *= Math.max(0, 1 - 6.5 * dt);
    } else {
      s.inWater = false;
    }

    // Small-radius collisions so the bike weaves cleanly through alleys & onto the pier
    let impactStrength = 0;
    for (const box of colliders) {
      if (box.disabled) continue;
      const closestX = THREE.MathUtils.clamp(s.position.x, box.minX, box.maxX);
      const closestZ = THREE.MathUtils.clamp(s.position.z, box.minZ, box.maxZ);
      const dx = s.position.x - closestX;
      const dz = s.position.z - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < this.bikeRadius * this.bikeRadius) {
        const dist = Math.sqrt(distSq) || 0.001;
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = this.bikeRadius - dist;

        s.position.x += nx * overlap;
        s.position.z += nz * overlap;

        const vn = s.vx * nx + s.vz * nz;
        if (vn < 0) {
          const hitSpeed = -vn;
          s.vx -= 1.25 * vn * nx;
          s.vz -= 1.25 * vn * nz;
          s.vx *= 0.65;
          s.vz *= 0.65;

          if (hitSpeed > 3.5 && this.collisionCooldown <= 0) {
            impactStrength = Math.min(1, (hitSpeed - 2.5) / 11);
            this.collisionCooldown = 0.28;
          }
        }
      }
    }

    // Oriented bridge guardrail / truss barrier collisions
    for (const bar of BRIDGE_BARRIERS) {
      if (
        s.position.x < bar.minX ||
        s.position.x > bar.maxX ||
        s.position.z < bar.minZ ||
        s.position.z > bar.maxZ
      ) {
        continue;
      }
      const bdx = bar.bx - bar.ax;
      const bdz = bar.bz - bar.az;
      const lenSq = bdx * bdx + bdz * bdz;
      const t = lenSq > 1e-6
        ? THREE.MathUtils.clamp(((s.position.x - bar.ax) * bdx + (s.position.z - bar.az) * bdz) / lenSq, 0, 1)
        : 0;
      if (isBelowBarrier(bar, t, s.position.y)) continue; // riding under the bridge
      const cx = bar.ax + t * bdx;
      const cz = bar.az + t * bdz;
      const dx = s.position.x - cx;
      const dz = s.position.z - cz;
      const minDist = this.bikeRadius + bar.halfThick;
      const distSq = dx * dx + dz * dz;

      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq) || 0.001;
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minDist - dist;
        s.position.x += nx * overlap;
        s.position.z += nz * overlap;

        const vn = s.vx * nx + s.vz * nz;
        if (vn < 0) {
          const hitSpeed = -vn;
          s.vx -= 1.2 * vn * nx;
          s.vz -= 1.2 * vn * nz;
          s.vx *= 0.8;
          s.vz *= 0.8;

          if (hitSpeed > 3.2 && this.collisionCooldown <= 0) {
            impactStrength = Math.min(1, (hitSpeed - 2.2) / 11);
            this.collisionCooldown = 0.28;
          }
        }
      }
    }

    s.isOnRoad = this.checkOnRoad(s.position.x, s.position.z);
    this.trailSurface = s.isOnRoad ? null : getTrailSurface(s.position.x, s.position.z);
    const totalSpeed = Math.hypot(s.vx, s.vz);

    // Speed bump hop
    if (speedBumps && speedBumps.length > 0 && this.bumpCooldown <= 0 && totalSpeed > 2.5) {
      for (const bump of speedBumps) {
        const dist = Math.hypot(s.position.x - bump.x, s.position.z - bump.z);
        if (dist < bump.radius + 0.5) {
          const hopVelocity = Math.min(3.6, (0.8 + (totalSpeed - 2.5) * 0.22) * t.bumpHopScale);
          this.bounceVelocity += hopVelocity;
          this.bumpCooldown = 0.38;
          break;
        }
      }
    }

    // Damped suspension spring
    const springAccel = -t.springK * this.bounceOffset - t.damping * this.bounceVelocity;
    this.bounceVelocity += springAccel * dt;
    this.bounceOffset = THREE.MathUtils.clamp(
      this.bounceOffset + this.bounceVelocity * dt,
      t.bounceMin,
      t.bounceMax
    );

    // Subtle trail vibration off-road
    let offRoadRumble = 0;
    if (!s.isOnRoad && !s.inWater && totalSpeed > 0.6) {
      this.rumblePhase += totalSpeed * dt * 3.4;
      const rumbleAmp = Math.min(t.rumbleMax, totalSpeed * t.rumbleAmpScale);
      offRoadRumble = Math.sin(this.rumblePhase) * rumbleAmp;
    }

    s.suspensionBounce = this.bounceOffset + offRoadRumble;

    // Ground / bridge following (follow bridge deck directly instead of riverbed below)
    // The level of the frame before: on a deck the bike stays on it, under one it stays below
    this.level = s.position.y;
    const bridgeY = getBridgeDeckHeight(s.position.x, s.position.z, this.level);
    if (bridgeY !== null) {
      s.isOnRoad = true;
    }
    const baseY = bridgeY !== null ? bridgeY : getTerrainHeight(s.position.x, s.position.z);
    const targetY = this.surfaceTargetY(s.position.x, s.position.z, onPier);
    // Plush full suspension on the MTB absorbs sharp trail bumps instead of jolting the rider
    const desiredOffset = targetY - baseY;
    const followRate = isMtb ? (desiredOffset > this.surfaceOffset ? 9.5 : 13.5) : 16;
    this.surfaceOffset = THREE.MathUtils.lerp(
      this.surfaceOffset,
      desiredOffset,
      Math.min(1, dt * followRate)
    );
    const groundY = baseY + this.surfaceOffset;
    const suspAbsorb = isMtb && !this.airborne ? Math.max(0, desiredOffset - this.surfaceOffset) : 0;

    // MTB ballistic jump & natural tabletop/kicker/drop launch
    if (isMtb) {
      const AIR_GRAVITY = 19.5; // crisp, non-floaty Earth gravity
      const rawGroundY = targetY;
      // Kerbs and deck seams are steps, not ramps. Differencing a step over dt
      // would launch the bike harder at higher frame rates. Only track a slope
      // between consecutive samples on bare ground or an MTB trail.
      const rampSurface = !s.isOnRoad && !s.inWater && (this.trailSurface !== null || desiredOffset === 0);
      const trackRise = rampSurface && this.prevGroundValid && dt > 0.001;
      const rawRise = trackRise ? (rawGroundY - this.prevGroundY) / dt : 0;
      if (!trackRise) this.prevGroundRise = 0;

      if (!this.airborne && !s.inWater) {
        if (trackRise && vFwd > 5.0) {
          // Compare recent peak upward ramp velocity (held briefly over ~150 ms so a rounded
          // 0.5 m kicker crest doesn't smear it out) against the current surface slope.
          const rampDrop = this.prevGroundRise - rawRise;
          if (rampDrop > 2.1 && this.jumpCooldown <= 0) {
            this.airborne = true;
            this.airVel = THREE.MathUtils.clamp(this.prevGroundRise + rampDrop * 0.6, 2.8, 7.6);
            this.airWorldY = rawGroundY + 0.04;
            this.airHeight = Math.max(0.04, this.airWorldY - groundY);
            this.jumpCooldown = 0.25;
            this.prevGroundRise = rawRise;
            this.pitchVel += Math.min(2.8, this.airVel * 0.42);
          }
        }
        if (trackRise && !this.airborne) {
          // Capture peak upward ramp velocity immediately; decay gently (~6/s) so crest lips trigger cleanly
          this.prevGroundRise = Math.max(rawRise, THREE.MathUtils.lerp(this.prevGroundRise, rawRise, Math.min(1, dt * 6)));
        }
      } else if (this.airborne) {
        if (s.inWater) {
          this.airborne = false;
          this.airHeight = 0;
          this.airVel = 0;
        } else {
          this.airVel -= AIR_GRAVITY * dt;
          this.airWorldY += this.airVel * dt;
          this.airHeight = this.airWorldY - groundY;
          if (this.airWorldY <= rawGroundY) {
            const landSpeed = Math.abs(this.airVel);
            this.airHeight = 0;
            this.airVel = 0;
            this.airborne = false;
            this.prevGroundRise = rawRise;
            // Plush suspension compression on touchdown
            this.bounceVelocity -= Math.min(3.5, landSpeed * 0.38);
          }
        }
      }
      this.prevGroundY = rawGroundY;
      this.prevGroundValid = rampSurface;
    }

    s.position.y = groundY;

    // Surface slope normal
    this.computeSurfaceNormal(
      s.position.x,
      s.position.z,
      onPier,
      !onPier && bridgeY === null && baseY < getWaterFloorY(s.position.x, s.position.z, 0.45),
      this.targetNormal
    );
    let follow = 10;
    if (s.isOnRoad && !onPier && bridgeY === null && this.trailSurface === null && !s.inWater && !this.airborne) {
      // On a road the bike stands on its two wheels, not on the point between them: where the
      // slope changes, that point's own slope put the front wheel into the foot of the climb
      const front = getTerrainHeight(s.position.x + nFwdX * HALF_WHEELBASE, s.position.z + nFwdZ * HALF_WHEELBASE);
      const rear = getTerrainHeight(s.position.x - nFwdX * HALF_WHEELBASE, s.position.z - nFwdZ * HALF_WHEELBASE);
      const n = this.targetNormal;
      const turn = (front - rear) / (2 * HALF_WHEELBASE) + (n.x * nFwdX + n.z * nFwdZ) / n.y;
      n.set(n.x / n.y - nFwdX * turn, 1, n.z / n.y - nFwdZ * turn).normalize();
      s.position.y += (front + rear) / 2 - baseY;
      follow = Math.max(10, totalSpeed * 2.5);
    }
    s.groundNormal.lerp(this.targetNormal, Math.min(1, dt * follow)).normalize();
    // As the car: the tyres are never in the ground, only the springs and the rider give way
    const groundAt = (x: number, z: number): number => this.surfaceTargetY(x, z, onPier);
    s.bodySag = s.inWater || this.airborne ? 0 : holdAboveGround(BIKE_CONTACTS[this.bikeType], s.position, s.groundNormal, s.heading, groundAt);
    s.position.y += Math.max(0, s.suspensionBounce) + this.airHeight;
    // In the air one wheel may meet a rising slope before the bike has landed
    if (this.airborne) holdAboveGround(BIKE_CONTACTS[this.bikeType], s.position, s.groundNormal, s.heading, groundAt);

    // Telemetry
    s.forwardSpeed = s.vx * nFwdX + s.vz * nFwdZ;
    s.lateralSpeed = s.vx * nRightX + s.vz * nRightZ;
    s.speedKmh = Math.round(totalSpeed * 3.6);
    s.isBraking = braking;
    s.isReversing = s.forwardSpeed < -0.35;
    s.isDrifting =
      input.handbrake && Math.abs(s.lateralSpeed) > 1.35 && totalSpeed > 3.6 && !s.inWater;

    s.accelG = (s.forwardSpeed - this.prevForwardSpeed) / Math.max(0.016, dt);
    s.lateralG = s.lateralSpeed * 0.55 + yawRate * totalSpeed * 0.18;
    this.prevForwardSpeed = s.forwardSpeed;

    // Live suspension compression for animated MTB fork & rear shock (0..1); extends fully in mid-air
    const staticSag = this.bikeType === 'mtb' ? 0.22 : 0.0;
    const bumpComp = THREE.MathUtils.clamp(
      -this.bounceOffset * 4.8 + suspAbsorb * 3.2 + Math.abs(offRoadRumble) * 9,
      0,
      0.85
    );
    const brakeDiveComp = braking && s.forwardSpeed > 1.2 ? 0.36 : 0;
    const accelSquatComp = input.throttle > 0 && s.accelG > 1.5 ? Math.min(0.24, s.accelG * 0.025) : 0;
    const targetFrontComp = this.airborne ? 0 : THREE.MathUtils.clamp(staticSag + bumpComp + brakeDiveComp, 0, 1);
    const targetRearComp = this.airborne ? 0 : THREE.MathUtils.clamp(staticSag + bumpComp * 0.9 + accelSquatComp, 0, 1);
    this.frontCompression = THREE.MathUtils.lerp(
      this.frontCompression,
      targetFrontComp,
      Math.min(1, dt * 14)
    );
    this.rearCompression = THREE.MathUtils.lerp(
      this.rearCompression,
      targetRearComp,
      Math.min(1, dt * 12)
    );

    // Lean angle is already updated from progressive steering above; damp it when stopped or in water
    if (totalSpeed < 0.4 || s.inWater) {
      this.leanAngle = THREE.MathUtils.lerp(this.leanAngle, 0, Math.min(1, dt * 10));
    }

    // Gear indicator (11-speed road / 12-speed MTB + Sprint)
    if (s.speedKmh < 2) {
      s.gear = 'N';
    } else if (s.isReversing) {
      s.gear = 'R';
    } else if (isSprinting && s.speedKmh >= Math.round(t.spinOutSpeed * 2.0)) {
      s.gear = 'S';
    } else {
      const topKmh = t.spinOutSpeed * 3.6;
      const g = Math.min(t.gears, Math.max(1, Math.ceil((s.speedKmh / topKmh) * t.gears)));
      s.gear = String(g);
    }

    return impactStrength;
  }
}
