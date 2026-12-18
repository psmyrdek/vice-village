import * as THREE from 'three';
import {
  type ColliderBox,
  getBridgeDeckHeight,
  getRaisedSurfaceLift,
  getTerrainHeight,
  getWaterFloorY,
  isPointInLake,
} from './mapData';
import { tagFeature } from '../debug/features';

export type BreakableKind = 'delineator' | 'sign' | 'townSign' | 'lamp';

export interface BreakableTuning {
  /** Minimum car speed (m/s) to knock the prop over instead of bouncing off. */
  breakSpeed: number;
  /** Fractional speed loss (0..1) the car feels on knockdown (never blocks driving). */
  breakDrag: number;
  /** Approximate visual height (m) used for pivot & ground settling. */
  height: number;
  /** Upward launch multiplier and horizontal carry factor. */
  carry: number;
  lift: number;
  /** Camera kick 0..1 on knockdown. */
  camKick: number;
  /** Hearing radius (m) for nearby villagers. */
  hearRadius: number;
}

export const BREAKABLE_TUNING: Record<BreakableKind, BreakableTuning> = {
  delineator: { breakSpeed: 0.8, breakDrag: 0.015, height: 0.92, carry: 0.95, lift: 2.6, camKick: 0, hearRadius: 0 },
  sign: { breakSpeed: 1.2, breakDrag: 0.05, height: 2.8, carry: 0.72, lift: 2.3, camKick: 0.14, hearRadius: 22 },
  townSign: { breakSpeed: 1.8, breakDrag: 0.09, height: 3.4, carry: 0.58, lift: 1.9, camKick: 0.24, hearRadius: 30 },
  lamp: { breakSpeed: 2.5, breakDrag: 0.13, height: 7.4, carry: 0.46, lift: 1.6, camKick: 0.34, hearRadius: 42 },
};

/** One contiguous slice of vertices (and optional index range) inside a static batched mesh. */
export interface VisualSlice {
  mesh: THREE.Mesh;
  /** First vertex index in the geometry's position attribute. */
  vStart: number;
  /** Number of vertices belonging to this prop. */
  vCount: number;
  /** Optional index range (for indexed geometries like town-sign-faces or street-signs). */
  iStart?: number;
  iCount?: number;
}

export interface BulbInstanceRef {
  mesh: THREE.InstancedMesh;
  index: number;
}

export interface BreakableRegistration {
  owner: string;
  kind: BreakableKind;
  x: number;
  y: number;
  z: number;
  colliders: ColliderBox[];
  slices: VisualSlice[];
  bulb?: BulbInstanceRef;
  onKnockDown?: () => void;
}

interface StoredProp extends BreakableRegistration {
  id: number;
  broken: boolean;
}

interface FallingProp {
  id: number;
  owner: string;
  kind: BreakableKind;
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Tilt axis (unit horizontal vector perpendicular to travel). */
  axisX: number;
  axisZ: number;
  /** Angle fallen around (axisX, 0, axisZ): 0 upright .. ~PI/2 flat on ground. */
  tilt: number;
  tiltVel: number;
  /** Spin around world Y as it tumbles. */
  spin: number;
  spinVel: number;
  height: number;
  age: number;
  settled: boolean;
  settledAge: number;
  bounces: number;
  splashed: boolean;
}

export interface KnockdownResult {
  id: number;
  kind: BreakableKind;
  x: number;
  y: number;
  z: number;
  tuning: BreakableTuning;
}

const CELL = 32;
const GRAVITY = 15.0;
const MAX_ACTIVE_FALLING = 24;
const SETTLED_LIFETIME = 11.0;
const SINK_DURATION = 1.4;
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

/**
 * Extracts a prop's vertex slice from a static batched mesh into a fresh local-space
 * BufferGeometry (pivoted at (ox, oy, oz)) and collapses the original vertices in place
 * so the static mesh stays frozen with zero matrix drift.
 */
