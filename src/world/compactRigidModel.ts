import * as THREE from 'three';
import { deinterleaveGeometry, mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Imported traffic cars move as one rigid body. Flatten their exporter scaffolding
 * and merge compatible opaque parts once, before cloning a template for the fleet.
 * Materials keep their identity so paint tinting and lamps still work per car.
 * Source buffers remain loader-owned; only temporary cloned buffers are disposed.
 */
export function compactRigidModel(root: THREE.Group): THREE.Group {
  let unsupported = false;
  root.traverse((object) => {
    if (object.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender ||
      object.onAfterRender !== THREE.Object3D.prototype.onAfterRender ||
      object.onBeforeShadow !== THREE.Object3D.prototype.onBeforeShadow ||
      object.onAfterShadow !== THREE.Object3D.prototype.onAfterShadow ||
      (object instanceof THREE.Group && object.renderOrder !== 0) ||
      (object instanceof THREE.Mesh && (object.customDepthMaterial || object.customDistanceMaterial)) ||
      object instanceof THREE.SkinnedMesh ||
      (object instanceof THREE.Mesh && (object instanceof THREE.InstancedMesh || Object.keys(object.geometry.morphAttributes).length > 0)) ||
      (!(object instanceof THREE.Mesh) && object.type !== 'Group' && object.type !== 'Object3D' && object.type !== 'Bone')) {
      unsupported = true;
    }
  });
  if (unsupported) return root;

  root.updateWorldMatrix(true, true);
  const inverseRoot = root.matrixWorld.clone().invert();
  const compact = new THREE.Group();
  compact.copy(root, false);
  const relative = new THREE.Matrix4();
  const buckets = new Map<string, { source: THREE.Mesh; geometries: THREE.BufferGeometry[] }>();

  root.traverseVisible((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    relative.multiplyMatrices(inverseRoot, object.matrixWorld);
    const geometry = object.geometry as THREE.BufferGeometry;
    const material = object.material as THREE.Material | THREE.Material[];
    const fullRange = geometry.drawRange.start === 0 &&
      geometry.drawRange.count >= (geometry.index?.count ?? geometry.attributes.position?.count ?? Infinity);
    const eligible = !Array.isArray(material) && !material.transparent &&
      !(material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0) &&
      fullRange && geometry.attributes.position &&
      ['position', 'normal', 'tangent'].every((name) => {
        const attribute = geometry.attributes[name];
        return !attribute || (attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.array : attribute.array) instanceof Float32Array;
      }) &&
      Object.values(geometry.attributes).every((attribute) =>
        !(attribute instanceof THREE.InstancedBufferAttribute));

    if (!eligible) {
      // Preserve transparent object centres (depth sorting), groups, partial draw ranges,
      // and less common vertex layouts instead of changing their rendering semantics.
      const clone = object.clone(false);
      clone.matrix.copy(relative);
      clone.matrix.decompose(clone.position, clone.quaternion, clone.scale);
      clone.matrixAutoUpdate = false;
      compact.add(clone);
      return;
    }

    const baked = geometry.clone();
    deinterleaveGeometry(baked);
    baked.applyMatrix4(relative);
    baked.clearGroups(); // Single-material meshes render the full draw range.
    if (!baked.index) {
      baked.setIndex(Array.from({ length: baked.attributes.position.count }, (_, i) => i));
    }
    if (relative.determinant() < 0) {
      // The renderer normally flips front-face for mirrored objects. Once the mirror
      // is baked into positions, flip triangles and tangent handedness explicitly.
      const index = baked.index!;
      for (let i = 0; i + 2 < index.count; i += 3) {
        const second = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, second);
      }
      const tangent = baked.attributes.tangent;
      if (tangent?.itemSize === 4) {
        for (let i = 0; i < tangent.count; i++) tangent.setW(i, -tangent.getW(i));
      }
    }
    const layout = Object.entries(baked.attributes).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, attribute]) => `${name}:${attribute.itemSize}:${attribute.normalized}:${attribute.array.constructor.name}:${('gpuType' in attribute ? attribute.gpuType : '')}`).join('|');
    const key = `${material.id}:${object.castShadow}:${object.receiveShadow}:${object.layers.mask}:${object.renderOrder}:${object.frustumCulled}:${layout}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { source: object, geometries: [] };
      buckets.set(key, bucket);
    }
    bucket.geometries.push(baked);
  });

  for (const { source, geometries } of buckets.values()) {
    const merged = mergeGeometries(geometries);
    if (!merged) throw new Error('Rigid traffic geometry layouts unexpectedly differ');
    const mesh = new THREE.Mesh(merged, source.material);
    mesh.name = source.name;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.layers.mask = source.layers.mask;
    mesh.renderOrder = source.renderOrder;
    mesh.frustumCulled = source.frustumCulled;
    mesh.matrixAutoUpdate = false;
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    compact.add(mesh);
    for (const geometry of geometries) geometry.dispose();
  }
  return compact;
}
