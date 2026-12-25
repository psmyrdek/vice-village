import * as THREE from 'three';
import { LocalIrradiance, LIGHT_SPAN, lightOrigin } from './localIrradiance';
import { FEATURES } from '../debug/features';
import { type ColliderBox, getBridgeDeckHeight, getTerrainHeight, getTrailSurface, isPointInLake, isPointInFootballPitch } from './mapData';
import { clearanceAt, isOnExpressway } from './roadClearance';
import { isInSchoolGround } from './schoolGround';
import type { StreamScheduler } from './StreamScheduler';

// One footprint per building, even when its collision grid has dozens of cells.
// The centre cell owns the entry, so unloading its chunk releases it too.
interface Footprint { x: number; z: number; w: number; d: number; rot: number; doorX?: number; porchY?: number }
export const foundationShapes = new WeakMap<ColliderBox, Footprint>();

// Colliders approximate the stem, not the crown. Tie the shade dimensions to
// the same lifetime as the collider, including streamed and regenerated woods.
const crowns = new WeakMap<ColliderBox, { radius: number; height: number; base: number }>();
export function registerCrown(box: ColliderBox, radius: number, height: number, base: number): void {
  crowns.set(box, { radius, height, base });
}

/** Local X of the +Z entrance. Match the masonry piers and bays in FACADE_BODY. */
export function houseDoorX(w: number, archetype: string): number {
  const pitch = archetype === 'kostka' ? 4.2 : archetype === 'beskidzki' ? 3.9 : 3.8;
  const inner = w - 2 * THREE.MathUtils.clamp(w * 0.11, 0.75, 1.45);
  const bays = THREE.MathUtils.clamp(Math.floor(inner / pitch + 0.45), 1, 5);
  return bays % 2 ? 0 : inner / (2 * bays);
}

// Shared 128 m window. R is shade, G worn grass, B mown lawn, A planting soil.
// Keep the same texture through relocations and only publish a completed window.
const HALF = LIGHT_SPAN / 2;
const SCALE = 3;
const SIZE = HALF * 2 * SCALE;
const pixels = new Uint8Array(SIZE * SIZE * 4);
const texture = new THREE.DataTexture(pixels, SIZE, SIZE, THREE.RGBAFormat);
texture.minFilter = texture.magFilter = THREE.LinearFilter;
texture.needsUpdate = true;
const windowXZ = new THREE.Vector3(0, 0, 0);
export const shadeUniforms = { uContact: { value: texture }, uContactWindow: { value: windowXZ } };

// Ambient sky occlusion only. Direct shadows still follow the sun. A low,
// broad crown hides more sky than a high narrow one. Limit the footprint of
// merged LiDAR crowns and keep the exposed soil close to the stem.
function paintTree(data: Uint8Array, ox: number, oz: number, box: ColliderBox): void {
  const x = (box.minX + box.maxX) * 0.5 - ox;
  const z = (box.minZ + box.maxZ) * 0.5 - oz;
  if (Math.abs(x - HALF) > HALF + 7 || Math.abs(z - HALF) > HALF + 7) return;
  const crown = crowns.get(box);
  if (!crown) return;
  const { radius, height } = crown;
  const reach = THREE.MathUtils.clamp(1.05 * radius + 0.1 * height, 2, 7);
  const sky = 38 + 62 * THREE.MathUtils.smoothstep(radius / Math.max(1, height), 0.12, 0.52);
  const root = 0.58 + 0.52 * (box.maxX - box.minX);
  const invReach = 1 / (reach * reach), invRoot = 1 / (root * root);
  const left = Math.max(0, Math.floor((x - reach) * SCALE));
  const right = Math.min(SIZE, Math.ceil((x + reach) * SCALE));
  const bottom = Math.min(SIZE, Math.ceil((z + reach) * SCALE));
  for (let j = Math.max(0, Math.floor((z - reach) * SCALE)); j < bottom; j++) {
    const dz2 = ((j + 0.5) / SCALE - z) ** 2;
    for (let k = left; k < right; k++) {
      const d2 = ((k + 0.5) / SCALE - x) ** 2 + dz2;
      const canopy = 1 - d2 * invReach;
      if (canopy <= 0) continue;
      const at = (j * SIZE + k) * 4;
      const contact = Math.max(0, 1 - d2 * invRoot);
      data[at] = Math.max(data[at], sky * canopy * canopy + 118 * contact * contact);
      // The shared terrain mask buries this in snow and tapers grass here.
      if (contact > 0) data[at + 3] = Math.max(data[at + 3], 221 * contact);
    }
  }
}

