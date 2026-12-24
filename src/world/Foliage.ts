import * as THREE from 'three';

const SIZE = 512;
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

  // Light comes through the gaps between sprays. Each spray has a common
  // direction, alternating ranks of leaves and a brighter outer edge.
  for (let b = 0; b < 300; b++) {
    const x = n * random(), y = n * random();
    const angle = random() * Math.PI * 2;
    const ax = Math.cos(angle), ay = Math.sin(angle);
    const light = 0.39 + random() * 0.61;
    const spread = 19 + random() * 26;
    for (let j = 0; j < 32; j++) {
      const t = j / 32;
      const along = (t - 0.5) * spread;
      const across = (j % 2 ? 1 : -1) * (1 - t * t) * (2 + random() * 14);
      const u = Math.round(x + ax * along - ay * across);
      const v = Math.round(y + ay * along + ax * across);
      const r = 4 + random() * 3.5;
      const tilt = angle + Math.sign(across) * (0.4 + random() * 0.8);
      const c = Math.cos(tilt), s = Math.sin(tilt);
      const shade = Math.min(1, light * (0.54 + 0.34 * t + random() * 0.48));
      for (let i = -8; i <= 8; i++) {
        for (let k = -8; k <= 8; k++) {
          const h = i * c - k * s;
          const l = i * s + k * c;
          if (l * l + 3.2 * h * h > r * r) continue;
          const at = (((v + i) & (n - 1)) * n + ((u + k) & (n - 1))) * 4;
          // Tapered midrib and two planes catch slightly different light.
          const rib = Math.abs(h) < 0.52 && l < r * 0.7;
          const value = Math.min(1, shade * (rib ? 1.18 : h < 0 ? 0.76 : 1.03));
          data[at] = 255 * value;
          data[at + 1] = 232 * value;
          data[at + 2] = 51 + 149 * value;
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
    if (!data[back + 3]) {
      // Hidden texels still contribute colour to the lower mip levels.
      data[at] = 88;
      data[at + 1] = 88;
      data[at + 2] = 94;
      continue;
    }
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

/** Three overlapping skirts for small planted conifers. The origin and
 * the top and bottom match a centred cone. Only 18 side triangles. */
export function tieredConifer(radius: number, height: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  for (let tier = 0; tier < 3; tier++) {
    const base = (tier * 0.26 - 0.5) * height;
    const top = base + 0.48 * height;
    const rim = (i: number) => {
      const angle = (i % 6) * Math.PI / 3 + tier * 0.53;
      const r = radius * (1 - 0.26 * tier) * (i % 2 ? 0.88 : 1);
      pos.push(r * Math.cos(angle), base + (i % 2) * 0.035 * height, r * Math.sin(angle));
    };
    for (let i = 0; i < 6; i++) {
      rim(i);
      pos.push(0, top, 0);
      rim(i + 1);
      uv.push(i / 3, 0, (i + 0.5) / 3, 1, (i + 1) / 3, 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}
