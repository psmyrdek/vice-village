import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const result = await build({ entryPoints: ['src/world/compactRigidModel.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['three', 'three/*'] });
// Resolve package imports relative to this repository rather than a data URL.
const compiled = result.outputFiles[0].text.replace(/from "(three[^"]*)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
const { compactRigidModel } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const stats = root => {
  let nodes = 0, meshes = 0, triangles = 0;
  const buffers = new Set();
  root.traverse(object => {
    nodes++;
    if (!object.isMesh) return;
    meshes++;
    const geometry = object.geometry;
    triangles += (geometry.index?.count ?? geometry.attributes.position.count) / 3;
    for (const attr of Object.values(geometry.attributes)) buffers.add((attr.array ?? attr.data.array).buffer);
    if (geometry.index) buffers.add(geometry.index.array.buffer);
  });
  return { nodes, meshes, triangles, bufferBytes: [...buffers].reduce((n, buffer) => n + buffer.byteLength, 0) };
};
const closeBox = (a, b) => {
  assert(a.min.distanceTo(b.min) < 1e-4, `${a.min.toArray()} vs ${b.min.toArray()}`);
  assert(a.max.distanceTo(b.max) < 1e-4, `${a.max.toArray()} vs ${b.max.toArray()}`);
};

const material = new THREE.MeshStandardMaterial({ name: 'paint' });
const root = new THREE.Group();
root.position.set(6, -32, 11);
root.rotation.y = 0.3;
const nested = new THREE.Group();
nested.position.set(3, 2, -4);
nested.rotation.x = 0.2;
root.add(nested);
for (let i = 0; i < 4; i++) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
  mesh.position.x = i * 2;
  mesh.scale.set(i % 2 ? -1 : 1, 2, 0.5);
  mesh.castShadow = true;
  nested.add(mesh);
}
const beforeBox = new THREE.Box3().setFromObject(root, true);
let sourceDisposals = 0;
root.traverse(o => { if (o.isMesh) o.geometry.addEventListener('dispose', () => sourceDisposals++); });
const compact = compactRigidModel(root);
assert.equal(stats(compact).meshes, 1);
assert.equal(stats(compact).triangles, stats(root).triangles);
assert.equal(compact.children[0].material, material, 'material identity retained for per-car paint');
assert.equal(sourceDisposals, 0, 'loader-owned geometries never disposed');
closeBox(beforeBox, new THREE.Box3().setFromObject(compact, true));
const merged = compact.children[0].geometry;
const p = merged.attributes.position, n = merged.attributes.normal, index = merged.index;
const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), normal = new THREE.Vector3();
for (let i = 0; i < index.count; i += 3) {
  a.fromBufferAttribute(p, index.getX(i)); b.fromBufferAttribute(p, index.getX(i + 1)); c.fromBufferAttribute(p, index.getX(i + 2));
  normal.fromBufferAttribute(n, index.getX(i));
  assert(b.sub(a).cross(c.sub(a)).dot(normal) > 0, 'mirrored parts retain outward winding');
}
// Merged static parts still follow their moving car root, including its nonuniform transform.
compact.position.set(40, 2, -18); compact.rotation.y += 0.7;
root.position.copy(compact.position); root.rotation.copy(compact.rotation);
closeBox(new THREE.Box3().setFromObject(root, true), new THREE.Box3().setFromObject(compact, true));

const fallbackRoot = new THREE.Group();
const glassMaterial = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3 });
const glass = new THREE.Mesh(new THREE.BoxGeometry(), glassMaterial); glass.position.set(7, 2, 8);
const partial = new THREE.Mesh(new THREE.BoxGeometry(), material); partial.geometry.setDrawRange(6, 12);
const multi = new THREE.Mesh(new THREE.BoxGeometry(), [material, glassMaterial]);
fallbackRoot.add(glass, partial, multi);
const fallback = compactRigidModel(fallbackRoot);
assert.equal(fallback.children.length, 3);
assert.equal(fallback.children[0].material, glassMaterial);
assert(fallback.children[0].position.equals(glass.position), 'transparent sorting centre preserved');
assert.equal(fallback.children[1].geometry, partial.geometry, 'draw range preserved by fallback');
assert.equal(fallback.children[2].geometry.groups.length, 6, 'material groups preserved by fallback');
for (const unsupported of [new THREE.SkinnedMesh(new THREE.BoxGeometry(), material), new THREE.Group()]) {
  const specialRoot = new THREE.Group(); specialRoot.add(unsupported);
  if (unsupported.isGroup) unsupported.renderOrder = 2;
  assert.equal(compactRigidModel(specialRoot), specialRoot, 'unsupported animation/order leaves hierarchy intact');
}
const hooked = new THREE.Group(); const hookedMesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
hookedMesh.onBeforeRender = () => {}; hooked.add(hookedMesh);
assert.equal(compactRigidModel(hooked), hooked);
console.log('Rigid model: nested transforms, reflection winding, bounds, moving roots, material identity, groups/draw ranges, transparent sorting, source ownership and unsupported fallback passed.');

// Parse the actual compressed catalog assets using the shipped local decoder.
const require = createRequire(import.meta.url);
const decoderModule = { exports: {} };
const decoderCode = await readFile(new URL('../public/draco/draco_decoder.js', import.meta.url), 'utf8');
vm.runInNewContext(decoderCode, { module: decoderModule, exports: decoderModule.exports, require, process, console, __dirname: new URL('../public/draco/', import.meta.url).pathname, __filename: new URL('../public/draco/draco_decoder.js', import.meta.url).pathname, WebAssembly, TextDecoder, TextEncoder, setTimeout, clearTimeout });
const draco = await decoderModule.exports();
const dracoTypes = { Float32Array: draco.DT_FLOAT32, Int8Array: draco.DT_INT8, Int16Array: draco.DT_INT16, Int32Array: draco.DT_INT32, Uint8Array: draco.DT_UINT8, Uint16Array: draco.DT_UINT16, Uint32Array: draco.DT_UINT32 };
const loader = new GLTFLoader();
loader.setDRACOLoader({
  preload() {},
  decodeDracoFile(buffer, done, ids, types, _colorSpace, fail) {
    const decoder = new draco.Decoder(), mesh = new draco.Mesh();
    try {
      const bytes = new Int8Array(buffer);
      const status = decoder.DecodeArrayToMesh(bytes, bytes.byteLength, mesh);
      assert(status.ok(), status.error_msg());
      const geometry = new THREE.BufferGeometry();
      for (const [name, id] of Object.entries(ids)) {
        const attribute = decoder.GetAttributeByUniqueId(mesh, id), Type = globalThis[types[name]];
        const count = mesh.num_points() * attribute.num_components(), byteLength = count * Type.BYTES_PER_ELEMENT;
        const ptr = draco._malloc(byteLength);
        decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, dracoTypes[types[name]], byteLength, ptr);
        geometry.setAttribute(name, new THREE.BufferAttribute(new Type(draco.HEAPF32.buffer, ptr, count).slice(), attribute.num_components()));
        draco._free(ptr);
      }
      const count = mesh.num_faces() * 3, ptr = draco._malloc(count * 4);
      decoder.GetTrianglesUInt32Array(mesh, count * 4, ptr);
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(draco.HEAPF32.buffer, ptr, count).slice(), 1));
      draco._free(ptr);
      done(geometry);
    } catch (error) { fail(error); }
    finally { draco.destroy(mesh); draco.destroy(decoder); }
  },
});
// Textures do not affect geometry measurements; avoid browser-only image decoding in Node.
loader.register(() => ({ name: 'EXT_texture_webp', loadTexture: () => Promise.resolve(new THREE.Texture()) }));
const trafficSource = await readFile(new URL('../src/world/TrafficSystem.ts', import.meta.url), 'utf8');
const trafficResult = await build({ stdin: { contents: trafficSource + '\nexport { REAL_CAR_CATALOG };', resolveDir: new URL('../src/world/', import.meta.url).pathname, loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node', external: ['three', 'three/*'], logLevel: 'silent' });
const trafficCompiled = trafficResult.outputFiles[0].text.replace(/from "(three[^"]*)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
const { TrafficSystem, REAL_CAR_CATALOG } = await import(`data:text/javascript;base64,${Buffer.from(trafficCompiled).toString('base64')}`);
const paintTemplate = { scene: compact, width: 1.8, length: 4.5 };
const redCar = { modelHolder: new THREE.Group(), paintColor: 0xff0000 };
const blueCar = { modelHolder: new THREE.Group(), paintColor: 0x0000ff };
TrafficSystem.prototype.attachModelInstance.call({ envMap: null }, redCar, paintTemplate);
TrafficSystem.prototype.attachModelInstance.call({ envMap: null }, blueCar, paintTemplate);
const redPaint = redCar.modelHolder.children[0].children[0].material;
const bluePaint = blueCar.modelHolder.children[0].children[0].material;
assert.equal(redPaint.color.getHex(), redCar.paintColor);
assert.equal(bluePaint.color.getHex(), blueCar.paintColor);
assert.notEqual(redPaint, bluePaint);
assert.notEqual(redPaint, material);
assert.equal(material.color.getHex(), 0xffffff, 'per-car tint cannot modify the shared template');

loader.setMeshoptDecoder(MeshoptDecoder);
for (const entry of REAL_CAR_CATALOG) {
  const name = entry.id, targetLength = entry.targetLength;
  const bytes = await readFile(new URL(`../public/models/traffic/${name}.glb`, import.meta.url));
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const gltf = await loader.parseAsync(data, '');
  const template = TrafficSystem.prototype.prepareTemplate.call({ envMap: null, addBonnet: TrafficSystem.prototype.addBonnet }, gltf.scene, entry);
  const source = gltf.scene.parent;
  const original = stats(source), after = stats(template.scene);
  if (name === 'ford-mustang') {
    const panes = new Map(), headlights = [], taillights = [], paint = [];
    source.traverse(object => {
      if (!object.isMesh) return;
      if (['Glass_Clear', 'window_right', 'tintedglass'].includes(object.material.name)) panes.set(object.material.name, object.material);
      if (object.name.startsWith('headlight_')) headlights.push(object);
      if (object.name.startsWith('tailight_')) taillights.push(object);
      if (/carpaint/i.test(object.material.name)) paint.push(object.material);
    });
    assert.equal(panes.size, 3, 'all Mustang window materials are identified');
    for (const material of panes.values()) {
      assert(!material.transparent && material.opacity === 1 && material.depthWrite);
      assert.equal(material.color.getHex(), 0x0b121c, 'Mustang cabin has the same opaque privacy glass as other traffic');
    }
    assert(headlights.length && taillights.length && paint.length);
    for (const object of headlights) assert(new THREE.Box3().setFromObject(object, true).getCenter(new THREE.Vector3()).z < 0, 'Mustang nose faces -Z');
    for (const object of taillights) assert(new THREE.Box3().setFromObject(object, true).getCenter(new THREE.Vector3()).z > 0, 'Mustang tail faces +Z');
    assert(paint.every(material => material.opacity === 1 && material.color.getHex() !== 0x0b121c), 'privacy tint never blacks out Mustang body paint');
    assert(headlights.filter(object => object.material.name.startsWith('light_lens_')).every(object => object.material.color.getHex() !== 0x0b121c), 'shared lamp/window source glass is separated');
    assert(after.nodes < original.nodes / 3 && after.meshes < original.meshes, 'Mustang exporter hierarchy is compacted');
  }
  assert.equal(after.triangles, original.triangles, 'catalog triangles unchanged');
  closeBox(new THREE.Box3().setFromObject(source, true), new THREE.Box3().setFromObject(template.scene, true));
  if (name === 'bmw-m2' || name === 'mercedes-g63') {
    assert(after.nodes < original.nodes / 3, `${name} exporter hierarchy compacted`);
    assert(after.meshes < original.meshes / 2, `${name} opaque draw calls reduced`);
    assert(after.bufferBytes <= original.bufferBytes, 'largest models do not increase unique geometry storage');
  }
  const sourceMaterials = new Set();
  source.traverse(o => { if (o.isMesh) for (const material of Array.isArray(o.material) ? o.material : [o.material]) sourceMaterials.add(material); });
  template.scene.traverse(o => { if (o.isMesh) for (const material of Array.isArray(o.material) ? o.material : [o.material]) assert(sourceMaterials.has(material), 'catalog material identities preserved'); });
  const first = { modelHolder: new THREE.Group(), paintColor: 0x112233 }, second = { modelHolder: new THREE.Group(), paintColor: 0x7799aa };
  TrafficSystem.prototype.attachModelInstance.call({ envMap: null }, first, template);
  TrafficSystem.prototype.attachModelInstance.call({ envMap: null }, second, template);
  assert.equal(first.halfWidth, second.halfWidth, 'per-car dimensions preserved');
  assert(Math.abs(template.length - targetLength) < 1e-4, 'production normalization dimensions preserved');
  console.log(`${name}: ${JSON.stringify(original)} -> ${JSON.stringify(after)}`);
}
