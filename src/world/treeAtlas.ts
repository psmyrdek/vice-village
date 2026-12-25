import * as THREE from 'three';
import { foliageMap, SOLID_UV } from './Foliage';

let atlas: THREE.DataTexture | undefined;

// Keep the standard material and its matching alpha-tested shadow caster.
// Left half: repeating crown. Right: branching leaf spray above furrowed bark.
// Independent of the original map used for flowering shrubs and grass.
export function treeAtlas(): THREE.DataTexture {
  if (atlas) return atlas;
  const src = foliageMap().image.data;
  const source = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
  const data = new Uint8Array(1024 * 512 * 4);
  let seed = 752;
  const random = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
  for (let y = 0; y < 512; y++) {
    data.set(source.subarray(y * 2048, (y + 1) * 2048), y * 4096);
    for (let x = 0; x < 512; x++) {
      // A dense strip for a conifer's inner branches. Close gaps towards
      // the tip where all sectors converge, leaving an irregular skirt.
      const leaf = (y * 1024 + x) * 4;
      if (y < 192 && !data[leaf + 3] && y > 45 + 23 * Math.sin(x * 0.21)) {
        data[leaf + 3] = 255;
      }
      const i = (1024 * y + x + 512) * 4;
      if (y < 256) {
        // Keep a green margin in the filtered mip levels.
        data[i] = 128; data[i + 1] = 122; data[i + 2] = 86;
      } else {
        const u = x + 3 * Math.sin(y * 0.079 + x * 0.08) + 4 * Math.sin(y * 0.025 + x * 0.21);
        const ridge = Math.sin(u * 0.49) + 0.53 * Math.sin(u * 1.21) + 0.42 * Math.sin(u * 0.23 + y * 0.13);
        const bark = Math.min(255, 166 + 48 * ridge + 46 * random() - (ridge < -0.75 ? 44 : 0));
        data[i] = data[i + 1] = data[i + 2] = bark;
        data[i + 3] = 255;
      }
    }
  }
  // Stagger the shoots and pair leaves along each twig, with a bright fold.
  for (let j = 0; j < 91; j++) {
    const a = j * 2.4;
    const r = Math.sqrt((j + 1) / 91);
    const dx = Math.cos(a) * r * 223, dy = Math.sin(a) * r * 100;
    const light = 0.37 + 0.59 * random() + 0.07 * dy / 100;
    for (let k = 0; k < 75; k++) {
      const t = k / 75;
      const x = Math.round(256 + dx * t), y = Math.round(128 + dy * t + 11 * Math.sin(t * Math.PI));
      const i = (1024 * y + x + 512) * 4;
      if (data[i + 3] === 0) data.set([68, 61, 43, 255], i);
      if (k % 3 || k < 9) continue;
      const side = k % 2 ? 1 : -1;
      const angle = Math.atan2(dy, dx) + side * (0.5 + random());
      const c = Math.cos(angle), s = Math.sin(angle);
      const length = 7 + random() * 7;
      const value = light * (0.64 + random() * 0.56);
      for (let v = -17; v <= 17; v++) for (let u = -22; u <= 22; u++) {
        const l = ((u * c + v * s) / length) - 0.36, w = (v * c - u * s) / (length * 0.46);
        if (l * l + w * w > 1 || y + v < 5 || y + v > 250) continue;
        const at = ((y + v) * 1024 + x + u + 512) * 4;
        const shade = Math.min(1, value * (w < 0 ? 0.75 : 1.03));
        data[at] = 255 * shade;
        data[at + 1] = 244 * shade;
        data[at + 2] = 30 + 151 * shade;
        data[at + 3] = 255;
      }
    }
  }
  // Reserve the corner for fruit and branch wood, with a filtering gutter.
  for (let y = 506; y < 512; y++) data.fill(255, (y * 1024 + 1018) * 4, (y + 1) * 4096);
  atlas = new THREE.DataTexture(data, 1024, 512);
  atlas.name = 'tree-bark-and-leaves';
  atlas.magFilter = THREE.LinearFilter;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.generateMipmaps = true;
  atlas.needsUpdate = true;
  return atlas;
}

