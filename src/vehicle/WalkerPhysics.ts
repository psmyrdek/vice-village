import * as THREE from 'three';
import {
  BRIDGE_BARRIERS,
  isBelowBarrier,
  ColliderBox,
  ROADS,
  ROAD_SURFACE_LIFT,
  clampToPlayableArea,
  getBridgeDeckHeight,
  getPierDeckHeight,
  moverResetLevel,
  getRaisedSurfaceLift,
  getStreamedRoadSegments,
  getTerrainHeight,
  getWaterFloorY,
  isOnHalnyPier,
  isOnJunctionArea,
  isPointInPlaza,
  pointToSegmentDistance,
  signedLakeDistance,
  waterBodyAt,
} from '../world/mapData';
import { getWaterSurfaceY } from '../world/lakeWater';
import { CarState } from './CarPhysics';
import { BikeInput } from './BikePhysics';
import { PedestrianPose } from './Pedestrian';

/** A round obstacle (buoys, pedalos, sailboats, ...). */
export interface CircleObstacle {
  x: number;
  z: number;
  r: number;
}

/** An oriented 2D box obstacle (parked car, boat hull, ...). */
export interface OrientedBoxObstacle {
  x: number;
  z: number;
  fwdX: number;
  fwdZ: number;
  halfW: number;
  halfL: number;
}

/** Feet sit this far below the water surface while treading water (shoulders at the surface). */
export const SWIM_DEPTH = 1.38;
/** Water deeper than this (surface minus ground) means swimming instead of wading. */
const SWIM_START_DEPTH = 1.2;
const WADE_START_DEPTH = 0.3;

const WALK_SPEED = 1.7;
const RUN_SPEED = 5.6;
const BACK_SPEED = 1.1;
const SWIM_SPEED = 1.15;
const SWIM_SPRINT = 1.75;
/** Seconds of walking before the walker breaks into a run on their own. */
const RUN_AFTER = 1.6;
/** Above this the gait counts as running (HUD label, animation). */
const RUN_GAIT_SPEED = 2.8;

/**
 * On-foot controller. Tank-style keyboard steering like the vehicles (A/D turn, W/S forward
 * and back; walks first, then breaks into a run, Shift runs at once), follows terrain, the Halny pier, bridge decks and asphalt, slides
 * along building / tree / traffic colliders, and switches to wading and swimming in the lake.
 * Produces the shared CarState so the HUD, minimap and chase camera work unchanged.
 */
export class WalkerPhysics {
  public readonly state: CarState = {
    position: new THREE.Vector3(),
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
    gear: 'CHÓD',
    lateralG: 0,
    accelG: 0,
    inWater: false,
    isOnRoad: false,
    suspensionBounce: 0,
    bodySag: 0,
    groundNormal: new THREE.Vector3(0, 1, 0),
  };

  public pose: PedestrianPose = 'walk';
  public isRunning = false;
  /** Signed forward speed and yaw rate for the animation. */
  public moveSpeed = 0;
  public turnRate = 0;
  /** Set for one update when the walker goes from dry feet into swimming. */
  public enteredWater = false;

  private readonly radius = 0.32;
  private speed = 0;
  private yawVel = 0;
  private walkTime = 0;
  /** The walker's own height, so a deck counts only for one on it, not under it (getBridgeDeckHeight). */
  private level = 0;

  /** `levelY`: the height of what the walker steps out of (a deck it stands on, or the ground under one). */
  public reset(x: number, z: number, heading: number, t = 0, levelY?: number): void {
    const s = this.state;
    this.level = moverResetLevel(s.position, x, z, heading, levelY);
    s.position.set(x, 0, z);
    s.heading = heading;
    s.vx = s.vz = 0;
    s.speedKmh = 0;
    this.speed = 0;
    this.yawVel = 0;
    this.walkTime = 0;
    this.moveSpeed = 0;
    this.turnRate = 0;
    s.position.y = this.sampleSurface(x, z, t);
    this.pose = this.sampledPose;
    s.inWater = this.pose === 'swim';
    s.gear = this.gearLabel();
  }

  /** Pose found by the last sampleSurface() call. */
  public sampledPose: PedestrianPose = 'walk';

  /** Feet height at (x, z); the matching pose is left in `sampledPose`. */
  public sampleSurface(x: number, z: number, t: number): number {
    this.sampledPose = 'walk';
    if (isOnHalnyPier(x, z)) return getPierDeckHeight(x);
    const bridgeY = getBridgeDeckHeight(x, z, this.level);
    if (bridgeY !== null) return bridgeY;
    const ground = getTerrainHeight(x, z);
    // Jezioro Międzybrodzkie and the reservoir on Żar lie at their own levels (a still surface
    // 0.35 m under the nominal one, like the Jezioro Żywieckie plane)
    const still = waterBodyAt(x, z) !== 'zywieckie';
    const stillWater = still ? getWaterFloorY(x, z, 0.35) : -Infinity;
    if (still ? stillWater > -Infinity : signedLakeDistance(x, z) > 0) {
      const water = still ? stillWater : getWaterSurfaceY(x, z, t);
      const depth = water - ground;
      if (depth > SWIM_START_DEPTH) {
        this.sampledPose = 'swim';
        return water - SWIM_DEPTH;
      }
      if (depth > WADE_START_DEPTH) {
        this.sampledPose = 'wade';
        return ground;
      }
    }
    // Kerbs and kostka pavements stand proud of the terrain; asphalt has its own small lift
    const raised = getRaisedSurfaceLift(x, z);
    return ground + Math.max(raised, this.onPavement(x, z, t) ? ROAD_SURFACE_LIFT.secondary : 0);
  }