function extractAndHideSlice(slice: VisualSlice, ox: number, oy: number, oz: number): THREE.BufferGeometry | null {
  const src = slice.mesh.geometry;
  const posAttr = src.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr || slice.vCount <= 0) return null;

  const { vStart, vCount } = slice;
  const geo = new THREE.BufferGeometry();

  // Copy position shifted to local origin (ox, oy, oz) and collapse original vertices to (0,0,0)
  const outPos = new Float32Array(vCount * 3);
  const srcPos = posAttr.array as Float32Array;
  for (let i = 0; i < vCount; i++) {
    const si = (vStart + i) * 3;
    const di = i * 3;
    outPos[di] = srcPos[si] - ox;
    outPos[di + 1] = srcPos[si + 1] - oy;
    outPos[di + 2] = srcPos[si + 2] - oz;
    srcPos[si] = 0;
    srcPos[si + 1] = 0;
    srcPos[si + 2] = 0;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  posAttr.addUpdateRange(vStart * 3, vCount * 3);
  posAttr.needsUpdate = true;

  // Copy all other vertex attributes (normal, uv, color, glowMask, etc.)
  for (const name of Object.keys(src.attributes)) {
    if (name === 'position') continue;
    const attr = src.getAttribute(name) as THREE.BufferAttribute;
    const itemSize = attr.itemSize;
    const arr = new Float32Array(vCount * itemSize);
    const srcArr = attr.array as ArrayLike<number>;
    const base = vStart * itemSize;
    for (let i = 0; i < vCount * itemSize; i++) arr[i] = srcArr[base + i];
    geo.setAttribute(name, new THREE.BufferAttribute(arr, itemSize, attr.normalized));
  }

  // Copy index range if indexed
  if (src.index && slice.iStart !== undefined && slice.iCount !== undefined && slice.iCount > 0) {
    const srcIdx = src.index.array;
    const outIdx = new Uint16Array(slice.iCount);
    for (let i = 0; i < slice.iCount; i++) {
      outIdx[i] = srcIdx[slice.iStart + i] - vStart;
    }
    geo.setIndex(new THREE.BufferAttribute(outIdx, 1));
  }

  geo.computeBoundingSphere();
  return geo;
}

/**
 * Playable breakable roadside props across the whole map (core + streamed chunks):
 * street lamps, D-6/D-15 road signs, street name posts, town entry/exit signs, and
 * U-1a delineators. Standing props live inside their static batched meshes (zero extra
 * draw calls); only knocked-down props spawn temporary dynamic falling meshes.
 */
class BreakablePropRegistry {
  public readonly group = new THREE.Group();
  private nextId = 1;
  private readonly props = new Map<number, StoredProp>();
  private readonly byOwner = new Map<string, number[]>();
  /** Spatial grid for pass-through props without blocking colliders (delineators). */
  private readonly delineatorGrid = new Map<string, StoredProp[]>();
  private readonly falling: FallingProp[] = [];
  private brokenCount = 0;
  private readonly qTilt = new THREE.Quaternion();
  private readonly qSpin = new THREE.Quaternion();
  private readonly axisVec = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  public onWaterSplash: ((x: number, z: number, scale: number) => void) | null = null;

  constructor() {
    this.group.name = 'breakable-props';
    tagFeature(this.group, 'breakables');
  }

  public register(reg: BreakableRegistration): number {
    const id = this.nextId++;
    const tuning = BREAKABLE_TUNING[reg.kind];
    const prop: StoredProp = { ...reg, id, broken: false };
    this.props.set(id, prop);

    let ownerList = this.byOwner.get(reg.owner);
    if (!ownerList) {
      ownerList = [];
      this.byOwner.set(reg.owner, ownerList);
    }
    ownerList.push(id);

    for (const c of reg.colliders) {
      c.breakableId = id;
      c.breakSpeed = tuning.breakSpeed;
      c.breakDrag = tuning.breakDrag;
      c.hitMaterial = 'metal';
    }

    if (reg.kind === 'delineator') {
      const k = `${Math.floor(reg.x / CELL)},${Math.floor(reg.z / CELL)}`;
      let cell = this.delineatorGrid.get(k);
      if (!cell) {
        cell = [];
        this.delineatorGrid.set(k, cell);
      }
      cell.push(prop);
    }

    return id;
  }

  public unregisterOwner(owner: string): void {
    const ids = this.byOwner.get(owner);
    if (ids) {
      for (const id of ids) {
        const p = this.props.get(id);
        if (p && p.kind === 'delineator') {
          const k = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
          const cell = this.delineatorGrid.get(k);
          if (cell) {
            const idx = cell.indexOf(p);
            if (idx >= 0) cell.splice(idx, 1);
            if (cell.length === 0) this.delineatorGrid.delete(k);
          }
        }
        this.props.delete(id);
      }
      this.byOwner.delete(owner);
    }

    // Dispose any active falling props whose materials belong to this unloaded owner
    for (let i = this.falling.length - 1; i >= 0; i--) {
      if (this.falling[i].owner === owner) {
        this.disposeFalling(i);
      }
    }
  }

