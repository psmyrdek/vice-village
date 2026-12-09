import * as THREE from 'three';

/**
 * Collapse a freshly built, static box-only hierarchy into instanced draw calls.
 * Intended for bridges/dam structures: no animated children or per-object shader hooks.
 * Keep shadow flags separate, and materials shared so day/weather updates still apply.
 */
export function batchStaticBoxes(root: THREE.Group): void {
  root.updateMatrixWorld(true);
  const inverseRoot = root.matrixWorld.clone().invert();
  const buckets = new Map<string, {
    source: THREE.Mesh<THREE.BoxGeometry, THREE.Material>;
    matrices: THREE.Matrix4[];
  }>();
  const ownedGeometries = new Set<THREE.BufferGeometry>();
  const scale = new THREE.Matrix4();
  const local = new THREE.Matrix4();

  root.traverse((object) => {
    if (object instanceof THREE.Group) return;
    if (!(object instanceof THREE.Mesh) || !(object.geometry instanceof THREE.BoxGeometry) || Array.isArray(object.material)) {
      throw new Error('Static box batching requires a box-only hierarchy with single materials');
    }
    const source = object as THREE.Mesh<THREE.BoxGeometry, THREE.Material>;
    const { width, height, depth } = source.geometry.parameters;
    scale.makeScale(width, height, depth);
    local.multiplyMatrices(inverseRoot, source.matrixWorld).multiply(scale);
    const key = `${source.material.id}:${source.castShadow}:${source.receiveShadow}:${source.layers.mask}:${source.renderOrder}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { source, matrices: [] };
      buckets.set(key, bucket);
    }
    bucket.matrices.push(local.clone());
    ownedGeometries.add(source.geometry);
  });

  root.clear();
  for (const { source, matrices } of buckets.values()) {
    // Each batch owns its geometry so unloading a streamed bridge can dispose it normally.
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), source.material, matrices.length);
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.layers.mask = source.layers.mask;
    mesh.renderOrder = source.renderOrder;
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    root.add(mesh);
  }
  for (const geometry of ownedGeometries) geometry.dispose();
}
