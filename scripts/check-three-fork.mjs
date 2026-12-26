import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false } });
try {
  // Dev dependency URLs have a query string. A missing patch silently draws
  // the full batch, even though the game still looks correct.
  const source = await server.transformRequest('/node_modules/three/build/three.module.js?v=test');
  assert.match(source.code, /vvInstances\.select/);
  const { enableInstanceRanges } = await server.ssrLoadModule('/src/world/instanceRanges.ts');
  const { FEATURES } = await server.ssrLoadModule('/src/debug/features.ts');
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 8);
  for (let i = 0; i < mesh.count; i++) {
    mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i % 2 * 50, 0, -5 - i));
    mesh.setColorAt(i, new THREE.Color(i / 8, 0, 0));
  }
  enableInstanceRanges(mesh, 9);
  const ranges = mesh.vvInstances;
  const camera = new THREE.OrthographicCamera(-3, 3, 3, -3, 0.1, 30);
  const colour = ranges.select(camera, true);
  assert.equal(colour.count, 3);
  assert.deepEqual([...colour.indices.slice(0, 3)], [0, 2, 4]);
  assert.equal(colour.instanceMatrix.array[2 * 16 + 14], -9);
  assert.equal(colour.instanceColor.getX(2), 0.5);
  const version = colour.instanceMatrix.version;
  ranges.select(camera, true);
  assert.equal(colour.instanceMatrix.version, version);

  for (let i = 0; i < 6; i++) {
    const sun = camera.clone();
    sun.position.x = 50;
    sun.updateMatrixWorld();
    const shadow = ranges.select(sun, false);
    assert.deepEqual([...shadow.indices.slice(0, shadow.count)], [1, 3, 5, 7]);
    assert.equal(ranges.select(camera, true).count, 3);
  }
  assert.equal(ranges.streams.length, 3);
  assert.equal(mesh.count, 8);
  assert.equal(mesh.instanceColor.getX(2), 0.25);
  mesh.matrixWorld.makeTranslation(0, -20, 0);
  assert.equal(ranges.select(camera, true).count, 0);
  FEATURES.instanceCull = false;
  assert.equal(ranges.select(camera, true), mesh);
  console.log('Three.js fork and pass-specific instance selection OK');
} finally {
  await server.close();
}
