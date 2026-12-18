import * as THREE from 'three';
import {
  BRIDGE_BARRIERS,
  isBelowBarrier,
  ColliderBox,
  type ColliderMaterial,
  HALNY_PIER,
  ROADS,
  ROAD_SURFACE_LIFT,
  clampToPlayableArea,
  getBridgeDeckHeight,
  getBridgeDeckNormal,
  getPierDeckHeight,
  getRaisedSurfaceLift,
  getStreamedRoadSegments,
  getStreamedRoadsRevision,
  getTerrainHeight,
  getTerrainNormal,
  getTrailNormal,
  getWaterFloorY,
  getWheelSurfaceY,
  moverResetLevel,
  isOnPavement,
  isOnJunctionArea,
  isPointInLake,
  isPointInPlaza,
  pointToSegmentDistance,
} from '../world/mapData';
import { AsphaltProbe, holdAboveGround, type Contact } from './groundHold';

const HALF_WHEELBASE = 1.32;
const HALF_TRACK = 0.8;
/** How close the middle of the floor may come to the ground (m, under the wheels' plane). */
const FLOOR_CLEARANCE = 0.1;
/** The four tyres' contacts (groundHold.ts); the debug API measures the same ones. */
export const CAR_CONTACTS: readonly Contact[] = [
  [HALF_WHEELBASE, -HALF_TRACK],
  [HALF_WHEELBASE, HALF_TRACK],
  [-HALF_WHEELBASE, -HALF_TRACK],
  [-HALF_WHEELBASE, HALF_TRACK],
];

export interface SpeedBump {
  x: number;
  z: number;
  radius: number;
}

export interface CollisionEvent {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  hitSpeed: number;
  strength: number;
  material: ColliderMaterial;
  frontal: boolean;
}

export interface BreakableHit {
  id: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
}

function inferColliderMaterial(box: ColliderBox): ColliderMaterial {
  if (box.hitMaterial) return box.hitMaterial;
  if (box.topY !== undefined) return 'building';
  const l = box.label;
  if (!l) return 'other';
  if (l === 'Drzewo') return 'wood';
  if (l === 'villager') return 'other';
  if (
    l === 'Traffic' ||
    l === 'Hatchback' ||
    l === 'Sedan' ||
    l === 'Kombi' ||
    l === 'SUV' ||
    l === 'Auto miejskie' ||
    l === 'Dostawczak' ||
    l === 'Rowerzysta'
  ) {
    return 'vehicle';
  }
  return 'other';
}

// ---------------------------------------------------------------------------
// Drivetrain: RB26-style twin-turbo six with a close-ratio 6-speed
// ---------------------------------------------------------------------------

const IDLE_RPM = 950;
const REDLINE_RPM = 8000;
const UPSHIFT_RPM = 7500;
const LAUNCH_RPM = 3200;
const SHIFT_TIME = 0.24; // seconds with the clutch in
/** Redline road speeds. Sixth has headroom so drag, rather than a rev cut, limits speed. */
const GEAR_TOP_SPEEDS = [54, 88, 125, 164, 203, 248].map((kmh) => kmh / 3.6);
const MAX_FORWARD_SPEED = 220 / 3.6;
/** Acceleration (m/s^2) in 1st gear at peak torque. Higher gears pull proportionally less. */
const FIRST_GEAR_ACCEL = 17;
const ROLLING_DRAG = 0.012; // 1/s
// Balances sixth-gear wheel thrust near 220 km/h; the last 20 km/h arrive gradually.
const AERO_DRAG = 0.000746; // 1/m

/** Torque as a share of peak: soft off boost, flat from ~4500 to 6800 rpm, fading to the redline. */
function engineTorque(rpm: number): number {
  const curve: Array<[number, number]> = [
    [900, 0.45],
    [3000, 0.72],
    [4500, 1.0],
    [6800, 1.0],
    [8000, 0.8],
  ];
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    if (rpm <= curve[i][0]) {
      const [r0, t0] = curve[i - 1];
      const [r1, t1] = curve[i];
      return t0 + ((rpm - r0) / (r1 - r0)) * (t1 - t0);
    }
  }
  return curve[curve.length - 1][1];
}

export interface CarInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (right) .. +1 (left)
  handbrake: boolean;
}

export interface CarState {
  position: THREE.Vector3;
  heading: number; // radians, 0 faces -Z
  vx: number;
  vz: number;
  forwardSpeed: number; // m/s
  lateralSpeed: number; // m/s
  speedKmh: number;
  steerAngle: number;
  isDrifting: boolean;
  isBraking: boolean;
  isReversing: boolean;
  gear: string;
  /** Engine speed; only vehicles with an engine report it. */
  rpm?: number;
  /** True while the car's clutch is disengaged for an automatic gear change. */
  isShifting?: boolean;
  lateralG: number;
  accelG: number;
  inWater: boolean;
  isOnRoad: boolean;
  suspensionBounce: number;
  /** How far the wheels went up this frame ahead of the body, which follows on its springs (m). */
  bodySag: number;
  /** Smoothed unit normal of the surface under the car (terrain slope, level deck or water). */
  groundNormal: THREE.Vector3;
}

