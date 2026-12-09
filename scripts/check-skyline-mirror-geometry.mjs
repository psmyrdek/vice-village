import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const result = await build({ entryPoints: ['src/vehicle/skylineMirrorGeometry.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['three'] });
const compiled = result.outputFiles[0].text.replace(/from "three"/g, `from ${JSON.stringify(import.meta.resolve('three'))}`);
const { extractSkylineDoorMirrorGeometry } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const loader = new GLTFLoader();
loader.register(() => ({ name: 'EXT_texture_webp', loadTexture: () => Promise.resolve(new THREE.Texture()) }));
const bytes = await readFile(new URL('../public/models/nissan-skyline-r34.glb', import.meta.url));
const { scene } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
// Match the production car's centring and grounding before source-to-body extraction.
scene.updateMatrixWorld(true);
const box = new THREE.Box3().setFromObject(scene), center = box.getCenter(new THREE.Vector3());
scene.position.x -= center.x; scene.position.z -= center.z; scene.position.y -= box.min.y;
scene.updateMatrixWorld(true);
let source;
scene.traverse(object => { if (object.isMesh && object.material.name === 'glass-1') source = object; });
assert(source, 'actual combined cabin/mirror glass found');
const originalPositions = source.geometry.attributes.position.array.slice();
const expectedTriangles = new Map([[-1, 25], [1, 17]]);
for (const side of [-1, 1]) {
  const geometry = extractSkylineDoorMirrorGeometry(source.geometry, source.matrixWorld, side);
  assert(geometry);
  assert.equal(geometry.attributes.position.count, expectedTriangles.get(side) * 3, 'all and only original mirror triangles retained');
  const p = geometry.attributes.position, uv = geometry.attributes.uv, normals = geometry.attributes.normal;
  const facing = new THREE.Vector3(-side * Math.sin(.57), 0, Math.cos(.57));
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < p.count; i++) {
    assert(p.getX(i) * side > .8 && p.getX(i) * side < 1, 'no cabin window triangles copied');
    assert(p.getY(i) > .92 && p.getY(i) < 1.03);
    assert(new THREE.Vector3().fromBufferAttribute(normals, i).dot(facing) > .99, 'original mirror front faces the cabin');
    minU = Math.min(minU, uv.getX(i)); maxU = Math.max(maxU, uv.getX(i));
    minV = Math.min(minV, uv.getY(i)); maxV = Math.max(maxV, uv.getY(i));
  }
  assert.equal(minU, 0); assert.equal(maxU, 1); assert.equal(minV, 0); assert.equal(maxV, 1);
  assert(geometry.boundingBox && geometry.boundingSphere, 'culling bounds initialized');
  assert(Math.abs(geometry.boundingBox.getCenter(new THREE.Vector3()).z + .40976) < .0001, 'pane offset is sub-millimetre rather than floating outside housing');
  assert.equal(source.geometry.attributes.position.count, 507, 'combined source windows preserved');
  console.log(`Skyline ${side < 0 ? 'left' : 'right'} mirror: ${p.count / 3} original glass triangles, exact housing contour, normalized UVs and cabin-facing normals passed.`);
  geometry.dispose();
}
assert.deepEqual(source.geometry.attributes.position.array, originalPositions, 'source GLB glass buffers are untouched');
const unrelated = new THREE.BoxGeometry();
assert.equal(extractSkylineDoorMirrorGeometry(unrelated, new THREE.Matrix4(), -1), null);
unrelated.dispose();

// Exercise the real asynchronous load callback without constructing browser-only canvas UI.
// A rejected optional reflection must leave both the chassis and all wheels mounted.
const vehicleBuild = await build({ entryPoints: ['src/vehicle/NissanSkyline.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['three', 'three/*'], logLevel: 'silent' });
const vehicleCompiled = vehicleBuild.outputFiles[0].text.replace(/from "(three[^"]*)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
const { NissanSkyline } = await import(`data:text/javascript;base64,${Buffer.from(vehicleCompiled).toString('base64')}`);
const rawGltf = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
for (const rejectFitting of [false, true]) {
  const car = Object.create(NissanSkyline.prototype);
  Object.assign(car, {
    root: new THREE.Group(), bodyGroup: new THREE.Group(), frontLeftPivot: new THREE.Group(), frontRightPivot: new THREE.Group(),
    wheels: [], cabinGlassMeshes: [], headlightsOn: false, interiorViewActive: rejectFitting,
    lights: { headlightMats: [], tailLightMats: [] },
  });
  car.root.position.set(1200, 20, -3000); car.root.rotation.y = 1.2;
  car.bodyGroup.position.y = .2; car.bodyGroup.rotation.set(.15, 0, -.1);
  car.root.add(car.bodyGroup);
  let fitted = 0, rejectedDisposals = 0, warnings = 0;
  const accepted = [];
  car.interior = { setDoorMirrorGeometry(side, geometry) {
    assert.equal(car.wheels.length, 4, 'wheel rig completed before cosmetic reflection fitting');
    assert(car.bodyGroup.children.includes(loadedScene), 'body mounted before cosmetic reflection fitting');
    fitted++;
    if (rejectFitting) {
      geometry.addEventListener('dispose', () => rejectedDisposals++);
      throw new Error('test: optional mirror unavailable');
    }
    const center = geometry.boundingBox.getCenter(new THREE.Vector3());
    assert(Math.abs(center.x - side * .871385) < .001, 'source-to-body extraction ignores moving parent pose');
    assert(Math.abs(center.y - .975466) < .001);
    accepted.push(geometry);
  } };
  const loadedScene = rawGltf.scene.clone(true);
  const previousLoad = GLTFLoader.prototype.load, previousWarn = console.warn;
  try {
    GLTFLoader.prototype.load = function (_url, onLoad) { onLoad({ scene: loadedScene }); };
    console.warn = () => { warnings++; };
    car.loadModel(null);
  } finally {
    GLTFLoader.prototype.load = previousLoad;
    console.warn = previousWarn;
  }
  assert.equal(loadedScene.parent, car.bodyGroup);
  assert.equal(car.wheels.length, 4);
  assert.equal(fitted, 2);
  assert.equal(car.cabinGlassMeshes.length, 1);
  assert.equal(car.cabinGlassMeshes[0].visible, !rejectFitting, 'cabin glass visibility follows cockpit mode');
  assert.equal(warnings, rejectFitting ? 2 : 0);
  assert.equal(rejectedDisposals, rejectFitting ? 2 : 0, 'rejected optional copies released');
  for (const geometry of accepted) geometry.dispose();
}
console.log('Skyline load callback: mounted body/four wheels survive optional mirror fitting failure; moving-parent transforms, cockpit glass visibility and rejected-copy disposal passed.');
