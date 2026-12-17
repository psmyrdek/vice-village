import * as THREE from 'three';
import {
  BASIN_BRIDGES, HALNY_PIER, PIER_DECK_Y, clampToPlayableArea, pointToSegmentDistance,
  signedLakeDistance, waterBodyAt,
} from '../world/mapData';
import { LOWER_LAKE_LEVEL, signedLowerLakeDistance } from '../world/przegibekCorridor';
import { getWaterSurfaceY } from '../world/lakeWater';
import { CarInput, CarState } from './CarPhysics';
import { CircleObstacle } from './WalkerPhysics';

/** Hull sample points along the keel (metres ahead of the centre) kept in deep enough water. */
const HULL_POINTS = [2.3, 0.6, -1.0, -2.3];
/** Lake distance (m from the game shoreline) where the lakebed is ~0.5 m under the surface. */
const MIN_SHORE_DIST = 11;

// The Beskidzka deck is only about 2 m above the lower lake, before allowing
// for the slab and the seated driver. Keep the bow clear of both deck and piers.
const lowBridges = BASIN_BRIDGES.filter((b) => {
  if (b.kind !== 'road' || b.points.length < 2) return false;
  const a = b.points[0], end = b.points[b.points.length - 1];
  return signedLowerLakeDistance((a[0] + end[0]) / 2, (a[1] + end[1]) / 2) > 0;
});
function lowerClearance(x: number, z: number): number {
  let d = signedLowerLakeDistance(x, z);
  for (const b of lowBridges) {
    const a = b.points[0], end = b.points[b.points.length - 1];
    const gap = pointToSegmentDistance(x, z, a[0], a[1], end[0], end[1]) - b.width / 2;
    d = Math.min(d, gap - 1 + MIN_SHORE_DIST);
  }
  return d;
}

const MAX_SPEED = 17.5; // ~63 km/h
const MAX_REVERSE = 3.2;

/**
 * Small outboard runabout on the two lakes. Arcade hydrodynamics: thrust that fades with
 * speed, quadratic water drag, a keel that resists sideways motion (less once planing, so it
 * slides in hard turns), yaw from the outboard that works even at low speed, a planing hump
 * (bow up between ~15 and 35 km/h, then levels off), lean into turns, and bobbing on the
 * animated surface. Kept on the water by the lake's signed distance field and bumped off the
 * Halny pier and moored boats.
 */