export class CarPhysics {
  public readonly state: CarState = {
    position: new THREE.Vector3(-15, 0, -10),
    heading: 0, // facing north along ul. Beskidzka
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

  private prevForwardSpeed = 0;
  private collisionCooldown = 0;
  // Height of the driving surface above the raw terrain (asphalt lift, pier deck, water float)
  private surfaceOffset = 0;
  private readonly asphalt = new AsphaltProbe();
  /** The car's own height, so a deck counts only for a car on it, not under it (getBridgeDeckHeight). */
  private level = 0;
  /** 1 = rear tyres gripping, 0 = fully sliding (handbrake locked). */
  private rearGrip = 1;
  private yawVel = 0;
  // Drivetrain
  private gearIndex = 0;
  private rpm = IDLE_RPM;
  /** Counts down while the clutch is in for a gear change: no drive during it. */
  private shiftTimer = 0;
  /** Smoothed steering position, -1..1 (the keys only give -1 / 0 / 1). */
  private steerInput = 0;
  private readonly targetNormal = new THREE.Vector3(0, 1, 0);
  private bounceOffset = 0;
  private bounceVelocity = 0;
  private bumpCooldown = 0;
  private airHeight = 0;
  private airVelocity = 0;

  public get airborne(): boolean { return this.airHeight > 0; }

  /** Parking and resets end both kinds of hop, including the spring rebound. */
  public settleSuspension(): void {
    this.state.position.y -= Math.max(this.airHeight, this.state.suspensionBounce);
    this.state.suspensionBounce = this.airHeight = this.airVelocity = 0;
    this.bounceOffset = this.bounceVelocity = this.bumpCooldown = 0;
  }

  /** Read the underlying hill over metres, never a one-frame change in tyre
   * height (a kerb, paving seam or deck edge). Require asphalt across the crest. */
  private crestVelocity(fx: number, fz: number, speed: number, ground: number): number {
    const { x, z } = this.state.position;
    const span = 6;
    const rise = ground - getTerrainHeight(x - span * fx, z - span * fz);
    if (rise < 0.14 || rise > 0.9) return 0;
    const drop = ground - getTerrainHeight(x + span * fx, z + span * fz);
    if (drop < 0.1 || drop > 0.9 || (rise + drop) * speed / span < 3) return 0;
    for (let d = -span; d <= span; d += 2) {
      const px = x + d * fx, pz = z + d * fz;
      if (!this.asphalt.lift(px, pz) || getRaisedSurfaceLift(px, pz) > 0 ||
          this.isOnPier(px, pz) || getBridgeDeckHeight(px, pz, this.level) !== null ||
          isPointInLake(px, pz) || isPointInPlaza(px, pz)) return 0;
    }
    // A diagonal crossing can put one tyre on the kerb while the centre is clear.
    for (const [ahead, right] of CAR_CONTACTS) {
      const px = x + ahead * fx - right * fz, pz = z + ahead * fz + right * fx;
      if (!this.asphalt.lift(px, pz) || getRaisedSurfaceLift(px, pz) > 0) return 0;
    }
    return Math.min(2.6, speed * rise / span);
  }

  /** Speed-bump hops so far, and the speed (km/h) of the last one (read by the achievements). */
  public bumpHops = 0;
  public bumpHopKmh = 0;
  /** Strongest solid collision reported on the last update() tick (for dust, debris, hood smoke, audio). */
  public lastCollision: CollisionEvent | null = null;
  /** Breakable roadside props knocked over during the last update() tick. */
  public readonly breakableHits: BreakableHit[] = [];
  private rumblePhase = 0;

  /** Weather grip multiplier on lateral grip (1 dry, ~0.75 soaked). */
  public surfaceGrip = 1;

  /** 0..1 standing burnout: throttle and brake held together, rear tyres spinning on the spot. */
  public burnout = 0;
  private burnPhase = 0;

  // Nissan Skyline GT-R R34 arcade GTA tuning
  private readonly maxForwardSpeed = MAX_FORWARD_SPEED;
  private readonly maxReverseSpeed = 14; // ~50 km/h
  private readonly brakeDecel = 36;
  /** 2-sphere capsule along car centerline: matches real ~1.84m width & ~4.34m length */
  private readonly capsuleRadius = 0.92;
  private readonly capsuleHalfSpan = 1.25;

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
    // checkOnRoad is queried several times per frame at the same spot (surface probe,
    // pre- and post-movement status); the answer only depends on position, so memoize it.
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
    // Kostka pavements are a hard paved surface too (grip, tyre smoke rather than mud); the MTB
    // trails' raised dirt is not (soft ground: mud, no smoke)
    if (this.isOnPier(x, z) || isPointInPlaza(x, z) || isOnPavement(x, z) || isOnJunctionArea(x, z, 0.65)) {
      return true;
    }
    if (this.onSegment(x, z, ROADS)) return true;
    for (const segments of getStreamedRoadSegments()) {
      if (this.onSegment(x, z, segments)) return true;
    }
    return false;
  }

