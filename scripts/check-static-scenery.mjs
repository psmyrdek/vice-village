import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const threeUrl = pathToFileURL(require.resolve('three')).href;
const source = (await readFile(new URL('../src/world/StaticSceneryGroup.ts', import.meta.url), 'utf8'))
  .replace("from 'three'", `from '${threeUrl}'`);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { StaticSceneryGroup } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const scene = new THREE.Scene();
const parent = new THREE.Group();
parent.position.set(13, -32, 21); // Also exercise lower-lake scenery below Y=0.
parent.rotation.y = 0.6;
scene.add(parent);
const scenery = new StaticSceneryGroup();
scenery.position.set(3, 5, 7);
parent.add(scenery);

const ordinary = new THREE.Group();
ordinary.position.copy(scenery.position);
parent.add(ordinary);
const geometry = new THREE.BoxGeometry();
const material = new THREE.MeshStandardMaterial();
let frozenCalls = 0;
let ordinaryCalls = 0;
for (let i = 0; i < 1000; i++) {
  for (const [group, count] of [[scenery, () => frozenCalls++], [ordinary, () => ordinaryCalls++]]) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(i * 0.1, 2, -3);
    mesh.rotation.set(0.1, i * 0.01, 0.3);
    mesh.scale.set(1, 2, 0.5);
    const original = mesh.updateMatrixWorld;
    mesh.updateMatrixWorld = function (force) { count(); original.call(this, force); };
    group.add(mesh);
  }
}
const actor = new THREE.Object3D();
parent.add(actor);
scene.updateMatrixWorld();
assert.equal(frozenCalls, 1000, 'all static world matrices initialized');
for (let i = 0; i < 1000; i++) {
  assert(scenery.children[i].matrixWorld.equals(ordinary.children[i].matrixWorld), 'frozen transforms match ordinary hierarchy');
}
frozenCalls = ordinaryCalls = 0;
for (let frame = 0; frame < 600; frame++) {
  actor.position.y = Math.sin(frame / 10);
  scene.updateMatrixWorld();
  assert.equal(actor.matrixWorld.elements[13], parent.position.y + actor.position.y, 'animated sibling still moves');
}
assert.equal(frozenCalls, 0, 'unchanged static subtrees are not visited even when Scene forces updates');
assert.equal(ordinaryCalls, 600000);

// Moving an ancestor or the scenery root, or reparenting it, must refresh descendants.
for (const move of [
  () => { parent.position.x += 50; },
  () => { scenery.position.z -= 20; ordinary.position.z -= 20; },
  () => { scene.add(scenery, ordinary); },
]) {
  move();
  scenery.getWorldPosition(new THREE.Vector3());
  scene.updateMatrixWorld();
  for (let i = 0; i < 1000; i++) assert(scenery.children[i].matrixWorld.equals(ordinary.children[i].matrixWorld));
}

// Chunks mounted after the initial frame need initialized matrices immediately.
const chunk = new THREE.Group();
chunk.position.set(-800, 0, -1600);
const house = new THREE.Mesh(geometry, material);
house.position.set(40, 6, 90);
chunk.add(house);
scenery.add(chunk);
scene.updateMatrixWorld();
assert(house.matrixWorld.equals(new THREE.Matrix4().multiplyMatrices(chunk.matrixWorld, house.matrix)));
assert.equal(house.matrixWorld.elements[12], scenery.position.x - 760);

// Waves, lit windows and weather can animate buffers/materials without transform updates.
geometry.attributes.position.setY(0, 0.75);
geometry.attributes.position.needsUpdate = true;
material.emissiveIntensity = 1.5;
const worldBefore = house.matrixWorld.clone();
scene.updateMatrixWorld();
assert(house.matrixWorld.equals(worldBefore));
assert.equal(house.geometry.attributes.position.getY(0), 0.75);
assert.equal(house.material.emissiveIntensity, 1.5);
scenery.remove(chunk);
assert.equal(chunk.parent, null, 'unloaded chunks are detached normally');
scene.updateMatrixWorld();
geometry.dispose();
material.dispose();
console.log('Static scenery: 600,000 -> 0 unchanged descendant matrix visits over 600 frames; moving roots, ancestors, reparenting, chunk mounting/unloading and dynamic siblings passed.');