// Flat (unindexed) triangles can project onto their dominant plane independently.
// Avoid stretching the whole texture around the poles of an icosphere.
export function mapTreePart(g: THREE.BufferGeometry, kind: 'trunk' | 'spruce' | 'broad'): void {
  const { position: p, uv } = g.attributes;
  if (kind === 'trunk') {
    // Preserve the cylinder seam. Trail trunks can also be indexed.
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.51 + 0.47 * uv.getX(i), 0.52 + 0.46 * uv.getY(i));
    return;
  }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    if (uv.getX(i) === SOLID_UV && uv.getY(i) === SOLID_UV) {
      for (let j = i; j < i + 3; j++) uv.setXY(j, 1, 1);
      continue;
    }
    if (kind === 'spruce') {
      // Each segment gets its own section of the dense strip. The shared
      // apex stays opaque. No thin slivers of sky up the middle of a fir.
      const base = Math.min(p.getY(i), p.getY(i + 1), p.getY(i + 2));
      const height = Math.max(p.getY(i), p.getY(i + 1), p.getY(i + 2)) - base;
      const start = 0.02 + (i % 7) * 0.045;
      for (let j = i; j < i + 3; j++) {
        const t = (p.getY(j) - base) / Math.max(0.01, height);
        uv.setXY(j, start + (j - i) * 0.075, 0.018 + t * 0.32);
      }
      continue;
    }
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1).sub(a);
    c.fromBufferAttribute(p, i + 2).sub(a);
    const scale = 0.46 / Math.max(1.1, b.length(), c.length(), b.distanceTo(c));
    b.cross(c);
    const top = Math.abs(b.y) > Math.max(Math.abs(b.x), Math.abs(b.z));
    const side = !top && Math.abs(b.x) > Math.abs(b.z);
    const x = side ? 'z' : 'x', y = top ? 'z' : 'y';
    for (let j = i; j < i + 3; j++) {
      c.fromBufferAttribute(p, j).sub(a);
      uv.setXY(j, 0.25 + 0.5 * c[x] * scale, 0.5 + c[y] * scale);
    }
  }
}

// Place sprays on the actual outer vertices of each lobe. Tilt cards away
// from the centre so neighbouring sprays overlap in depth as the rider moves.
export function leafSprays(lobes: THREE.BufferGeometry[], spruce: boolean): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], colors: number[] = [], normals: number[] = [];
  const up = new THREE.Vector3(0, 1, 0), center = new THREE.Vector3(), size = new THREE.Vector3();
  const tip = new THREE.Vector3(), tangent = new THREE.Vector3(), rise = new THREE.Vector3();
  const vertex = new THREE.Vector3(), axis = new THREE.Vector3(), normal = new THREE.Vector3();
  const corners = [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]];
  for (let k = 0; k < lobes.length; k++) {
    const lobe = lobes[k];
    lobe.computeBoundingBox();
    lobe.boundingBox!.getCenter(center);
    lobe.boundingBox!.getSize(size);
    const {position, color} = lobe.attributes;
    const count = spruce ? 7 : Math.max(5, Math.round(44 / lobes.length));
    for (let i = 0; i < count; i++) {
      const angle = k * 1.63 + i * 2.4;
      const elevation = spruce ? -0.23 : 2.4 * (i + 0.5) / count - 1.2;
      axis.set(Math.cos(angle), elevation, Math.sin(angle)).normalize();
      let best = -Infinity, index = 0;
      for (let j = 0; j < position.count; j++) {
        vertex.fromBufferAttribute(position, j).sub(center).divide(size);
        const score = axis.dot(vertex);
        if (score > best) { best = score; index = j; }
      }
      tip.fromBufferAttribute(position, index).lerp(center, spruce ? 0.25 : 0.29);
      // Spread neighbouring sprays even when they share a support vertex.
      vertex.copy(axis).multiply(size).multiplyScalar(0.39).add(center);
      if (!spruce) tip.lerp(vertex, 0.44);
      else if (i % 2) tip.lerp(center, 0.4);
      tangent.crossVectors(up, axis).normalize();
      rise.crossVectors(axis, tangent);
      tangent.addScaledVector(axis, i % 2 ? 0.94 : -0.94).normalize();
      const width = Math.min(2.25, (size.x + size.z) * (spruce ? 0.17 : 0.18));
      for (const [u, v] of corners) {
        vertex.copy(tip).addScaledVector(tangent, u * width)
          .addScaledVector(rise, v * Math.min(size.y * 0.285, width * (spruce ? 0.85 : 0.72)));
        // Keep the original measured bounds, including low-hanging willow tips.
        vertex.clamp(lobe.boundingBox!.min, lobe.boundingBox!.max);
        normal.copy(axis).addScaledVector(tangent, u * 0.51).addScaledVector(rise, v * 0.65).normalize();
        const light = 1.06 + v * 0.27;
        pos.push(vertex.x, vertex.y, vertex.z);
        normals.push(normal.x, normal.y, normal.z);
        colors.push(color.getX(index) * light, color.getY(index) * light, color.getZ(index) * light);
        uv.push(0.75 + 0.249 * u, 0.25 + 0.248 * v);
      }
    }
    // A dense, shaded interior remains visible between the outer branches.
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i);
      const t = spruce ? 0.87 : 0.78;
      vertex.x = center.x + (vertex.x - center.x) * t;
      vertex.z = center.z + (vertex.z - center.z) * t;
      position.setXYZ(i, vertex.x, vertex.y, vertex.z);
      color.setXYZ(i, color.getX(i) * 0.59, color.getY(i) * 0.64, color.getZ(i) * 0.74);
    }
    lobe.computeBoundingBox();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}
