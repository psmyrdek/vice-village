import * as THREE from 'three';
import { FEATURES } from '../debug/features';
import type { ColliderBox } from './mapData';
import type { StreamScheduler } from './StreamScheduler';

// One footprint per building, even when its collision grid has dozens of cells.
// The centre cell owns the entry, so unloading its chunk releases it too.
interface Footprint { x: number; z: number; w: number; d: number; rot: number }
export const foundationShapes = new WeakMap<ColliderBox, Footprint>();

// A world-aligned 128 m window, one byte per texel. Keep the same texture
// through relocations and only publish a completed window, never a partial one.
const HALF = 64;
const SCALE = 3;
const SIZE = HALF * 2 * SCALE;
const pixels = new Uint8Array(SIZE * SIZE);
const texture = new THREE.DataTexture(pixels, SIZE, SIZE, THREE.RedFormat);
texture.minFilter = texture.magFilter = THREE.LinearFilter;
texture.needsUpdate = true;
const windowXZ = new THREE.Vector3(0, 0, 0);
export const shadeUniforms = { uContact: { value: texture }, uContactWindow: { value: windowXZ } };

export class GroundShade {
  private scratch = new Uint8Array(pixels.length);
  private x = Infinity;
  private z = Infinity;
  private revision = -1;
  private flags = -1;

  update(x: number, z: number, revision: number, scheduler: StreamScheduler, collect: () => ColliderBox[]): void {
    const flags = FEATURES.groundShade ? Number(FEATURES.trees) + 2 * Number(FEATURES.buildings) : 0;
    const moved = Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) >= 12;
    if (!moved && this.revision === revision && this.flags === flags) return;
    if (flags !== this.flags || Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) > HALF) windowXZ.z = 0;
    this.flags = flags;
    this.revision = revision;
    this.x = Math.round(x);
    this.z = Math.round(z);
    if (!flags) {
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
    data.fill(0);
    const ox = this.x - HALF, oz = this.z - HALF;
    for (let i = 0; i < boxes.length; i++) {
      if (i % 32 === 0) yield;
      const box = boxes[i];
      const tree = box.label === 'Drzewo';
      if (tree ? !FEATURES.trees : !FEATURES.buildings) continue;
      const b = tree ? undefined : foundationShapes.get(box);
      if (!tree && !b) continue;
      const x = (b ? b.x : (box.minX + box.maxX) / 2) - ox;
      const z = (b ? b.z : (box.minZ + box.maxZ) / 2) - oz;
      const w = b ? b.w / 2 + 0.06 : 0, d = b ? b.d / 2 + 0.06 : 0;
      const c = b ? Math.cos(b.rot) : 1, s = b ? Math.sin(b.rot) : 0;
      const reach = b ? 2.2 : 1.4 + (box.maxX - box.minX) * 1.55;
      const rx = Math.abs(c) * w + Math.abs(s) * d + reach;
      const rz = Math.abs(s) * w + Math.abs(c) * d + reach;
      const left = Math.max(0, Math.floor((x - rx) * SCALE));
      const right = Math.min(SIZE, Math.ceil((x + rx) * SCALE));
      const bottom = Math.min(SIZE, Math.ceil((z + rz) * SCALE));
      if (left >= right) continue;
      for (let j = Math.max(0, Math.floor((z - rz) * SCALE)); j < bottom; j++) {
        if (b && j % 32 === 0) yield;
        const dz = (j + 0.5) / SCALE - z;
        for (let k = left; k < right; k++) {
          const dx = (k + 0.5) / SCALE - x;
          const u = Math.max(0, Math.abs(dx * c - dz * s) - w);
          const v = Math.max(0, Math.abs(dx * s + dz * c) - d);
          const falloff = Math.max(0, 1 - Math.sqrt(u * u + v * v) / reach);
          const at = j * SIZE + k;
          data[at] = Math.max(data[at], (tree ? 134 : 168) * falloff * falloff);
        }
      }
    }
    pixels.set(data);
    windowXZ.set(this.x, this.z, 1 / (2 * HALF));
    texture.needsUpdate = true;
  }
}
