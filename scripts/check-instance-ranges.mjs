import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { enableInstanceRanges, orderInstances } = await server.ssrLoadModule('/src/world/instanceRanges.ts');
  const { setFeature } = await server.ssrLoadModule('/src/debug/features.ts');
  const camera = new THREE.PerspectiveCamera(60, 0.46, 0.1, 1200);
  const sun = new THREE.OrthographicCamera(-46, 46, 46, -46, 20, 520);
  const total = 256;
  const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), total);
  const matrix = new THREE.Matrix4(), tint = new THREE.Color();
  const original = [];
  for (let i = 0; i < total; i++) {
    matrix.makeRotationY(i).scale(new THREE.Vector3(5, 10 + i % 7, 9));
    matrix.setPosition((i * 97 % 1000) - 500, i % 20, (i * 37 % 800) - 400);
    mesh.setMatrixAt(i, matrix);
    mesh.setColorAt(i, tint.setRGB(i, 0, 0));
    original.push(mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16));
  }
  enableInstanceRanges(mesh);
  const view = new THREE.Frustum(), clip = new THREE.Matrix4(), sphere = new THREE.Sphere();
  let trimmed = 0;
  for (let step = 0; step < 48; step++) {
    const x = step * 17 - 400;
    mesh.position.y = -7 * (1 - step / 47);
    mesh.updateMatrixWorld();
    orderInstances(mesh, x, 0);
    const ids = new Set();
    for (let i = 0; i < total; i++) {
      mesh.getColorAt(i, tint);
      ids.add(tint.r);
      assert.deepEqual(mesh.instanceMatrix.array.subarray(i * 16, i * 16 + 16), original[tint.r]);
    }
    assert.equal(ids.size, total);
    camera.position.set(x, 8, 0);
    camera.rotation.y = step * 0.5;
    sun.position.set(x + 95, 160, -100);
    sun.lookAt(x, 0, 0);
    for (const c of [camera, sun]) {
      c.updateMatrixWorld();
      view.setFromProjectionMatrix(clip.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
      if (c === sun) mesh.onBeforeShadow(null, null, camera, sun);
      else mesh.onBeforeRender(null, null, camera);
      for (let i = mesh.count; i < total; i++) {
        mesh.getMatrixAt(i, matrix);
        sphere.copy(geometry.boundingSphere).applyMatrix4(matrix.premultiply(mesh.matrixWorld));
        assert(!view.intersectsSphere(sphere), 'A visible instance was omitted');
        trimmed++;
      }
      if (c === sun) mesh.onAfterShadow();
      else mesh.onAfterRender();
      assert.equal(mesh.count, total);
    }
  }
  assert(trimmed > 0);
  // A fixed camera sees only the low-detail crowns here, but the near
  // models must still be submitted when the light reaches their trunks.
  const trees = new THREE.InstancedMesh(geometry, mesh.material, 8);
  for (let i = 0; i < trees.count; i++) trees.setMatrixAt(i, matrix.makeTranslation(i, 0, -250));
  enableInstanceRanges(trees, 195);
  camera.position.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  camera.updateMatrixWorld();
  trees.onBeforeRender(null, null, camera);
  assert.equal(trees.count, 0);
  trees.onAfterRender();
  sun.position.set(0, 0, 0);
  sun.lookAt(0, 0, -250);
  sun.updateMatrixWorld();
  trees.onBeforeShadow(null, null, camera, sun);
  assert.equal(trees.count, 8);
  trees.onAfterShadow();
  setFeature('instanceCull', false);
  trees.onBeforeRender(null, null, camera);
  assert.equal(trees.count, 8);
  mesh.onBeforeRender(null, null, camera);
  assert.equal(mesh.count, total);
  console.log('96 views verified, safely skipped', trimmed, 'instances');
} finally {
  await server.close();
}
