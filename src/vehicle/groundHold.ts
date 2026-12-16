import * as THREE from 'three';
import {
  ROADS,
  ROAD_SURFACE_LIFT,
  type RoadSegment,
  getStreamedRoadSegments,
  getStreamedRoadsRevision,
  isOnJunctionArea,
  isPointInPlaza,
  pointToSegmentDistance,
} from '../world/mapData';

/**
 * The one rule every land vehicle the player rides stands by: whatever eased its height, tilt and
 * springs this frame, no tyre ends up below the ground under it. Easing may leave a wheel above
 * the ground for a moment, never in it.
 */

/** Where a tyre touches the ground, in the vehicle's frame: metres ahead of the root and to its right. */
export type Contact = readonly [ahead: number, right: number];

const UP = new THREE.Vector3(0, 1, 0);
const tilt = new THREE.Quaternion();
const yaw = new THREE.Quaternion();
const q = new THREE.Quaternion();
const p = new THREE.Vector3();

/** How far the ground is above each contact of the pose (m, negative: the tyre is in the air). */
function depths(contacts: readonly Contact[], position: THREE.Vector3, normal: THREE.Vector3, heading: number, groundAt: (x: number, z: number) => number, out: number[]): void {
  // As the models are drawn (setSlopeAlignedRotation): turned to the heading, then tilted
  q.copy(tilt.setFromUnitVectors(UP, normal)).multiply(yaw.setFromAxisAngle(UP, heading));
  contacts.forEach(([ahead, right], i) => {
    p.set(right, 0, -ahead).applyQuaternion(q).add(position);
    out[i] = groundAt(p.x, p.z) - p.y;
  });
}

const deep: number[] = [];

/** How deep the deepest tyre is in the ground (m, 0 or less: none is). For the checks. */
export function deepestContact(contacts: readonly Contact[], position: THREE.Vector3, normal: THREE.Vector3, heading: number, groundAt: (x: number, z: number) => number): number {
  const out: number[] = [];
  depths(contacts, position, normal, heading, groundAt, out);
  return Math.max(...out);
}

/**
 * Raises `position` and turns `normal` until no contact is below `groundAt`. An axle that is in
 * the ground is lifted on its own, the other one keeps its height; what a twisted ground leaves
 * after that lifts the whole vehicle. Returns the metres the root went up.
 */
export function holdAboveGround(contacts: readonly Contact[], position: THREE.Vector3, normal: THREE.Vector3, heading: number, groundAt: (x: number, z: number) => number): number {
  const y = position.y;
  depths(contacts, position, normal, heading, groundAt, deep);
  let front = 0;
  let rear = 0;
  let af = 0;
  let ar = 0;
  contacts.forEach(([ahead], i) => {
    if (ahead >= 0) {
      front = Math.max(front, deep[i]);
      af = ahead;
    } else {
      rear = Math.max(rear, deep[i]);
      ar = -ahead;
    }
  });
  if (front <= 0 && rear <= 0) return 0;
  if (af > 0 && ar > 0) {
    const turn = (front - rear) / (af + ar);
    position.y += rear + turn * ar;
    const fwdX = -Math.sin(heading);
    const fwdZ = -Math.cos(heading);
    normal.set(normal.x / normal.y - fwdX * turn, 1, normal.z / normal.y - fwdZ * turn).normalize();
    depths(contacts, position, normal, heading, groundAt, deep);
  }
  position.y += Math.max(0, ...deep.slice(0, contacts.length));
  return position.y - y;
}

/**
 * Whether a tyre is on asphalt. Every wheel asks for itself: with one answer for the whole
 * vehicle, the wheels still on the road sank by the asphalt's height as its middle left it.
 */
export class AsphaltProbe {
  private x = Infinity;
  private z = Infinity;
  private revision = -1;
  private near: RoadSegment[] = [];
  private static readonly REACH = 8;

  /** Height the road surface adds to the terrain at (x, z). */
  public lift(x: number, z: number): number {
    if (isPointInPlaza(x, z) || isOnJunctionArea(x, z)) return ROAD_SURFACE_LIFT.secondary;
    const revision = getStreamedRoadsRevision();
    if (revision !== this.revision || Math.hypot(x - this.x, z - this.z) > AsphaltProbe.REACH) this.gather(x, z, revision);
    for (const r of this.near) {
      if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) <= r.width * 0.5) return ROAD_SURFACE_LIFT.secondary;
    }
    return 0;
  }

  private gather(x: number, z: number, revision: number): void {
    this.x = x;
    this.z = z;
    this.revision = revision;
    this.near = [];
    const add = (segments: RoadSegment[]): void => {
      for (const r of segments) {
        const reach = r.width * 0.5 + AsphaltProbe.REACH;
        if (x < Math.min(r.x1, r.x2) - reach || x > Math.max(r.x1, r.x2) + reach || z < Math.min(r.z1, r.z2) - reach || z > Math.max(r.z1, r.z2) + reach) continue;
        this.near.push(r);
      }
    };
    add(ROADS);
    for (const segments of getStreamedRoadSegments()) add(segments);
  }
}
