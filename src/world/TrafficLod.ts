import * as THREE from 'three';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

/** Resolves once the simplifier's WebAssembly is ready (false: not supported, no LOD). */
export const trafficLodReady: Promise<boolean> = MeshoptSimplifier.supported
  ? MeshoptSimplifier.ready.then(() => true, () => false)
  : Promise.resolve(false);

export const TRAFFIC_LOD_NAME = 'traffic-lod';

const LOD_RATIO = 0.22; // triangles kept
const LOD_ERROR = 0.015; // of each part's own size
const MIN_PART_RADIUS = 0.06; // m: badges, wiper arms, bolts are not drawn at distance

interface Bucket {
  material: THREE.Material;
  position: number[];
  normal: number[];
  uv: number[];
  uv1: number[];
  color: number[];
  index: number[];
  hasUv: boolean;
  hasUv1: boolean;
  hasColor: boolean;
}

/**
 * The distant version of a traffic car: every part decimated to about a fifth of its triangles,
 * baked into the car's own space and merged per material (a handful of draw calls instead
 * of a couple of dozen). Uses the car's own materials, so paint, glass and lamps match.
 * `root` must be an unparented template whose world matrices are up to date.
 * Returns null when a part cannot be handled; the car then keeps its full mesh at any range.
 */
export function buildTrafficLod(root: THREE.Object3D): THREE.Group | null {
  const buckets = new Map<THREE.Material, Bucket>();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  const scale = new THREE.Vector3();
  let failed = false;

  root.traverse((obj) => {
    if (failed || !(obj instanceof THREE.Mesh) || !obj.visible) return;
    const geo = obj.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position');
    if (Array.isArray(obj.material) || !pos || obj instanceof THREE.SkinnedMesh || obj instanceof THREE.InstancedMesh) {
      failed = true;
      return;
    }
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    scale.setFromMatrixScale(obj.matrixWorld);
    if (geo.boundingSphere!.radius * Math.max(scale.x, scale.y, scale.z) < MIN_PART_RADIUS) return;

    const vertexCount = pos.count;
    const positions = new Float32Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      positions[i * 3] = pos.getX(i);
      positions[i * 3 + 1] = pos.getY(i);
      positions[i * 3 + 2] = pos.getZ(i);
    }
    let indices: Uint32Array;
    if (geo.index) {
      indices = new Uint32Array(geo.index.count);
      for (let i = 0; i < indices.length; i++) indices[i] = geo.index.getX(i);
    } else {
      indices = new Uint32Array(vertexCount);
      for (let i = 0; i < vertexCount; i++) indices[i] = i;
    }
    if (indices.length > 450) {
      const target = Math.max(36, Math.floor((indices.length * LOD_RATIO) / 3) * 3);
      indices = MeshoptSimplifier.simplify(indices, positions, 3, target, LOD_ERROR, ['Prune'])[0];
    }
    if (indices.length < 3) return;

    const material = obj.material as THREE.Material;
    let b = buckets.get(material);
    if (!b) {
      b = { material, position: [], normal: [], uv: [], uv1: [], color: [], index: [], hasUv: false, hasUv1: false, hasColor: false };
      buckets.set(material, b);
    }
    const normal = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const uv1 = geo.getAttribute('uv1');
    const color = geo.getAttribute('color');
    if (uv) b.hasUv = true;
    if (uv1) b.hasUv1 = true;
    if (color) b.hasColor = true;
    normalMatrix.getNormalMatrix(obj.matrixWorld);
    // A mirrored part (negative scale) turns its triangles inside out once baked
    const flip = obj.matrixWorld.determinant() < 0;

    const remap = new Map<number, number>();
    const emit = (src: number): number => {
      let dst = remap.get(src);
      if (dst !== undefined) return dst;
      dst = b!.position.length / 3;
      remap.set(src, dst);
      v.set(positions[src * 3], positions[src * 3 + 1], positions[src * 3 + 2]).applyMatrix4(obj.matrixWorld);
      b!.position.push(v.x, v.y, v.z);
      if (normal) n.set(normal.getX(src), normal.getY(src), normal.getZ(src)).applyMatrix3(normalMatrix).normalize();
      else n.set(0, 1, 0);
      b!.normal.push(n.x, n.y, n.z);
      if (uv) b!.uv.push(uv.getX(src), uv.getY(src));
      else b!.uv.push(0, 0);
      if (uv1) b!.uv1.push(uv1.getX(src), uv1.getY(src));
      else b!.uv1.push(0, 0);
      if (color) b!.color.push(color.getX(src), color.getY(src), color.getZ(src));
      else b!.color.push(1, 1, 1);
      return dst;
    };
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const a = emit(indices[i]);
      const c = emit(indices[i + 1]);
      const d = emit(indices[i + 2]);
      if (flip) b.index.push(a, d, c);
      else b.index.push(a, c, d);
    }
  });
  if (failed || buckets.size === 0) return null;

  const lod = new THREE.Group();
  lod.name = TRAFFIC_LOD_NAME;
  for (const b of buckets.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.position, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.normal, 3));
    if (b.hasUv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    if (b.hasUv1) geo.setAttribute('uv1', new THREE.Float32BufferAttribute(b.uv1, 2));
    if (b.hasColor) geo.setAttribute('color', new THREE.Float32BufferAttribute(b.color, 3));
    geo.setIndex(b.index);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, b.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    lod.add(mesh);
  }
  lod.matrixAutoUpdate = false;
  lod.visible = false;
  return lod;
}