export class BoatPhysics {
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
    gear: 'N',
    rpm: 900,
    lateralG: 0,
    accelG: 0,
    inWater: true,
    isOnRoad: false,
    suspensionBounce: 0,
    bodySag: 0,
    groundNormal: new THREE.Vector3(0, 1, 0),
  };

  /** Visual attitude (radians): bow-up pitch, roll into turns, and 0..1 planing amount. */
  public pitch = 0;
  public roll = 0;
  public planing = 0;
  /** Smoothed throttle 0..1 for the prop wash and engine note. */
  public throttle = 0;
  public yawRate = 0;

  private lower = false;
  private steer = 0;
  private prevForward = 0;
  private slamCooldown = 0;
  /** Set to a 0..1 strength for one update when the hull slaps the water or hits something. */
  public slam = 0;

  public reset(x: number, z: number, heading: number, t = 0): void {
    const s = this.state;
    this.lower = waterBodyAt(x, z) === 'miedzybrodzkie';
    s.position.set(x, this.lower ? LOWER_LAKE_LEVEL - 0.35 : getWaterSurfaceY(x, z, t), z);
    s.heading = heading;
    s.vx = s.vz = 0;
    s.forwardSpeed = s.lateralSpeed = 0;
    s.speedKmh = 0;
    this.pitch = this.roll = this.planing = this.throttle = this.yawRate = 0;
    this.steer = 0;
  }

  public update(dt: number, input: CarInput, obstacles: CircleObstacle[], t: number): number {
    const s = this.state;
    this.slamCooldown = Math.max(0, this.slamCooldown - dt);
    this.slam = 0;

    const fwdX = -Math.sin(s.heading);
    const fwdZ = -Math.cos(s.heading);
    const rightX = Math.cos(s.heading);
    const rightZ = -Math.sin(s.heading);
    let vF = s.vx * fwdX + s.vz * fwdZ;
    let vL = s.vx * rightX + s.vz * rightZ;
    const speed = Math.hypot(vF, vL);

    // Outboard: throttle forward, brake = reverse thrust
    const throttleTarget = input.throttle > 0 ? 1 : input.brake > 0 ? -0.6 : 0;
    this.throttle += (throttleTarget - this.throttle) * Math.min(1, dt * 3);
    if (this.throttle > 0) {
      vF += this.throttle * 6.2 * (1 - 0.55 * Math.max(0, vF) / MAX_SPEED) * dt;
    } else if (this.throttle < 0) {
      vF += this.throttle * (vF > 0.5 ? 6.5 : 3.2) * dt;
    }

    // Water drag: linear + quadratic; hull drag falls once it is up on the plane
    // (balanced so thrust and drag meet at MAX_SPEED: 6.2 * 0.45 = 0.06 * 17.5 + 0.0058 * 17.5^2)
    const hullDrag = THREE.MathUtils.lerp(0.24, 0.06, this.planing);
    vF -= vF * (hullDrag + 0.0058 * Math.abs(vF)) * dt;
    vF = THREE.MathUtils.clamp(vF, -MAX_REVERSE, MAX_SPEED);
    if (Math.abs(vF) < 0.03 && throttleTarget === 0) vF = 0;

    // Keel grip: strong when displacement-mode, looser on the plane (the stern slides out)
    const keel = THREE.MathUtils.lerp(3.4, 1.6, this.planing);
    vL -= vL * Math.min(1, keel * dt);

    // Steering: the outboard pivots, so thrust turns the boat even from rest
    this.steer += (input.steer - this.steer) * Math.min(1, dt * 4);
    s.steerAngle = this.steer * 0.5;
    const flow = Math.min(1, Math.abs(vF) / 6) + Math.max(0, this.throttle) * 0.35;
    const dir = vF < -0.2 ? -1 : 1;
    const highSpeedDamp = 1 - 0.35 * THREE.MathUtils.smoothstep(Math.abs(vF), 9, 17);
    const targetYaw = this.steer * 1.05 * Math.min(1, flow) * highSpeedDamp * dir;
    this.yawRate += (targetYaw - this.yawRate) * Math.min(1, dt * 2.4);
    s.heading += this.yawRate * dt;

    // Re-project the momentum onto the new heading: what does not follow becomes sideways slip
    const wvx = fwdX * vF + rightX * vL;
    const wvz = fwdZ * vF + rightZ * vL;
    const nFwdX = -Math.sin(s.heading);
    const nFwdZ = -Math.cos(s.heading);
    const nRightX = Math.cos(s.heading);
    const nRightZ = -Math.sin(s.heading);
    vF = wvx * nFwdX + wvz * nFwdZ;
    vL = wvx * nRightX + wvz * nRightZ;
    // Turning bleeds a little speed (the hull digs in)
    vF -= Math.abs(this.yawRate) * Math.abs(vF) * 0.08 * dt;

    s.vx = nFwdX * vF + nRightX * vL;
    s.vz = nFwdZ * vF + nRightZ * vL;
    s.position.x += s.vx * dt;
    s.position.z += s.vz * dt;
    clampToPlayableArea(s.position.x, s.position.z, s.position);

    let impact = this.keepOnWater(nFwdX, nFwdZ);
    impact = Math.max(impact, this.collidePierAndBoats(nFwdX, nFwdZ, obstacles));
    if (impact > 0.15 && this.slamCooldown <= 0) {
      this.slam = Math.min(1, impact);
      this.slamCooldown = 0.4;
    }

    // Attitude
    const sp = Math.hypot(s.vx, s.vz);
    const fwd = s.vx * nFwdX + s.vz * nFwdZ;
    const planeTarget = THREE.MathUtils.smoothstep(fwd, 6.5, 11);
    this.planing += (planeTarget - this.planing) * Math.min(1, dt * 1.4);
    const hump = THREE.MathUtils.smoothstep(fwd, 2.5, 6.5) * (1 - THREE.MathUtils.smoothstep(fwd, 8.5, 13));
    const accel = (fwd - this.prevForward) / Math.max(dt, 1e-3);
    this.prevForward = fwd;
    const targetPitch =
      0.17 * hump + 0.045 * this.planing + 0.03 * Math.max(0, this.throttle) * (1 - this.planing) +
      THREE.MathUtils.clamp(accel * 0.006, -0.04, 0.04);
    this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 2.2);
    // Lean into the turn (positive roll = left side down, matching a left turn's positive yaw)
    const targetRoll = THREE.MathUtils.clamp(this.yawRate * sp * 0.03, -0.24, 0.24);
    this.roll += (targetRoll - this.roll) * Math.min(1, dt * 3);

    // Float on the animated surface; ride up a little on the plane, chop at speed
    const water = this.lower ? LOWER_LAKE_LEVEL - 0.35 : getWaterSurfaceY(s.position.x, s.position.z, t);
    const chop =
      Math.sin(t * 2.3 + s.position.x * 0.3) * 0.035 * (1 - this.planing) +
      Math.sin(t * 9.0 + s.position.z * 0.5) * 0.02 * this.planing;
    s.position.y = water + 0.12 * this.planing + chop;
    s.suspensionBounce = chop;

    // Telemetry
    s.forwardSpeed = fwd;
    s.lateralSpeed = s.vx * nRightX + s.vz * nRightZ;
    s.speedKmh = Math.round(sp * 3.6);
    s.isReversing = fwd < -0.3;
    s.isBraking = this.throttle < -0.1 && fwd > 0.5;
    s.isDrifting = false;
    s.lateralG = s.lateralSpeed * 0.3 + this.yawRate * sp * 0.12;
    s.accelG = accel;
    s.inWater = true;
    s.rpm = 900 + Math.abs(this.throttle) * 3200 + Math.min(1, sp / MAX_SPEED) * 2600;
    s.gear = s.isReversing ? 'R' : sp < 0.5 && this.throttle < 0.05 ? 'N' : this.planing > 0.6 ? 'ŚLIZG' : 'D';
    return impact;
  }

  /** Pushes every hull point back out to deep water; returns impact 0..1. */
  private keepOnWater(fwdX: number, fwdZ: number): number {
    const s = this.state;
    const distance = this.lower ? lowerClearance : signedLakeDistance;
    let impact = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (const off of HULL_POINTS) {
        const px = s.position.x + fwdX * off;
        const pz = s.position.z + fwdZ * off;
        const d = distance(px, pz);
        if (d >= MIN_SHORE_DIST) continue;
        // Gradient of the distance field points out into the lake
        const e = 3;
        let gx = distance(px + e, pz) - distance(px - e, pz);
        let gz = distance(px, pz + e) - distance(px, pz - e);
        const gl = Math.hypot(gx, gz);
        if (gl < 1e-5) {
          // Flat field (deep inland): head back the way we came
          gx = -s.vx;
          gz = -s.vz;
          const vl = Math.hypot(gx, gz) || 1;
          gx /= vl;
          gz /= vl;
        } else {
          gx /= gl;
          gz /= gl;
        }
        const push = Math.min(MIN_SHORE_DIST - d, 1.5);
        s.position.x += gx * push;
        s.position.z += gz * push;
        const vn = s.vx * gx + s.vz * gz;
        if (vn < 0) {
          impact = Math.max(impact, Math.min(1, -vn / 9));
          // Grounding: kill the speed into the shore and scrub some of the rest
          s.vx -= 1.3 * vn * gx;
          s.vz -= 1.3 * vn * gz;
          s.vx *= 0.9;
          s.vz *= 0.9;
        }
      }
    }
    return impact;
  }

  private collidePierAndBoats(fwdX: number, fwdZ: number, obstacles: CircleObstacle[]): number {
    const s = this.state;
    const r = 1.0; // hull half-beam
    let impact = 0;
    const pMinX = HALNY_PIER.xStart;
    const pMaxX = HALNY_PIER.xEnd + 0.4;
    const pMinZ = HALNY_PIER.z - HALNY_PIER.halfWidth - 0.2;
    const pMaxZ = HALNY_PIER.z + HALNY_PIER.halfWidth + 0.2;
    for (const off of HULL_POINTS) {
      const px = s.position.x + fwdX * off;
      const pz = s.position.z + fwdZ * off;
      // Pier deck (only where it stands over water, PIER_DECK_Y)
      const cx = THREE.MathUtils.clamp(px, pMinX, pMaxX);
      const cz = THREE.MathUtils.clamp(pz, pMinZ, pMaxZ);
      let dx = px - cx;
      let dz = pz - cz;
      let d2 = dx * dx + dz * dz;
      if (d2 < r * r && PIER_DECK_Y < 2) {
        let nx: number;
        let nz: number;
        let depth: number;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          nx = dx / d;
          nz = dz / d;
          depth = r - d;
        } else {
          nx = 0;
          nz = pz < HALNY_PIER.z ? -1 : 1;
          depth = r + Math.min(pz - pMinZ, pMaxZ - pz);
        }
        impact = Math.max(impact, this.bounce(nx, nz, depth));
      }
      for (const o of obstacles) {
        dx = px - o.x;
        dz = pz - o.z;
        d2 = dx * dx + dz * dz;
        const min = r + o.r;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 1e-4;
        impact = Math.max(impact, this.bounce(dx / d, dz / d, min - d));
      }
    }
    return impact;
  }

  private bounce(nx: number, nz: number, depth: number): number {
    const s = this.state;
    s.position.x += nx * depth;
    s.position.z += nz * depth;
    const vn = s.vx * nx + s.vz * nz;
    if (vn >= 0) return 0;
    s.vx -= 1.4 * vn * nx;
    s.vz -= 1.4 * vn * nz;
    s.vx *= 0.85;
    s.vz *= 0.85;
    return Math.min(1, -vn / 8);
  }
}
