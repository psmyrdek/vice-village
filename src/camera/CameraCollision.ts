import * as THREE from 'three';
import { ColliderBox } from '../world/mapData';

/** Camera clearance kept from the collider footprint; covers the 4% footprint inset and the
 *  widest roof eaves overhanging the walls (m). */
const CLEARANCE = 0.9;
/** How fast the camera reaches a wall it just discovered (1/s). Fast: it must never clip in. */
const PULL_RATE = 20;
/** How fast it drifts back to its normal distance once the wall is gone (1/s). */
const RELEASE_RATE = 5;
/** Close enough to the free position that the avoidance is considered over (m). */
const RELEASE_EPS = 0.25;
/** Contact points further apart than this belong to a different wall — snap instead of glide (m). */
const SNAP_DIST = 8;

/**
 * Keeps an exterior chase camera out of buildings. Each frame the segment from the moved
 * subject to the desired camera position is tested against every collider box that knows its
 * height (`topY`). When a wall stands between them the camera holds on to the wall's outer
 * face and slides along it — floating around the corner as the subject drives or walks on —
 * instead of peeking through the facade. Colliders without `topY` (cars, trees, fences…) are
 * ignored, so only buildings affect the view.
 */
export class ChaseCameraCollision {
  /** Smoothed point the camera currently holds on to while a wall blocks it. */
  private contact: THREE.Vector3 | null = null;
  private readonly out = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  /** Forgets the wall — after a teleport, a vehicle or camera-mode switch. */
  public reset(): void {
    this.contact = null;
  }

  /**
   * (px, py, pz) is the pivot the camera watches (the mover's position, at chest height);
   * (cx, cy, cz) is where the camera would sit with nothing in the way. Returns the adjusted
   * camera position when a building blocks the view, or null when the way is clear.
   */
  public apply(
    dt: number,
    px: number,
    py: number,
    pz: number,
    cx: number,
    cy: number,
    cz: number,
    colliders: ColliderBox[]
  ): THREE.Vector3 | null {
    const dx = cx - px;
    const dy = cy - py;
    const dz = cz - pz;

    // Nearest wall face the pivot→camera segment enters below the building's top.
    let bestT = Infinity;
    let hitX = 0;
    let hitY = 0;
    let hitZ = 0;
    for (const c of colliders) {
      const top = c.topY;
      if (top === undefined) continue;
      const minX = c.minX - CLEARANCE;
      const maxX = c.maxX + CLEARANCE;
      const minZ = c.minZ - CLEARANCE;
      const maxZ = c.maxZ + CLEARANCE;
      // 2D slab entry distance along the segment (clamped to its span)
      let t0 = 0;
      let t1 = 1;
      if (Math.abs(dx) < 1e-9) {
        if (px <= minX || px >= maxX) continue;
      } else {
        let ta = (minX - px) / dx;
        let tb = (maxX - px) / dx;
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta);
        t1 = Math.min(t1, tb);
        if (t0 > t1) continue;
      }
      if (Math.abs(dz) < 1e-9) {
        if (pz <= minZ || pz >= maxZ) continue;
      } else {
        let ta = (minZ - pz) / dz;
        let tb = (maxZ - pz) / dz;
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta);
        t1 = Math.min(t1, tb);
        if (t0 > t1) continue;
      }
      // Crossing over the roof is a clear view; going through the wall is not.
      if (py + dy * t0 >= top) continue;
      if (t0 < bestT) {
        bestT = t0;
        hitX = px + dx * t0;
        hitY = py + dy * t0;
        hitZ = pz + dz * t0;
      }
    }

    if (bestT <= 1) {
      // Slide along the wall as the subject moves; snap only when the contact jumps to
      // another building entirely (a new wall appearing beside the corner).
      if (!this.contact) {
        this.contact = new THREE.Vector3(hitX, hitY, hitZ);
      } else if (this.contact.distanceToSquared(this.tmp.set(hitX, hitY, hitZ)) > SNAP_DIST * SNAP_DIST) {
        this.contact.set(hitX, hitY, hitZ);
      } else {
        this.contact.lerp(this.tmp.set(hitX, hitY, hitZ), 1 - Math.exp(-dt * PULL_RATE));
      }
      this.out.copy(this.contact);
      // The glide toward a corner can cut inside the clearance band — pop back onto the face.
      this.pushOutside(this.out, colliders);
      return this.out;
    }

    if (!this.contact) return null;
    // Wall gone: ease back out to the free camera position.
    const alpha = 1 - Math.exp(-dt * RELEASE_RATE);
    this.contact.lerp(this.out.set(cx, cy, cz), alpha);
    if (this.contact.distanceToSquared(this.out) < RELEASE_EPS * RELEASE_EPS) {
      this.contact = null;
      return null;
    }
    this.pushOutside(this.contact, colliders);
    return this.out.copy(this.contact);
  }

  /** Pushes a point that ended up inside a building's clearance band back onto its nearest face. */
  private pushOutside(pos: THREE.Vector3, colliders: ColliderBox[]): void {
    for (let pass = 0; pass < 2; pass++) {
      for (const c of colliders) {
        const top = c.topY;
        if (top === undefined || pos.y >= top) continue;
        const minX = c.minX - CLEARANCE;
        const maxX = c.maxX + CLEARANCE;
        const minZ = c.minZ - CLEARANCE;
        const maxZ = c.maxZ + CLEARANCE;
        if (pos.x <= minX || pos.x >= maxX || pos.z <= minZ || pos.z >= maxZ) continue;
        const left = pos.x - minX;
        const right = maxX - pos.x;
        const near = pos.z - minZ;
        const far = maxZ - pos.z;
        const least = Math.min(left, right, near, far);
        if (least === left) pos.x = minX;
        else if (least === right) pos.x = maxX;
        else if (least === near) pos.z = minZ;
        else pos.z = maxZ;
      }
    }
  }
}