  /**
   * Checks lightweight U-1a delineators against a moving car (2-sphere capsule).
   * Returns any newly knocked-down delineators.
   */
  public checkDelineators(
    x: number,
    z: number,
    fwdX: number,
    fwdZ: number,
    vx: number,
    vz: number,
    out: KnockdownResult[] = []
  ): KnockdownResult[] {
    const speed = Math.hypot(vx, vz);
    if (speed < BREAKABLE_TUNING.delineator.breakSpeed) return out;
    const hitR = 1.05;
    const hitR2 = hitR * hitR;
    const c0x = Math.floor((x - 3) / CELL);
    const c1x = Math.floor((x + 3) / CELL);
    const c0z = Math.floor((z - 3) / CELL);
    const c1z = Math.floor((z + 3) / CELL);
    const s1x = x + fwdX * 1.25;
    const s1z = z + fwdZ * 1.25;
    const s2x = x - fwdX * 1.25;
    const s2z = z - fwdZ * 1.25;

    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const cell = this.delineatorGrid.get(`${cx},${cz}`);
        if (!cell) continue;
        for (const p of cell) {
          if (p.broken) continue;
          const d1 = (p.x - s1x) ** 2 + (p.z - s1z) ** 2;
          const d2 = (p.x - s2x) ** 2 + (p.z - s2z) ** 2;
          if (d1 < hitR2 || d2 < hitR2) {
            const res = this.knockDown(p.id, vx, vz);
            if (res) out.push(res);
          }
        }
      }
    }
    return out;
  }

  public knockDown(id: number, carVx: number, carVz: number): KnockdownResult | null {
    const prop = this.props.get(id);
    if (!prop || prop.broken) return null;
    prop.broken = true;
    this.brokenCount++;

    for (const c of prop.colliders) c.disabled = true;
    prop.onKnockDown?.();

    if (prop.bulb) {
      prop.bulb.mesh.setMatrixAt(prop.bulb.index, ZERO_MATRIX);
      prop.bulb.mesh.instanceMatrix.needsUpdate = true;
    }

    const tuning = BREAKABLE_TUNING[prop.kind];
    const grp = new THREE.Group();
    grp.name = `falling-${prop.kind}-${id}`;
    grp.position.set(prop.x, prop.y, prop.z);

    const geometries: THREE.BufferGeometry[] = [];
    for (const slice of prop.slices) {
      const geo = extractAndHideSlice(slice, prop.x, prop.y, prop.z);
      if (!geo) continue;
      geometries.push(geo);
      const m = new THREE.Mesh(geo, slice.mesh.material);
      m.castShadow = slice.mesh.castShadow;
      m.receiveShadow = slice.mesh.receiveShadow;
      grp.add(m);
    }

    if (geometries.length > 0) {
      // Cap active falling props so performance stays bounded
      if (this.falling.length >= MAX_ACTIVE_FALLING) {
        let dropIdx = this.falling.findIndex((f) => f.settled);
        if (dropIdx < 0) dropIdx = 0;
        this.disposeFalling(dropIdx);
      }

      const speed = Math.hypot(carVx, carVz);
      const invSpeed = speed > 0.01 ? 1 / speed : 1;
      const dirX = speed > 0.01 ? carVx * invSpeed : 0;
      const dirZ = speed > 0.01 ? carVz * invSpeed : -1;
      const clampedSpeed = Math.min(speed, 38);
      // Slight lateral scatter so a row of posts fans out naturally
      const sideScatter = (Math.random() - 0.5) * 0.28;
      const launchSpeed = clampedSpeed * tuning.carry + 1.4;
      const vx = (dirX - dirZ * sideScatter) * launchSpeed;
      const vz = (dirZ + dirX * sideScatter) * launchSpeed;
      const vy = tuning.lift + Math.min(4.2, clampedSpeed * 0.14);

      // Horizontal axis perpendicular to travel: rotating positively around (dirZ, 0, -dirX)
      // tips +Y forward along (dirX, 0, dirZ)
      const axisX = dirZ;
      const axisZ = -dirX;
      const tiltVel = Math.min(9.5, 2.8 + clampedSpeed * 0.24) * (prop.kind === 'lamp' ? 0.65 : 1.0);
      const spinVel = (Math.random() - 0.5) * (prop.kind === 'lamp' ? 1.8 : 4.5);

      this.group.add(grp);
      this.falling.push({
        id,
        owner: prop.owner,
        kind: prop.kind,
        group: grp,
        geometries,
        x: prop.x,
        y: prop.y,
        z: prop.z,
        vx,
        vy,
        vz,
        axisX,
        axisZ,
        tilt: 0,
        tiltVel,
        spin: 0,
        spinVel,
        height: tuning.height,
        age: 0,
        settled: false,
        settledAge: 0,
        bounces: 0,
        splashed: false,
      });
    }

    return {
      id,
      kind: prop.kind,
      x: prop.x,
      y: prop.y,
      z: prop.z,
      tuning,
    };
  }

  public update(dt: number): void {
    if (this.falling.length === 0) return;
    const step = Math.min(dt, 0.05);
    const airDrag = Math.exp(-step * 0.45);

    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      f.age += step;

      if (!f.settled) {
        f.vx *= airDrag;
        f.vz *= airDrag;
        f.vy -= GRAVITY * step;
        f.x += f.vx * step;
        f.y += f.vy * step;
        f.z += f.vz * step;

        f.tilt += f.tiltVel * step;
        // Ease angular speed as it falls past horizontal
        if (f.tilt > Math.PI * 0.52) {
          f.tilt = Math.PI * 0.52;
          f.tiltVel *= -0.25;
        }
        f.spin += f.spinVel * step;

        // Ground / water floor at current position
        const inLake = isPointInLake(f.x, f.z);
        const bridgeY = getBridgeDeckHeight(f.x, f.z, f.y);
        const groundY =
          bridgeY !== null
            ? bridgeY
            : getTerrainHeight(f.x, f.z) + getRaisedSurfaceLift(f.x, f.z);
        const waterY = inLake ? getWaterFloorY(f.x, f.z, 0) : -Infinity;

        if (inLake && !f.splashed && f.y <= waterY + 0.15) {
          f.splashed = true;
          this.onWaterSplash?.(f.x, f.z, f.kind === 'lamp' ? 1.1 : 0.65);
          f.vx *= 0.35;
          f.vz *= 0.35;
          f.vy *= 0.25;
        }

        const floorY = groundY + 0.08;
        if (f.y <= floorY && f.vy <= 0) {
          f.y = floorY;
          if (f.bounces < 2 && Math.abs(f.vy) > 1.8) {
            f.vy = -f.vy * 0.28;
            f.vx *= 0.55;
            f.vz *= 0.55;
            f.spinVel *= 0.5;
            f.bounces++;
          } else {
            f.vy = 0;
            f.vx *= 0.4;
            f.vz *= 0.4;
            // Finish tipping flat onto the ground
            f.tilt = Math.min(Math.PI * 0.5, f.tilt + 5.5 * step);
            f.spinVel *= Math.exp(-step * 8);
            if (Math.hypot(f.vx, f.vz) < 0.25 && f.tilt >= Math.PI * 0.48) {
              f.settled = true;
              f.settledAge = 0;
            }
          }
        } else if (f.age > 6) {
          // Safety cap if flung down a cliff
          f.settled = true;
          f.settledAge = 0;
        }

        f.group.position.set(f.x, f.y, f.z);
        this.axisVec.set(f.axisX, 0, f.axisZ);
        this.qTilt.setFromAxisAngle(this.axisVec, f.tilt);
        this.qSpin.setFromAxisAngle(this.upVec, f.spin);
        f.group.quaternion.copy(this.qTilt).multiply(this.qSpin);
      } else {
        f.settledAge += step;
        if (f.settledAge > SETTLED_LIFETIME) {
          const sinkT = (f.settledAge - SETTLED_LIFETIME) / SINK_DURATION;
          if (sinkT >= 1) {
            this.disposeFalling(i);
            continue;
          }
          f.group.position.y = f.y - sinkT * 0.8;
          const s = 1 - sinkT * 0.85;
          f.group.scale.setScalar(s);
        }
      }
    }
  }

  private disposeFalling(index: number): void {
    const f = this.falling[index];
    this.group.remove(f.group);
    for (const g of f.geometries) g.dispose();
    this.falling.splice(index, 1);
  }

  public stats(x?: number, z?: number, radius = 80): {
    registered: number;
    broken: number;
    active: number;
    near: Array<{ id: number; kind: BreakableKind; x: number; z: number; broken: boolean; d: number }>;
  } {
    const near: Array<{ id: number; kind: BreakableKind; x: number; z: number; broken: boolean; d: number }> = [];
    if (x !== undefined && z !== undefined) {
      const r2 = radius * radius;
      for (const p of this.props.values()) {
        const d2 = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (d2 <= r2) {
          near.push({
            id: p.id,
            kind: p.kind,
            x: Math.round(p.x * 10) / 10,
            z: Math.round(p.z * 10) / 10,
            broken: p.broken,
            d: Math.round(Math.sqrt(d2) * 10) / 10,
          });
        }
      }
      near.sort((a, b) => a.d - b.d);
    }
    return {
      registered: this.props.size,
      broken: this.brokenCount,
      active: this.falling.length,
      near: near.slice(0, 30),
    };
  }
}

export const breakableProps = new BreakablePropRegistry();