// A worn strip in the grass, flush with the existing terrain. Only join a
// nearby street in front of this door. Crossing another building or a tree,
// a watercourse, tracks or a steep bank is worse than omitting a path.
function paintWalk(data: Uint8Array, ox: number, oz: number, b: Footprint, boxes: ColliderBox[]): void {
  if (b.doorX === undefined) return;
  const c = Math.cos(b.rot), s = Math.sin(b.rot);
  const x = b.x + b.doorX * c + b.d * 0.5 * s;
  const z = b.z - b.doorX * s + b.d * 0.5 * c;
  const { seg, gap } = clearanceAt(x + s * 2, z + c * 2, 32);
  if (!seg || seg.kind !== 'road' || gap > 27 || gap < -1) return;
  const dx = seg.x2 - seg.x1, dz = seg.z2 - seg.z1;
  const k = THREE.MathUtils.clamp(((x + s * 2 - seg.x1) * dx + (z + c * 2 - seg.z1) * dz)
    / Math.max(0.001, dx * dx + dz * dz), 0, 1);
  const vx = seg.x1 + k * dx - x, vz = seg.z1 + k * dz - z;
  const length = Math.hypot(vx, vz);
  if (vx * s + vz * c < Math.max(length * 0.28, 1.8)) return;
  if (getBridgeDeckHeight(x + vx, z + vz) !== null) return;
  const lead = Math.min(2, length * 0.45);
  const obstacles = boxes.filter(box => box.maxX >= Math.min(x, x + vx) - 3 && box.minX <= Math.max(x, x + vx) + 3
    && box.maxZ >= Math.min(z, z + vz) - 3 && box.minZ <= Math.max(z, z + vz) + 3);
  const steps = Math.ceil(length * SCALE);
  const points: number[] = [];
  let lastY = getTerrainHeight(x, z);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const turn = Math.max(0, t * length - lead) / (length - lead);
    const px = x + s * Math.min(lead, t * length) + turn * (vx - s * lead);
    const pz = z + c * Math.min(lead, t * length) + turn * (vz - c * lead);
    if (i % 3 === 0 || i === steps) {
      const y = getTerrainHeight(px, pz);
      if (Math.abs(y - lastY) > 0.38 || isPointInLake(px, pz) || getTrailSurface(px, pz)
        || isInSchoolGround(px, pz) || isPointInFootballPitch(px, pz) || isOnExpressway(px, pz, 1)) return;
      lastY = y;
      const nearest = clearanceAt(px, pz, 3);
      if (nearest.gap < 0.6 && nearest.seg && nearest.seg.kind !== 'road') return;
      if (i > 0) {
        for (const box of obstacles) {
          if (px > box.minX - 0.25 && px < box.maxX + 0.25 && pz > box.minZ - 0.25 && pz < box.maxZ + 0.25) return;
        }
      }
    }
    points.push((px - ox) * SCALE, (pz - oz) * SCALE);
  }
  for (let i = 0; i < points.length; i += 2) {
    const px = points[i], pz = points[i + 1];
    for (let j = Math.max(0, Math.floor(pz - 3)); j < Math.min(SIZE, pz + 3); j++) {
      for (let k = Math.max(0, Math.floor(px - 3)); k < Math.min(SIZE, px + 3); k++) {
        const d2 = (k + 0.5 - px) ** 2 + (j + 0.5 - pz) ** 2;
        const at = (j * SIZE + k) * 4 + 1;
        data[at] = Math.max(data[at], Math.min(255, 330 - 46 * d2));
      }
    }
  }
}

export class GroundShade {
  private light = new LocalIrradiance();
  private scratch = new Uint8Array(pixels.length);
  private x = Infinity;
  private z = Infinity;
  private revision = -1;
  private flags = -1;

