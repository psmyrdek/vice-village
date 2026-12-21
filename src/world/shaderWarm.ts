import * as THREE from 'three';

/**
 * No shader is met for the first time while the player moves.
 *
 * renderer.compileAsync() is not enough. It leaves two things for the first draw, and each one
 * is a frozen frame when the thing comes into view (50 to 170 ms, measured with
 * `npm run shot -- --cold-shaders`):
 *  - three asks a program for its uniforms and attributes when it is first used. The answer is
 *    synchronous: the browser first works off every frame already queued for the GPU.
 *    `settlePrograms()` asks every program behind the loading screen;
 *  - the graphics driver finishes a program when it first draws with it, for each vertex layout;
 *  - the shadow passes draw with depth materials three makes itself, which compile() never sees.
 *    `addShaderProxies()` puts one stand-in per program into the scene for a warm-up frame, in
 *    view and in the shadow maps, hidden parts included.
 */

type Caster = THREE.Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean; isBatchedMesh?: boolean; instanceColor?: THREE.InstancedBufferAttribute | null };

/** Adds the stand-ins to `scene`; the function returned takes them out again. */
export function addShaderProxies(renderer: THREE.WebGLRenderer, scene: THREE.Scene): () => void {
  // The smallest mesh of each kind stands for it, so little geometry is uploaded early
  const kinds = new Map<string, Caster>();
  const views = new Map<string, Caster>();
  const smallest = (map: Map<string, Caster>, key: string, mesh: Caster): void => {
    const known = map.get(key);
    if (!known || mesh.geometry.attributes.position.count < known.geometry.attributes.position.count) map.set(key, mesh);
  };
  const properties = renderer.properties as unknown as { get(m: THREE.Material): { currentProgram?: { id: number } } };
  let plain: THREE.Material | null = null;
  scene.traverse((node) => {
    const mesh = node as Caster;
    if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.isBatchedMesh || !mesh.geometry?.attributes.position) return;
    const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[];
    const layout = [mesh.isInstancedMesh, !!mesh.instanceColor, Object.keys(mesh.geometry.attributes).sort().join(), Object.keys(mesh.geometry.morphAttributes).join()].join('|');
    // What the driver tells apart: the program, the vertex layout, blending
    smallest(views, [layout, mesh.receiveShadow, ...mats.map((m) => [properties.get(m).currentProgram?.id, m.transparent, m.blending, m.depthWrite, m.colorWrite].join())].join('|'), mesh);
    if (!mesh.castShadow) return;
    if (mats.length === 1 && mats[0].isMeshStandardMaterial && !mats[0].map && !(mats[0].alphaTest > 0)) plain ??= mats[0];
    smallest(kinds, [
      layout, mesh.customDepthMaterial?.uuid,
      ...mats.map((m) => [!!m.map, m.map?.channel, !!m.alphaMap, m.alphaTest > 0, m.side, m.shadowSide, !!m.displacementMap].join()),
    ].join('|'), mesh);
  });

  const group = new THREE.Group();
  group.name = 'shader-proxies';
  const box = new THREE.BoxGeometry(0.01, 0.01, 0.01);
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], instanced: boolean, coloured = false): THREE.Mesh => {
    let proxy: THREE.Mesh;
    if (instanced) {
      const inst = new THREE.InstancedMesh(geometry, material, 1);
      inst.setMatrixAt(0, new THREE.Matrix4());
      if (coloured) inst.setColorAt(0, new THREE.Color(1, 1, 1));
      proxy = inst;
    } else {
      proxy = new THREE.Mesh(geometry, material);
    }
    proxy.castShadow = true;
    proxy.frustumCulled = false;
    group.add(proxy);
    return proxy;
  };
  for (const mesh of kinds.values()) {
    // three draws most shadows with one shared depth material and picks its program anew only
    // when the kind of mesh changes, from the material drawn at that moment. A mesh of the other
    // kind before every stand-in makes it pick.
    if (plain) add(box, plain, !mesh.isInstancedMesh);
    const proxy = add(mesh.geometry, mesh.material, !!mesh.isInstancedMesh, !!mesh.instanceColor);
    if (mesh.customDepthMaterial) proxy.customDepthMaterial = mesh.customDepthMaterial;
    if (mesh.morphTargetInfluences) proxy.morphTargetInfluences = mesh.morphTargetInfluences;
  }
  for (const mesh of views.values()) {
    const proxy = add(mesh.geometry, mesh.material, !!mesh.isInstancedMesh, !!mesh.instanceColor);
    proxy.castShadow = false;
    proxy.receiveShadow = mesh.receiveShadow;
    if (mesh.morphTargetInfluences) proxy.morphTargetInfluences = mesh.morphTargetInfluences;
  }
  scene.add(group);

  return () => {
    scene.remove(group);
    for (const proxy of group.children) if ((proxy as THREE.InstancedMesh).isInstancedMesh) (proxy as THREE.InstancedMesh).dispose();
    box.dispose();
  };
}

/** Has every program answer for its uniforms and attributes now, not in the first frame that draws with it. */
export function settlePrograms(renderer: THREE.WebGLRenderer): void {
  for (const program of renderer.info.programs ?? []) {
    program.getUniforms();
    (program as unknown as { getAttributes(): unknown }).getAttributes();
  }
}
