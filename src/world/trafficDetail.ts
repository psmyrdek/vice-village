import * as THREE from 'three';
import { TRAFFIC_CAR_SPECS, type TrafficCarTemplate } from './TrafficCarModels';

// scripts/bake-traffic.mjs packs each batch as two counts, indexed XYZ millimetres
// and sRGB, then triangle indices. Expand once so creases keep flat face normals.
export async function loadTrafficDetail(): Promise<Map<string, TrafficCarTemplate>> {
  const response = await fetch(new URL('./traffic.bin', import.meta.url));
  if (!response.ok) throw new Error(`Traffic models HTTP ${response.status}`);
  const data = new Uint16Array(await response.arrayBuffer());
  const signed = new Int16Array(data.buffer);
  const tint = new THREE.Color();
  let cursor = 0;
  function geometry(painted = false): THREE.BufferGeometry {
    const count = data[cursor++];
    const size = data[cursor++];
    const start = cursor;
    cursor += count * 5;
    if (!size || size % 3 || cursor + size > data.length) throw new Error('Invalid traffic mesh');
    const positions = new Float32Array(size * 3);
    const colors = painted ? null : new Float32Array(size * 3);
    for (let i = 0; i < size; i++) {
      const index = data[cursor++];
      if (index >= count) throw new Error('Invalid traffic index');
      const p = start + index * 5;
      for (let j = 0; j < 3; j++) positions[i * 3 + j] = signed[p + j] / 1000;
      if (colors) tint.setHex(data[p + 3] | (data[p + 4] << 16)).toArray(colors, i * 3);
    }
    const mesh = new THREE.BufferGeometry();
    mesh.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (colors) mesh.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    mesh.computeVertexNormals();
    mesh.computeBoundingSphere();
    return mesh;
  }
  const fleet = new Map<string, TrafficCarTemplate>();
  for (const spec of TRAFFIC_CAR_SPECS) {
    fleet.set(spec.id, { spec, paint: geometry(true), trim: geometry(), lamps: geometry() });
  }
  if (cursor !== data.length) throw new Error('Unexpected traffic mesh count');
  return fleet;
}