  private pavMemoX = NaN;
  private pavMemoZ = NaN;
  private pavMemoVal = false;
  private pavMemoT = -Infinity;

  private onPavement(x: number, z: number, t: number): boolean {
    // surfaceHeightAt is probed at the same point for both feet and several times per
    // frame; memoize the road scan by position, for a moment only: the road under a walker who
    // has just been put down here and stands still may not have streamed in yet
    if (x === this.pavMemoX && z === this.pavMemoZ && Math.abs(t - this.pavMemoT) < 0.5) return this.pavMemoVal;
    let res = false;
    if (isPointInPlaza(x, z) || isOnJunctionArea(x, z)) res = true;
    if (!res) {
      for (const r of ROADS) {
        if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) <= r.width * 0.5) { res = true; break; }
      }
    }
    if (!res) {
      for (const segs of getStreamedRoadSegments()) {
        for (const r of segs) {
          if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) <= r.width * 0.5) { res = true; break; }
        }
        if (res) break;
      }
    }
    this.pavMemoX = x;
    this.pavMemoZ = z;
    this.pavMemoVal = res;
    this.pavMemoT = t;
    return res;
  }

  private gearLabel(): string {
    if (this.pose === 'swim') return 'PŁYW';
    if (this.pose === 'wade') return 'BRÓD';
    return this.isRunning ? 'BIEG' : 'CHÓD';
  }

  public update(
    dt: number,
    input: BikeInput,
    colliders: ColliderBox[],
    circles: CircleObstacle[],
    t: number,
    orientedBoxes: OrientedBoxObstacle[] = []
  ): void {
    const s = this.state;
    const swimming = this.pose === 'swim';
    const wading = this.pose === 'wade';

    // Turning: quick on land, slower in water
    const turnMax = swimming ? 1.9 : 3.1;
    this.yawVel += (input.steer * turnMax - this.yawVel) * Math.min(1, dt * (swimming ? 5 : 14));
    s.heading += this.yawVel * dt;
    this.turnRate = this.yawVel;

    // Target speed: set off at a walk, break into a run after a moment (Shift runs at once)
    const onLand = !swimming && !wading;
    if (input.throttle > 0 && onLand) this.walkTime += dt;
    else this.walkTime = 0;
    const wantsRun = onLand && input.throttle > 0 && (Boolean(input.sprint) || this.walkTime > RUN_AFTER);
    let target = 0;
    if (input.throttle > 0) {
      target = swimming
        ? input.sprint ? SWIM_SPRINT : SWIM_SPEED
        : wantsRun ? RUN_SPEED : WALK_SPEED;
      if (wading) target *= 0.55;
    } else if (input.brake > 0) {
      target = swimming ? -0.5 : -BACK_SPEED;
    }
    // Starting to walk is brisk, building up to a run takes a couple of seconds, and stopping
    // slows through a walk rather than freezing on the spot
    const dv = target - this.speed;
    const speeding = Math.sign(dv) === Math.sign(this.speed || dv) && Math.abs(target) > Math.abs(this.speed);
    let accel: number;
    if (swimming) accel = 2.2;
    else if (speeding) accel = Math.abs(this.speed) < WALK_SPEED ? 5 : 2.4;
    else accel = Math.abs(this.speed) > WALK_SPEED ? 6.5 : 4.5;
    this.speed += Math.sign(dv) * Math.min(Math.abs(dv), accel * dt);
    this.isRunning = onLand && this.speed > RUN_GAIT_SPEED;

    const fwdX = -Math.sin(s.heading);
    const fwdZ = -Math.cos(s.heading);
    const prevX = s.position.x;
    const prevZ = s.position.z;
    s.position.x += fwdX * this.speed * dt;
    s.position.z += fwdZ * this.speed * dt;

    // Basin rectangle + the mountain road corridors
    clampToPlayableArea(s.position.x, s.position.z, s.position);

    this.resolveCollisions(colliders, circles, orientedBoxes);

    // Do not walk up walls: a step of more than ~0.9 m up (e.g. the side of the pier from the
    // beach) is refused unless swimming up to it
    this.level = s.position.y;
    let surfY = this.sampleSurface(s.position.x, s.position.z, t);
    if (!swimming && surfY - s.position.y > 0.9) {
      s.position.x = prevX;
      s.position.z = prevZ;
      this.speed = 0;
      surfY = this.sampleSurface(s.position.x, s.position.z, t);
    }
    const wasDry = this.pose !== 'swim';
    this.pose = this.sampledPose;
    this.enteredWater = wasDry && this.pose === 'swim';
    // Feet follow the ground closely; falling off the pier into the lake eases down
    const dy = surfY - s.position.y;
    const rate = dy < -0.6 ? 6 : this.pose === 'swim' ? 8 : 20;
    s.position.y += dy * Math.min(1, dt * rate);
    // Feet are never in the ground they walk on: a step up is taken at once (the view eases after
    // it, bodySag), only wading in or climbing out of deep water is gradual
    s.bodySag = 0;
    if (this.pose !== 'swim' && wasDry && dy > 0) {
      s.bodySag = surfY - s.position.y;
      s.position.y = surfY;
    }

    const moved = Math.hypot(s.position.x - prevX, s.position.z - prevZ) / Math.max(dt, 1e-4);
    s.vx = (s.position.x - prevX) / Math.max(dt, 1e-4);
    s.vz = (s.position.z - prevZ) / Math.max(dt, 1e-4);
    this.moveSpeed = Math.sign(this.speed) * Math.min(Math.abs(this.speed), moved + 0.05);
    s.forwardSpeed = this.moveSpeed;
    s.lateralSpeed = 0;
    s.speedKmh = Math.round(moved * 3.6);
    s.inWater = this.pose === 'swim';
    s.isReversing = this.speed < -0.1;
    s.isBraking = false;
    s.isDrifting = false;
    s.lateralG = 0;
    s.accelG = 0;
    s.isOnRoad = false;
    s.gear = this.gearLabel();
  }

  private resolveCollisions(
    colliders: ColliderBox[],
    circles: CircleObstacle[],
    orientedBoxes: OrientedBoxObstacle[]
  ): void {
    const p = this.state.position;
    const r = this.radius;
    for (let pass = 0; pass < 2; pass++) {
      for (const box of colliders) {
        if (box.disabled) continue;
        const cx = THREE.MathUtils.clamp(p.x, box.minX, box.maxX);
        const cz = THREE.MathUtils.clamp(p.z, box.minZ, box.maxZ);
        const dx = p.x - cx;
        const dz = p.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          p.x += (dx / d) * (r - d);
          p.z += (dz / d) * (r - d);
        } else {
          // Inside the box: leave by the nearest edge
          const l = p.x - box.minX;
          const rr = box.maxX - p.x;
          const t = p.z - box.minZ;
          const b = box.maxZ - p.z;
          const m = Math.min(l, rr, t, b);
          if (m === l) p.x = box.minX - r;
          else if (m === rr) p.x = box.maxX + r;
          else if (m === t) p.z = box.minZ - r;
          else p.z = box.maxZ + r;
        }
      }
      for (const obb of orientedBoxes) {
        const rx = p.x - obb.x;
        const rz = p.z - obb.z;
        const rightX = -obb.fwdZ;
        const rightZ = obb.fwdX;
        const localR = rx * rightX + rz * rightZ;
        const localF = rx * obb.fwdX + rz * obb.fwdZ;
        const clampedR = THREE.MathUtils.clamp(localR, -obb.halfW, obb.halfW);
        const clampedF = THREE.MathUtils.clamp(localF, -obb.halfL, obb.halfL);
        const dr = localR - clampedR;
        const df = localF - clampedF;
        const d2 = dr * dr + df * df;
        if (d2 >= r * r) continue;
        let pushR = 0;
        let pushF = 0;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          const pen = r - d;
          pushR = (dr / d) * pen;
          pushF = (df / d) * pen;
        } else {
          // Inside the oriented box: push out through the nearest face
          const penR = obb.halfW - Math.abs(localR);
          const penF = obb.halfL - Math.abs(localF);
          if (penR < penF) {
            pushR = (localR >= 0 ? 1 : -1) * (penR + r);
          } else {
            pushF = (localF >= 0 ? 1 : -1) * (penF + r);
          }
        }
        p.x += rightX * pushR + obb.fwdX * pushF;
        p.z += rightZ * pushR + obb.fwdZ * pushF;
      }
      for (const c of circles) {
        const dx = p.x - c.x;
        const dz = p.z - c.z;
        const min = c.r + r;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 1e-4;
        p.x += (dx / d) * (min - d);
        p.z += (dz / d) * (min - d);
      }
      for (const bar of BRIDGE_BARRIERS) {
        if (p.x < bar.minX || p.x > bar.maxX || p.z < bar.minZ || p.z > bar.maxZ) continue;
        const bdx = bar.bx - bar.ax;
        const bdz = bar.bz - bar.az;
        const lenSq = bdx * bdx + bdz * bdz || 1;
        const tt = THREE.MathUtils.clamp(((p.x - bar.ax) * bdx + (p.z - bar.az) * bdz) / lenSq, 0, 1);
        if (isBelowBarrier(bar, tt, p.y)) continue; // walking under the bridge
        const dx = p.x - (bar.ax + tt * bdx);
        const dz = p.z - (bar.az + tt * bdz);
        const min = r + bar.halfThick;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 1e-4;
        p.x += (dx / d) * (min - d);
        p.z += (dz / d) * (min - d);
      }
    }
  }
}