  private onSegment(x: number, z: number, segments: typeof ROADS): boolean {
    for (const r of segments) {
      const reach = r.width * 0.5 + 0.65;
      // Reject distant segments before projection and hypot. Keep the exact
      // distance test at the edges and around the round end caps.
      if (x < Math.min(r.x1, r.x2) - reach || x > Math.max(r.x1, r.x2) + reach ||
          z < Math.min(r.z1, r.z2) - reach || z > Math.max(r.z1, r.z2) + reach) continue;
      if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) <= reach) return true;
    }
    return false;
  }

  public reset(x = -15, z = -10, heading = 0, levelY?: number): void {
    this.level = moverResetLevel(this.state.position, x, z, heading, levelY);
    const onPier = this.isOnPier(x, z);
    const onRoad = this.checkOnRoad(x, z);
    const fwdX = -Math.sin(heading);
    const fwdZ = -Math.cos(heading);
    const rightX = Math.cos(heading);
    const rightZ = -Math.sin(heading);
    const groundY = this.sampleFourWheelContact(
      x, z, fwdX, fwdZ, rightX, rightZ, onPier, false, this.state.groundNormal
    );
    const bridgeY = getBridgeDeckHeight(x, z, this.level);
    const baseY = bridgeY !== null ? bridgeY : getTerrainHeight(x, z);
    this.surfaceOffset = groundY - baseY;
    this.settleSuspension();
    this.rumblePhase = 0;
    this.state.position.set(x, groundY, z);
    this.state.heading = heading;
    if (getTerrainHeight(x, z) >= getWaterFloorY(x, z, 0.55)) holdAboveGround(CAR_CONTACTS, this.state.position, this.state.groundNormal, heading, (px, pz) => this.surfaceTargetY(px, pz, onPier));
    this.state.vx = 0;
    this.state.vz = 0;
    this.state.forwardSpeed = 0;
    this.state.lateralSpeed = 0;
    this.state.speedKmh = 0;
    this.state.steerAngle = 0;
    this.state.isDrifting = false;
    this.state.inWater = false;
    this.state.isOnRoad = this.checkOnRoad(x, z);
    this.state.suspensionBounce = 0;
    this.lastCollision = null;
    this.breakableHits.length = 0;
    this.state.bodySag = 0;
    this.prevForwardSpeed = 0;
    this.rearGrip = 1;
    this.yawVel = 0;
    this.gearIndex = 0;
    this.rpm = IDLE_RPM;
    this.burnout = 0;
    this.shiftTimer = 0;
    this.state.isShifting = false;
    this.state.rpm = IDLE_RPM;
    this.steerInput = 0;
  }

  /** Y of the surface a wheel stands on at (wx, wz). */
  private surfaceTargetY(wx: number, wz: number, onPier: boolean): number {
    if (onPier || this.isOnPier(wx, wz)) return getPierDeckHeight(wx);
    // A bridge deck, or the terrain with kerbs / kostka / the asphalt's lift (shared with NPC traffic)
    const y = getWheelSurfaceY(wx, wz, this.asphalt.lift(wx, wz) > 0, this.level);
    if (getBridgeDeckHeight(wx, wz, this.level) !== null) return y;
    // Float just below the surface instead of following the lakebed down
    return Math.max(getWaterFloorY(wx, wz, 0.55), y);
  }

  /** The four wheels stand on one surface, no kerb or step between them (sampleFourWheelContact). */
  private evenSurface = false;

  /**
   * Samples the four wheel contact patches (FL, FR, RL, RR) so a car straddling a kostka
   * kerb, sidewalk, plaza edge or terrain crest tilts onto it instead of sinking a tire
   * into the raised surface. Writes the fitted ground normal into `outNormal` and returns
   * the chassis target Y.
   */
  private sampleFourWheelContact(
    x: number,
    z: number,
    fwdX: number,
    fwdZ: number,
    rightX: number,
    rightZ: number,
    onPier: boolean,
    floating: boolean,
    outNormal: THREE.Vector3
  ): number {
    if (floating) {
      outNormal.set(0, 1, 0);
      return this.surfaceTargetY(x, z, onPier);
    }

    const halfL = HALF_WHEELBASE;
    const halfW = HALF_TRACK;
    const yFL = this.surfaceTargetY(x + fwdX * halfL - rightX * halfW, z + fwdZ * halfL - rightZ * halfW, onPier);
    const yFR = this.surfaceTargetY(x + fwdX * halfL + rightX * halfW, z + fwdZ * halfL + rightZ * halfW, onPier);
    const yRL = this.surfaceTargetY(x - fwdX * halfL - rightX * halfW, z - fwdZ * halfL - rightZ * halfW, onPier);
    const yRR = this.surfaceTargetY(x - fwdX * halfL + rightX * halfW, z - fwdZ * halfL + rightZ * halfW, onPier);

    // All four on one surface (not across a kerb): only the ground itself bends under them
    const lFL = yFL - getTerrainHeight(x + fwdX * halfL - rightX * halfW, z + fwdZ * halfL - rightZ * halfW);
    const lFR = yFR - getTerrainHeight(x + fwdX * halfL + rightX * halfW, z + fwdZ * halfL + rightZ * halfW);
    const lRL = yRL - getTerrainHeight(x - fwdX * halfL - rightX * halfW, z - fwdZ * halfL - rightZ * halfW);
    const lRR = yRR - getTerrainHeight(x - fwdX * halfL + rightX * halfW, z - fwdZ * halfL + rightZ * halfW);
    this.evenSurface = Math.max(lFL, lFR, lRL, lRR) - Math.min(lFL, lFR, lRL, lRR) < 0.01;

    const avgY = (yFL + yFR + yRL + yRR) * 0.25;
    const pitchSlope = ((yFL + yFR) - (yRL + yRR)) / (4 * halfL); // rise per metre forward
    const rollSlope = ((yFR + yRR) - (yFL + yRL)) / (4 * halfW); // rise per metre right

    // Surface normal in world space from forward & right slopes: n = normalize(up - pitch*fwd - roll*right)
    outNormal
      .set(
        -(pitchSlope * fwdX + rollSlope * rightX),
        1,
        -(pitchSlope * fwdZ + rollSlope * rightZ)
      )
      .normalize();

    // If one wheel climbs a step/kerb while the other three stay low, the best-fit plane
    // sits slightly below that raised wheel; lift the chassis so no tire clips into the kerb.
    const halfPitch = pitchSlope * halfL;
    const halfRoll = rollSlope * halfW;
    const maxSink = Math.max(
      0,
      yFL - (avgY + halfPitch - halfRoll),
      yFR - (avgY + halfPitch + halfRoll),
      yRL - (avgY - halfPitch - halfRoll),
      yRR - (avgY - halfPitch + halfRoll)
    );
    const centerY = this.surfaceTargetY(x, z, onPier);
    // Over a crest the wheels stay on the road and the floor pan comes closer to it
    return Math.max(centerY - FLOOR_CLEARANCE, avgY + Math.min(0.18, maxSink));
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

  /**
   * Engine speed follows road speed through the selected gear. The box shifts up near the
   * redline under power, down when the revs fall out of the power band, and each change costs
   * a moment with the clutch in.
   */
  private updateDrivetrain(dt: number, vFwd: number, throttle: number): void {
    const speed = Math.max(0, vFwd);
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    const rpmIn = (gear: number): number => (speed / GEAR_TOP_SPEEDS[gear]) * REDLINE_RPM;

    if (this.shiftTimer <= 0) {
      if (this.gearIndex < GEAR_TOP_SPEEDS.length - 1 && rpmIn(this.gearIndex) > (throttle > 0 ? UPSHIFT_RPM : 5200)) {
        this.gearIndex++;
        this.shiftTimer = SHIFT_TIME;
      } else if (this.gearIndex > 0 && rpmIn(this.gearIndex) < (throttle > 0 ? 3300 : 2100)) {
        // Under power it kicks down sooner to get back into the boost
        this.gearIndex--;
        this.shiftTimer = SHIFT_TIME * 0.7;
      }
    }

    let target = rpmIn(this.gearIndex);
    if (this.gearIndex === 0 && throttle > 0) {
      target = Math.max(target, LAUNCH_RPM); // clutch slipping off the line
    }
    target = THREE.MathUtils.clamp(target, IDLE_RPM, REDLINE_RPM);
    // The flywheel has inertia: revs chase the target, dropping visibly during a shift
    this.rpm += (target - this.rpm) * Math.min(1, dt * (this.shiftTimer > 0 ? 9 : 16));
  }

  /**
   * Returns impact intensity (0..1) if a collision occurred this step.
   */
  public update(
    dt: number,
    input: CarInput,
    colliders: ColliderBox[],
    speedBumps?: Array<{ x: number; z: number; radius: number }>
  ): number {
    const s = this.state;
    this.collisionCooldown = Math.max(0, this.collisionCooldown - dt);
    this.bumpCooldown = Math.max(0, this.bumpCooldown - dt);

    // Detect asphalt (or Halny pier) vs off-road grass/shoulder
    const onRoadNow = this.checkOnRoad(s.position.x, s.position.z);
    s.isOnRoad = onRoadNow;

    // Local forward (-Z when heading=0) and right (+X when heading=0)
    const fwdX = -Math.sin(s.heading);
    const fwdZ = -Math.cos(s.heading);
    const rightX = Math.cos(s.heading);
    const rightZ = -Math.sin(s.heading);

    // Decompose current velocity into local forward & lateral
    let vFwd = s.vx * fwdX + s.vz * fwdZ;
    let vLat = s.vx * rightX + s.vz * rightZ;

    // Acceleration / Braking / Reverse
    let braking = false;
    this.updateDrivetrain(dt, vFwd, input.throttle);

    // Burnout: gas and brake together from (near) a standstill. The front brakes hold the car
    // while the rears spin up against the limiter; steering lets the tail walk sideways.
    const burning =
      input.throttle > 0 &&
      input.brake > 0 &&
      !s.inWater &&
      Math.abs(vFwd) < (this.burnout > 0.05 ? 7 : 3);
    this.burnout += ((burning ? 1 : 0) - this.burnout) * Math.min(1, dt * (burning ? 3.5 : 6));
    if (burning) {
      braking = true;
      vFwd -= Math.sign(vFwd) * Math.min(Math.abs(vFwd), 9 * dt);
      this.gearIndex = 0;
      this.burnPhase += dt;
      const limiter = REDLINE_RPM * 0.93 + Math.sin(this.burnPhase * 42) * 160;
      this.rpm += (limiter - this.rpm) * Math.min(1, dt * 6);
      s.heading += input.steer * 0.85 * this.burnout * dt;
    } else if (input.throttle > 0) {
      if (vFwd < -0.5) {
        vFwd += this.brakeDecel * dt;
        braking = true;
      } else if (this.shiftTimer <= 0) {
        // Thrust at the wheels = engine torque at this rpm, multiplied by the gear in use
        const pull = FIRST_GEAR_ACCEL * engineTorque(this.rpm) * (GEAR_TOP_SPEEDS[0] / GEAR_TOP_SPEEDS[this.gearIndex]);
        vFwd += input.throttle * pull * dt;
      }
    }

    if (!burning && input.brake > 0) {
      if (vFwd > 0.6) {
        vFwd -= this.brakeDecel * input.brake * dt;
        braking = true;
      } else {
        vFwd -= input.brake * 13 * dt;
      }
    }

    // Gravity along the four-wheel contact plane. The horizontal component
    // of its unit normal points downhill, including when driving in reverse.
    // Apply before the handbrake so it can arrest and hold the car on a grade.
    // Keep a stationary vehicle at rest until the driver sets it moving.
    if (!burning && !s.inWater && vFwd !== 0) {
      const n = s.groundNormal;
      vFwd += 9.81 * (n.x * fwdX + n.z * fwdZ) * dt;
    }

    // Handbrake: locked rear wheels drag at a fixed rate (tyre friction), which keeps enough
    // momentum at speed to carry a slide instead of stopping the car dead
    if (input.handbrake) {
      braking = true;
      vFwd -= Math.sign(vFwd) * Math.min(Math.abs(vFwd), 5.5 * dt);
    }

    // Rolling resistance + aero drag (higher off-road on grass/gravel). Aero grows with the
    // square of speed and is what sets the gradual top-speed approach in sixth.
    const offRoadDrag = onRoadNow
      ? 0
      : input.throttle === 0 && input.brake === 0
        ? 0.75
        : 0.42;
    vFwd *= Math.max(0, 1 - (ROLLING_DRAG + AERO_DRAG * Math.abs(vFwd) + offRoadDrag) * dt);
    // Engine braking when coasting in gear (stronger in low gears and at high revs), but not
    // while the handbrake has the car sliding
    if (input.throttle === 0 && input.brake === 0 && !input.handbrake && Math.abs(vFwd) > 0.08) {
      const gearPull = vFwd > 0 ? GEAR_TOP_SPEEDS[0] / GEAR_TOP_SPEEDS[this.gearIndex] : 1;
      const engineBrake = 0.9 + 3.2 * gearPull * (this.rpm / REDLINE_RPM);
      vFwd -= Math.sign(vFwd) * Math.min(Math.abs(vFwd), engineBrake * dt);
    }
    if (Math.abs(vFwd) < 0.08 && input.throttle === 0 && input.brake === 0) {
      vFwd = 0;
    }

    vFwd = THREE.MathUtils.clamp(
      vFwd,
      -this.maxReverseSpeed,
      this.maxForwardSpeed
    );

    // World velocity with this step's throttle / brake applied, still in the old heading basis.
    // It is kept as-is while the body yaws below, so turning produces a real slip angle
    // instead of the velocity being glued to the nose.
    // With no tyre contact only air drag changes horizontal momentum.
    const airDrag = this.airborne ? Math.max(0, 1 - AERO_DRAG * Math.hypot(s.vx, s.vz) * dt) : 1;
    const wvx = this.airborne ? s.vx * airDrag : fwdX * vFwd + rightX * vLat;
    const wvz = this.airborne ? s.vz * airDrag : fwdZ * vFwd + rightZ * vLat;
    const speedNow = Math.hypot(wvx, wvz);

    // Rear-axle grip: the handbrake locks the rear wheels and drops it almost at once; it then
    // comes back gradually, and slower still while the throttle keeps the tyres spinning.
    const slipRatio = speedNow > 1 ? Math.abs(vLat) / speedNow : 0;
    if (input.handbrake) {
      this.rearGrip = Math.max(0, this.rearGrip - dt * 7);
    } else {
      const powerSlide = input.throttle > 0 && slipRatio > 0.25;
      this.rearGrip = Math.min(1, this.rearGrip + dt * (powerSlide ? 0.75 : 1.7));
    }
    const slide = 1 - this.rearGrip;

    // Keyboard steering is all-or-nothing, so the wheel is turned for the player: it winds on
    // progressively (slower at speed, like a careful driver) and unwinds faster when released
    // or reversed. A short tap gives a small correction, a held key builds to full lock.
    const windingOn = input.steer !== 0 && input.steer * this.steerInput >= 0;
    const steerRate = windingOn
      ? THREE.MathUtils.lerp(5.85, 3.1, THREE.MathUtils.clamp(speedNow / 38, 0, 1))
      : 8.75;
    const steerDelta = input.steer - this.steerInput;
    this.steerInput += Math.sign(steerDelta) * Math.min(Math.abs(steerDelta), steerRate * dt);
    const steer = this.steerInput;

    // Steering response (reduced at very high speeds)
    const steerSpeed = Math.max(Math.abs(vFwd), speedNow * slide);
    const speedFactor = THREE.MathUtils.clamp(steerSpeed / 7, 0, 1);
    const highSpeedDamp = 1 - THREE.MathUtils.clamp((Math.abs(vFwd) - 18) / 45, 0, 0.45);
    s.steerAngle = steer * 0.46;

    // Yaw has inertia. With grip the body follows the wheel almost immediately; with the rear
    // loose the tail swings out further (oversteer) and keeps rotating until it is caught
    // with opposite lock.
    const reverseSign = vFwd >= -0.1 ? 1 : -1;
    const targetYawRate =
      steer * 2.45 * speedFactor * highSpeedDamp * (1 + 0.4 * slide) * reverseSign;
    const yawResponse = THREE.MathUtils.lerp(2.6, 12, this.rearGrip);
    this.yawVel = this.airborne ? 0 : THREE.MathUtils.lerp(this.yawVel, targetYawRate, Math.min(1, dt * yawResponse));
    const yawRate = this.yawVel;
    s.heading += yawRate * dt;

    // Recompute basis after yaw and project the unchanged world velocity onto it
    const nFwdX = -Math.sin(s.heading);
    const nFwdZ = -Math.cos(s.heading);
    const nRightX = Math.cos(s.heading);
    const nRightZ = -Math.sin(s.heading);
    vFwd = wvx * nFwdX + wvz * nFwdZ;
    vLat = wvx * nRightX + wvz * nRightZ;

    // Lateral grip: tyres pull the velocity back in line with the car. Gripping tyres redirect
    // the momentum (speed is kept); sliding tyres scrub it off.
    const surfaceGripFactor = onRoadNow ? 1.0 : 0.66;
    const lateralGrip = this.airborne ? 0 :
      THREE.MathUtils.lerp(0.75, 14, this.rearGrip) * surfaceGripFactor * this.surfaceGrip;
    const latBefore = vLat;
    vLat *= Math.max(0, 1 - lateralGrip * dt);
    const redirected = Math.sqrt(Math.max(0, latBefore * latBefore - vLat * vLat));
    if (Math.abs(vFwd) > 0.5) {
      // Locked wheels scrub the speed off; once released the tyres bite and carry most of it
      const keep =
        (input.handbrake ? this.rearGrip : 0.6 + 0.4 * this.rearGrip) * surfaceGripFactor;
      vFwd = Math.sign(vFwd) * Math.hypot(vFwd, redirected * keep);
    }

    // Reconstruct world velocity
    s.vx = nFwdX * vFwd + nRightX * vLat;
    s.vz = nFwdZ * vFwd + nRightZ * vLat;

    // Move car
    s.position.x += s.vx * dt;
    s.position.z += s.vz * dt;

    // World bounds clamp (basin rectangle + the mountain road corridors)
    clampToPlayableArea(s.position.x, s.position.z, s.position);

    // Water check (Jezioro Żywieckie, except on the Halny pier!)
    const onPier = this.isOnPier(s.position.x, s.position.z);

    if (isPointInLake(s.position.x, s.position.z) && !onPier) {
      s.inWater = true;
      s.vx *= Math.max(0, 1 - 5.5 * dt);
      s.vz *= Math.max(0, 1 - 5.5 * dt);
    } else {
      s.inWater = false;
    }

    // Collisions with buildings, trees, signs, traffic vehicles
    // Resolve a 2-sphere capsule (front & rear halves) with 2 passes so weaving between
    // traffic cars matches the true fender width (~1.84m) without phantom snagging.
    let impactStrength = 0;
    this.lastCollision = null;
    this.breakableHits.length = 0;
    const rSq = this.capsuleRadius * this.capsuleRadius;
    const sphereOffsets = [this.capsuleHalfSpan, -this.capsuleHalfSpan];

    for (let pass = 0; pass < 2; pass++) {
      for (const off of sphereOffsets) {
        const sx = s.position.x + nFwdX * off;
        const sz = s.position.z + nFwdZ * off;

        for (const box of colliders) {
          if (box.disabled) continue;
          const closestX = THREE.MathUtils.clamp(sx, box.minX, box.maxX);
          const closestZ = THREE.MathUtils.clamp(sz, box.minZ, box.maxZ);
          const dx = sx - closestX;
          const dz = sz - closestZ;
          const distSq = dx * dx + dz * dz;

          if (distSq < rSq) {
            // Breakable roadside props (signs, lamps, street posts): knock down without blocking driving
            if (box.breakableId !== undefined) {
              const curSpeed = Math.hypot(s.vx, s.vz);
              if (curSpeed >= (box.breakSpeed ?? 1.5)) {
                box.disabled = true;
                this.breakableHits.push({
                  id: box.breakableId,
                  x: closestX,
                  z: closestZ,
                  vx: s.vx,
                  vz: s.vz,
                });
                const keep = 1 - (box.breakDrag ?? 0.05);
                s.vx *= keep;
                s.vz *= keep;
                continue;
              }
            }

            let nx: number;
            let nz: number;
            let overlap: number;

            if (distSq > 1e-6) {
              const dist = Math.sqrt(distSq);
              nx = dx / dist;
              nz = dz / dist;
              overlap = this.capsuleRadius - dist;
            } else {
              // Sphere center is inside the AABB: push out along nearest edge
              const dl = Math.abs(sx - box.minX);
              const dr = Math.abs(box.maxX - sx);
              const dtEdge = Math.abs(sz - box.minZ);
              const db = Math.abs(box.maxZ - sz);
              const m = Math.min(dl, dr, dtEdge, db);
              if (m === dl) { nx = -1; nz = 0; overlap = dl + this.capsuleRadius; }
              else if (m === dr) { nx = 1; nz = 0; overlap = dr + this.capsuleRadius; }
              else if (m === dtEdge) { nx = 0; nz = -1; overlap = dtEdge + this.capsuleRadius; }
              else { nx = 0; nz = 1; overlap = db + this.capsuleRadius; }
            }

            // Push out
            s.position.x += nx * overlap;
            s.position.z += nz * overlap;

            // Velocity component into obstacle
            const vn = s.vx * nx + s.vz * nz;
            if (vn < 0) {
              const hitSpeed = -vn;
              s.vx -= 1.25 * vn * nx;
              s.vz -= 1.25 * vn * nz;
              s.vx *= 0.78;
              s.vz *= 0.78;

              if (hitSpeed > 4.2 && this.collisionCooldown <= 0) {
                const str = Math.min(1, (hitSpeed - 3.2) / 22);
                impactStrength = Math.max(impactStrength, str);
                this.collisionCooldown = 0.25;
                if (!this.lastCollision || str > this.lastCollision.strength) {
                  this.lastCollision = {
                    x: closestX,
                    y: s.position.y + 0.75,
                    z: closestZ,
                    nx,
                    nz,
                    hitSpeed,
                    strength: str,
                    material: inferColliderMaterial(box),
                    frontal: -(nFwdX * nx + nFwdZ * nz) > 0.45,
                  };
                }
              }
            }
          }
        }

        // Oriented bridge guardrail / truss barrier collisions
        for (const bar of BRIDGE_BARRIERS) {
          if (sx < bar.minX || sx > bar.maxX || sz < bar.minZ || sz > bar.maxZ) continue;
          const bdx = bar.bx - bar.ax;
          const bdz = bar.bz - bar.az;
          const lenSq = bdx * bdx + bdz * bdz;
          const t = lenSq > 1e-6
            ? THREE.MathUtils.clamp(((sx - bar.ax) * bdx + (sz - bar.az) * bdz) / lenSq, 0, 1)
            : 0;
          if (isBelowBarrier(bar, t, s.position.y)) continue; // driving under the bridge
          const cx = bar.ax + t * bdx;
          const cz = bar.az + t * bdz;
          const dx = sx - cx;
          const dz = sz - cz;
          const minDist = this.capsuleRadius + bar.halfThick;
          const distSq = dx * dx + dz * dz;

          if (distSq < minDist * minDist) {
            const dist = Math.sqrt(distSq);
            let nx: number;
            let nz: number;
            if (dist > 1e-5) {
              nx = dx / dist;
              nz = dz / dist;
            } else {
              const invLen = 1 / Math.sqrt(lenSq || 1);
              nx = -bdz * invLen;
              nz = bdx * invLen;
            }
            const overlap = minDist - dist;
            s.position.x += nx * overlap;
            s.position.z += nz * overlap;

            const vn = s.vx * nx + s.vz * nz;
            if (vn < 0) {
              const hitSpeed = -vn;
              // Glancing steel-guardrail deflection (preserves tangential speed for realistic scrape)
              s.vx -= 1.2 * vn * nx;
              s.vz -= 1.2 * vn * nz;
              s.vx *= 0.88;
              s.vz *= 0.88;

              if (hitSpeed > 4.2 && this.collisionCooldown <= 0) {
                const str = Math.min(1, (hitSpeed - 3.2) / 20);
                impactStrength = Math.max(impactStrength, str);
                this.collisionCooldown = 0.25;
                if (!this.lastCollision || str > this.lastCollision.strength) {
                  this.lastCollision = {
                    x: cx,
                    y: s.position.y + 0.65,
                    z: cz,
                    nx,
                    nz,
                    hitSpeed,
                    strength: str,
                    material: 'metal',
                    frontal: -(nFwdX * nx + nFwdZ * nz) > 0.45,
                  };
                }
              }
            }
          }
        }
      }
    }

    // Update final on-road status after movement & collisions
    s.isOnRoad = this.checkOnRoad(s.position.x, s.position.z);

    const totalSpeed = Math.hypot(s.vx, s.vz);

    // Speed bump hop impulse
    if (!this.airborne && speedBumps && speedBumps.length > 0 && this.bumpCooldown <= 0 && totalSpeed > 3.5) {
      for (const bump of speedBumps) {
        const dist = Math.hypot(s.position.x - bump.x, s.position.z - bump.z);
        if (dist < bump.radius + 0.85) {
          const hopVelocity = Math.min(4.6, 0.9 + (totalSpeed - 3.5) * 0.14);
          this.bounceVelocity += hopVelocity;
          this.bumpCooldown = 0.42;
          this.bumpHops++;
          this.bumpHopKmh = totalSpeed * 3.6;
          break;
        }
      }
    }

    // Damped spring suspension for speed bump hops
    const springK = 88;
    const damping = 10.5;
    const springAccel = -springK * this.bounceOffset - damping * this.bounceVelocity;
    this.bounceVelocity += springAccel * dt;
    this.bounceOffset = THREE.MathUtils.clamp(
      this.bounceOffset + this.bounceVelocity * dt,
      -0.14,
      0.55
    );

    // Subtle off-road suspension vibration on grass/shoulder
    let offRoadRumble = 0;
    if (!s.isOnRoad && !s.inWater && totalSpeed > 0.8) {
      this.rumblePhase += totalSpeed * dt * 2.4;
      const rumbleAmp = Math.min(0.055, totalSpeed * 0.0026);
      offRoadRumble =
        (Math.sin(this.rumblePhase) * 0.65 + Math.sin(this.rumblePhase * 2.37) * 0.35) *
        rumbleAmp;
    }

    s.suspensionBounce = this.bounceOffset + offRoadRumble;

    // Terrain / bridge height (keep flat on pier & flush on bridges) + suspension bounce
    // When on a bridge, follow the bridge deck directly instead of the carved riverbed below!
    // The level of the frame before: on a deck the car stays on it, under one it stays below
    this.level = s.position.y;
    const bridgeY = getBridgeDeckHeight(s.position.x, s.position.z, this.level);
    if (bridgeY !== null) {
      s.isOnRoad = true;
    }
    const baseY = bridgeY !== null ? bridgeY : getTerrainHeight(s.position.x, s.position.z);
    const floating = !onPier && bridgeY === null && baseY < getWaterFloorY(s.position.x, s.position.z, 0.55);
    const targetY = this.sampleFourWheelContact(
      s.position.x,
      s.position.z,
      nFwdX,
      nFwdZ,
      nRightX,
      nRightZ,
      onPier,
      floating,
      this.targetNormal
    );
    // A kerb is eased onto over time. A road that bends under the car is followed within 0.4 m of
    // driving: eased over time, the faster the car the deeper its front wheels went into the foot
    // of a climb
    const follow = this.evenSurface ? totalSpeed * 2.5 : 0;
    this.surfaceOffset = THREE.MathUtils.lerp(
      this.surfaceOffset,
      targetY - baseY,
      Math.min(1, dt * Math.max(15, follow))
    );
    s.position.y = baseY + this.surfaceOffset;

    // Ease the body toward the 4-wheel contact plane for pitch & roll on hills, kerbs & bridges
    s.groundNormal.lerp(this.targetNormal, Math.min(1, dt * Math.max(9, follow))).normalize();
    // The easing above is the springs' work: the wheels themselves are never in the ground. A hop
    // takes them off it, a squat only lowers the body (suspensionBounce below 0, see main.ts)
    s.bodySag = floating ? 0 : holdAboveGround(CAR_CONTACTS, s.position, s.groundNormal, s.heading, (x, z) => this.surfaceTargetY(x, z, onPier));
    // Integrate in world space so a rising road catches the tyres early. Keep
    // the wheel support calculated above as the floor throughout the flight.
    if (this.airborne) {
      const gravity = 19.5; // same short arc as the MTB
      const flightY = this.level + (this.airVelocity - gravity * dt * 0.5) * dt;
      this.airVelocity -= gravity * dt;
      this.airHeight = floating || s.inWater ? 0 : Math.max(0, flightY - s.position.y);
      if (!this.airborne) {
        this.bumpCooldown = 0.55;
        this.bounceVelocity = -Math.min(2, Math.abs(this.airVelocity) * 0.3);
      }
    } else if (vFwd > 40 && Math.abs(vLat) < 2 && !input.handbrake && !impactStrength &&
        this.bumpCooldown <= 0 && this.evenSurface && s.isOnRoad && !s.inWater &&
        !onPier && !floating && bridgeY === null && dt > 0) {
      this.airVelocity = this.crestVelocity(nFwdX, nFwdZ, vFwd, baseY);
      if (this.airVelocity > 0) this.airHeight = 0.02;
    }
    s.position.y += Math.max(this.airHeight, s.suspensionBounce);

    // Telemetry
    s.forwardSpeed = s.vx * nFwdX + s.vz * nFwdZ;
    s.lateralSpeed = s.vx * nRightX + s.vz * nRightZ;
    s.speedKmh = Math.round(totalSpeed * 3.6);
    s.isBraking = braking;
    s.isReversing = s.forwardSpeed < -0.5;
    // A real slide: the car is travelling more than ~12 degrees off where it points
    s.isDrifting = !this.airborne &&
      Math.abs(s.lateralSpeed) > 3.2 &&
      Math.abs(s.lateralSpeed) > totalSpeed * 0.21 &&
      totalSpeed > 7.5 &&
      !s.inWater;

    s.accelG = (s.forwardSpeed - this.prevForwardSpeed) / Math.max(0.016, dt);
    s.lateralG = s.lateralSpeed * 0.3 + yawRate * totalSpeed * 0.12;
    this.prevForwardSpeed = s.forwardSpeed;

    // Gear readout for the dash
    if (s.isReversing) {
      s.gear = 'R';
    } else if (s.speedKmh < 2 && input.throttle === 0) {
      s.gear = 'N';
    } else {
      s.gear = String(this.gearIndex + 1);
    }
    // The forward gearbox does not model reverse RPM. Report a fixed-ratio
    // estimate for the tachometer/audio without changing reverse handling.
    s.rpm = s.isReversing
      ? THREE.MathUtils.clamp((Math.abs(s.forwardSpeed) / this.maxReverseSpeed) * REDLINE_RPM, IDLE_RPM, REDLINE_RPM)
      : this.rpm;
    s.isShifting = !s.isReversing && this.shiftTimer > 0;

    return impactStrength;
  }
}