  update(x: number, z: number, revision: number, scheduler: StreamScheduler, collect: () => ColliderBox[]): void {
    const flags = Number(FEATURES.trees) + 2 * Number(FEATURES.buildings)
      + 4 * Number(FEATURES.groundShade) + 8 * Number(FEATURES.bounce);
    const moved = Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) >= 12;
    if (!moved && this.revision === revision && this.flags === flags) return;
    if (flags !== this.flags || Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) > HALF) {
      windowXZ.z = 0;
      lightOrigin.z = 0;
    }
    this.flags = flags;
    this.revision = revision;
    this.x = Math.round(x);
    this.z = Math.round(z);
    if (!(flags & 3) || !(flags & 12)) {
      scheduler.cancel('ground-shade');
      return;
    }
    scheduler.add({
      id: 'ground-shade', kind: 'ground-shade', event: 'scenery',
      minX: x - 12, maxX: x + 12, minZ: z - 12, maxZ: z + 12,
      start: () => this.paint(collect()),
    });
  }

  private *paint(boxes: ColliderBox[]): Generator<void> {
    const data = this.scratch;
    if (FEATURES.groundShade) data.fill(0);
    if (FEATURES.bounce) this.light.begin();
    const ox = this.x - HALF, oz = this.z - HALF;
    for (let i = 0; i < boxes.length; i++) {
      if (i % 32 === 0) yield;
      const box = boxes[i];
      if (box.label === 'Drzewo') {
        if (!FEATURES.trees) continue;
        if (FEATURES.groundShade) paintTree(data, ox, oz, box);
        const t = crowns.get(box);
        if (FEATURES.bounce && t) {
          const x = (box.minX + box.maxX) * 0.5 - ox, z = (box.minZ + box.maxZ) * 0.5 - oz;
          if (Math.abs(x - HALF) < HALF + 11 && Math.abs(z - HALF) < HALF + 11)
            this.light.crown(x, z, t.radius, t.height, t.base);
        }
        continue;
      }
      if (!FEATURES.buildings) continue;
      const b = foundationShapes.get(box);
      if (!b) continue;
      const x = b.x - ox, z = b.z - oz;
      const w = b.w / 2 + 0.06, d = b.d / 2 + 0.06;
      const c = Math.cos(b.rot), s = Math.sin(b.rot);
      if (FEATURES.bounce && box.topY !== undefined &&
          Math.max(Math.abs(x - HALF), Math.abs(z - HALF)) < HALF + w + d + 16) {
        const base = getTerrainHeight(b.x, b.z);
        const height = THREE.MathUtils.clamp(box.topY - base, 1, 25);
        this.light.wall(x, z, w, d, c, s, base + height, height);
        if (b.doorX !== undefined && b.porchY !== undefined) {
          this.light.porch(x + b.doorX * c + b.d * 0.5 * s, z - b.doorX * s + b.d * 0.5 * c, b.porchY, b.rot);
        }
      }
      if (!FEATURES.groundShade) continue;
      const reach = 4.8;
      const garden = b.doorX !== undefined;
      const pad = garden ? 7 : reach;
      const rx = Math.abs(c) * w + Math.abs(s) * d + pad;
      const rz = Math.abs(s) * w + Math.abs(c) * d + pad;
      if (garden && Math.abs(x - HALF) < HALF + rx + 32 && Math.abs(z - HALF) < HALF + rz + 32) {
        yield;
        paintWalk(data, ox, oz, b, boxes);
      }
      const left = Math.max(0, Math.floor((x - rx) * SCALE));
      const right = Math.min(SIZE, Math.ceil((x + rx) * SCALE));
      const bottom = Math.min(SIZE, Math.ceil((z + rz) * SCALE));
      if (left >= right) continue;
      for (let j = Math.max(0, Math.floor((z - rz) * SCALE)); j < bottom; j++) {
        if (j % 32 === 0) yield;
        const dz = (j + 0.5) / SCALE - z;
        for (let k = left; k < right; k++) {
          const dx = (k + 0.5) / SCALE - x;
          const u = Math.max(0, Math.abs(dx * c - dz * s) - w);
          const v = Math.max(0, Math.abs(dx * s + dz * c) - d);
          const distance = Math.sqrt(u * u + v * v);
          const falloff = Math.max(0, 1 - distance / reach);
          const at = (j * SIZE + k) * 4;
          if (garden) {
            data[at + 2] = Math.max(data[at + 2], 255 * (1 - THREE.MathUtils.smoothstep(distance, 4, 7)));
            data[at + 3] = Math.max(data[at + 3], 255 * (1 - THREE.MathUtils.smoothstep(distance, 0.65, 1.25)));
          }
          const core = Math.max(0, 1 - distance / 1.2);
          const shade = 80 * falloff * falloff + 111 * core * core;
          data[at] = Math.max(data[at], shade);
        }
      }
    }
    if (FEATURES.bounce) this.light.publish(this.x, this.z);
    if (!FEATURES.groundShade) return;
    pixels.set(data);
    windowXZ.set(this.x, this.z, 1 / (2 * HALF));
    texture.needsUpdate = true;
  }
}
