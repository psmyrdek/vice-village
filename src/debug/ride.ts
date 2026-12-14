import type { CarState } from '../vehicle/CarPhysics';
import { getWheelSurfaceY, isOnPavement } from '../world/mapData';

/** Shared by the browser debug API and the Node physics runner. */
export function rollingStart(s: CarState, speed: number): void {
  if (!Number.isFinite(speed) || speed < 0) throw new Error('Expected nonnegative speed in m/s');
  s.vx = -Math.sin(s.heading) * speed;
  s.vz = -Math.cos(s.heading) * speed;
  s.forwardSpeed = speed;
  s.speedKmh = Math.round(speed * 3.6);
}

export function rideSample(s: CarState, airborne: boolean) {
  const { x, y, z } = s.position;
  return {
    x, y, z, heading: s.heading, speed: s.forwardSpeed,
    road: s.isOnRoad, pavement: isOnPavement(x, z), water: s.inWater,
    airborne, gap: y - getWheelSurfaceY(x, z, s.isOnRoad, y),
  };
}
