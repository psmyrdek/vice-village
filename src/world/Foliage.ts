import * as THREE from 'three';

const SIZE = 256;
export const SOLID_UV = 0.5 / SIZE;
let canopy: THREE.DataTexture | undefined;

/**
 * One repeating spray of leaves for the existing crown meshes. UVs follow
 * each lobe, so gaps stay put as the viewer moves. Mipmaps close the fine
 * gaps at distance. Three uses the same alpha test in both shadow passes.
 */
export function foliageMap(): THREE.DataTexture {
  if (canopy) return canopy;
  const n = SIZE;
  const data = new Uint8Array(n * n * 4);
  let seed = 173;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

  // Overlapping branches, darker deep in the canopy and warm at the tips.
  // Store linear multipliers, leaving the species and instance tints intact.
  for (let b = 0; b < 230; b++) {
    const x = n * random(), y = n * random();
    const light = 0.22 + random() * 0.67;
    const spread = 8 + random() * 15;
    for (let j = 0; j < 32; j++) {
      const dx = (random() - 0.5) * spread * 1.65;
      const dy = (random() - 0.5) * spread;
      const u = Math.round(x + dx), v = Math.round(y + dy - Math.abs(dx) * 0.4);
      const r = 2 + random() * 3;
      const tilt = random() - 0.5;
      const shade = Math.min(1, light * (0.62 + random() * 0.65 + dy / spread * 0.45));
      for (let i = -4; i <= 4; i++) {
        for (let k = -5; k <= 5; k++) {
          const h = i - k * tilt;
          if (k * k + 2.8 * h * h > r * r) continue;
          const at = (((v + i) & (n - 1)) * n + ((u + k) & (n - 1))) * 4;
          data[at] = 255 * shade;
          data[at + 1] = 235 * shade;
          data[at + 2] = 65 + 165 * shade;
          data[at + 3] = 255;
        }
      }
    }
  }
  // A second, shaded layer closes most large holes. Pair opposite pixels
  // so filling a gap never changes the source for another gap.
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3]) continue;
    const back = data.length - at - 4;
    if (!data[back + 3]) continue;
    data[at] = data[back] * 0.46;
    data[at + 1] = data[back + 1] * 0.54;
    data[at + 2] = data[back + 2] * 0.62;
    data[at + 3] = 255;
  }
  // Trunks and fruit in the merged meshes point at this opaque texel.
  data.fill(255, 0, 4);
  canopy = new THREE.DataTexture(data, n, n);
  canopy.name = 'canopy-leaves';
  canopy.wrapS = canopy.wrapT = THREE.RepeatWrapping;
  canopy.magFilter = THREE.LinearFilter;
  canopy.minFilter = THREE.LinearMipmapLinearFilter;
  canopy.generateMipmaps = true;
  canopy.needsUpdate = true;
  return canopy;
}

/** Blend each flat facet into its lobe's smooth normal, preserving some relief. */
export function softenCrown(g: THREE.BufferGeometry, x: number, y: number, z: number): void {
  const pos = g.attributes.position, normals = g.attributes.normal;
  const radial = new THREE.Vector3(), face = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    radial.set(pos.getX(i) - x, pos.getY(i) - y, pos.getZ(i) - z).normalize();
    face.fromBufferAttribute(normals, i).lerp(radial, 0.84).normalize();
    normals.setXYZ(i, face.x, face.y, face.z);
  }
}
