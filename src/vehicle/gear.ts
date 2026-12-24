import * as THREE from 'three';
import gear from './gear.json';

// Baked by scripts/bake-gear.mjs. Merge rigid pieces per pivot, retaining
// separate vertices along seams so adjacent fabrics don't share normals.
export function gearMesh(part: 'seats' | 'motor' | 'pack'): THREE.Mesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tint = new THREE.Color();
  for (const { shape, x, color } of gear[part]) {
    const { positions: p, indices: faces } = gear.shapes[shape];
    const base = positions.length / 3;
    tint.setHex(color);
    for (let i = 0; i < p.length; i += 3) {
      positions.push((x + p[i]) / 1000, p[i + 1] / 1000, p[i + 2] / 1000);
      colors.push(tint.r, tint.g, tint.b);
    }
    for (const index of faces) indices.push(base + index);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: part === 'motor' ? 0.32 : part === 'pack' ? 0.84 : 0.6,
    metalness: part === 'motor' ? 0.23 : 0,
  }));
  mesh.castShadow = true;
  return mesh;
}
