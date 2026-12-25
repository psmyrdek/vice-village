import * as THREE from 'three';

// One sample per metre around the rider, snapped to the same grid as the
// ground contact texture. The live texture never sees a partially built tile.
export const LIGHT_SPAN = 128;
const size = LIGHT_SPAN;
// A final 32 rows pack a 64 by 64 nearest-porch grid for twilight.
const cells = size * size;
const packed = new Uint16Array((cells + cells / 4) * 4);
export const localLightMap = new THREE.DataTexture(packed, size, size * 1.25, THREE.RGBAFormat, THREE.HalfFloatType);
localLightMap.name = 'valley-sky-visibility';
localLightMap.minFilter = localLightMap.magFilter = THREE.LinearFilter;
localLightMap.needsUpdate = true;
export const lightOrigin = new THREE.Vector3();

// R is accumulated sky obstruction, GB is the horizontal normal of nearby
// walls, A is the mean blocker height. Premultiply by obstruction before
// filtering so a lone building never blends towards sea level at its edges.
export class LocalIrradiance {
  private work = new Float32Array(packed.length);

  begin(): void {
    this.work.fill(0);
  }

  private add(i: number, weight: number, nx: number, nz: number, top: number): void {
    this.work[i] += weight;
    this.work[i + 1] += weight * nx;
    this.work[i + 2] += weight * nz;
    this.work[i + 3] += weight * top;
  }

  crown(x: number, z: number, radius: number, height: number, base: number): void {
    const reach = THREE.MathUtils.clamp(radius * 1.65 + height * 0.13, 2, 11);
    const strength = THREE.MathUtils.clamp(1.65 * radius / Math.max(height, 1), 0.14, 0.78);
    const endX = Math.min(size, Math.ceil(x + reach)), endZ = Math.min(size, Math.ceil(z + reach));
    for (let j = Math.max(0, Math.floor(z - reach)); j < endZ; j++) {
      for (let i = Math.max(0, Math.floor(x - reach)); i < endX; i++) {
        const f = 1 - ((i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2) / (reach * reach);
        if (f > 0) this.add((j * size + i) * 4, strength * f * f, 0, 0, base + height * 0.72);
      }
    }
  }

  wall(x: number, z: number, w: number, d: number, c: number, s: number, top: number, height: number): void {
    const reach = THREE.MathUtils.clamp(height * 1.8, 4, 16);
    const rx = Math.abs(c) * w + Math.abs(s) * d + reach;
    const rz = Math.abs(s) * w + Math.abs(c) * d + reach;
    const endX = Math.min(size, Math.ceil(x + rx)), endZ = Math.min(size, Math.ceil(z + rz));
    for (let j = Math.max(0, Math.floor(z - rz)); j < endZ; j++) {
      const dz = j + 0.5 - z;
      for (let i = Math.max(0, Math.floor(x - rx)); i < endX; i++) {
        const dx = i + 0.5 - x;
        const u = dx * c - dz * s, v = dx * s + dz * c;
        const du = Math.abs(u) - w, dv = Math.abs(v) - d;
        const a = Math.max(0, du), b = Math.max(0, dv);
        const dist = Math.sqrt(a * a + b * b);
        if (dist >= reach || Math.max(du, dv) < -1.5) continue;
        // Blend the two exposed faces at a corner. Only a sun-facing
        // surface can return a warm bounce, but either blocks skylight.
        const side = THREE.MathUtils.smoothstep(du - dv, -0.75, 0.75);
        const nu = Math.sign(u) * side, nv = Math.sign(v) * (1 - side);
        const extent = side * d + (1 - side) * w;
        const weight = (1 - dist / reach) ** 2 * extent / (extent + 0.45 * dist);
        this.add((j * size + i) * 4, weight, nu * c + nv * s, nv * c - nu * s, top);
      }
    }
  }

  // Store the doorway, not baked irradiance. The shader calculates the
  // vector to the lamp at the receiver's actual elevation, even on a slope.
  porch(x: number, z: number, y: number, rot: number): void {
    const n = size / 2;
    const c = Math.cos(rot), s = Math.sin(rot);
    for (let j = Math.max(0, Math.floor(z / 2) - 3); j <= Math.min(n - 1, Math.floor(z / 2) + 3); j++) {
      for (let i = Math.max(0, Math.floor(x / 2) - 3); i <= Math.min(n - 1, Math.floor(x / 2) + 3); i++) {
        const dx = i * 2 + 1, dz = j * 2 + 1;
        if ((dx - x) * s + (dz - z) * c < -1.5) continue;
        const at = (cells + j * n + i) * 4;
        if (this.work[at + 3] && (this.work[at] - dx) ** 2 + (this.work[at + 1] - dz) ** 2
            <= (x - dx) ** 2 + (z - dz) ** 2) continue;
        this.work[at] = x;
        this.work[at + 1] = z;
        this.work[at + 2] = y;
        this.work[at + 3] = 4 + Math.atan2(s, c);
      }
    }
  }

  publish(x: number, z: number): void {
    for (let i = 0; i < packed.length; i++) packed[i] = THREE.DataUtils.toHalfFloat(this.work[i]);
    localLightMap.needsUpdate = true;
    lightOrigin.set(x, z, 1 / size);
  }
}
