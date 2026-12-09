import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import * as THREE from 'three';

// Landmark signs use canvas textures; collision/geometry checks need no image renderer.
const context = new Proxy({}, {
  get(_target, key) {
    if (key === 'measureText') return () => ({ width: 100 });
    if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
    return () => {};
  },
  set() { return true; },
});
globalThis.document = { createElement: () => ({ width: 512, height: 512, getContext: () => context }) };

const source = await readFile(new URL('../src/world/BuildingBuilder.ts', import.meta.url), 'utf8');
const previous = source
  .replace("addMeshFootprintColliders(colliders, plinth, 'OSP Zarzecze');", "addRotatedCollider(colliders, x, z, w + 0.8, d + 0.8, faceAngle, 'OSP Zarzecze');")
  .replace("addMeshFootprintColliders(colliders, tower, 'OSP Zarzecze');", '')
  .replace("addMeshFootprintColliders(colliders, plinth, 'T-REX');", "addRotatedCollider(colliders, x, z, w + 0.8, d + 1.0, faceAngle, 'T-REX');");
assert.notEqual(previous, source, 'before-case restores the two original enclosing boxes');
async function load(contents) {
  const result = await build({
    stdin: {
      contents: contents + '\nexport {DINO_OSP_PLAZA,OSM_BUILDINGS,ROADS,LANDMARKS} from "./mapData";',
      resolveDir: new URL('../src/world/', import.meta.url).pathname, loader: 'ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'node', external: ['three'],
  });
  const compiled = result.outputFiles[0].text.replace(/from "three"/g, `from ${JSON.stringify(import.meta.resolve('three'))}`);
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}
const beforeModule = await load(previous), afterModule = await load(source);
const make = m => m.buildZarzeczeBuildings(m.OSM_BUILDINGS, m.ROADS, m.LANDMARKS);
const before = make(beforeModule), after = make(afterModule);
// Restore the old broad envelope specifically for the injected landmark mutation.
for (const c of before.colliders) if (c.label === 'OSP Zarzecze' || c.label === 'T-REX') delete c.oriented;
after.group.updateMatrixWorld(true);
const labels = new Set(['OSP Zarzecze', 'T-REX']);
const beforeHero = before.colliders.filter(c => labels.has(c.label));
const afterHero = after.colliders.filter(c => labels.has(c.label));
assert.equal(beforeHero.length, 2);
assert(afterHero.length < 140, 'precise plaza collision stays bounded, rather than adding thousands of colliders');
assert.deepEqual(after.colliders.filter(c => !labels.has(c.label)), before.colliders.filter(c => !labels.has(c.label)), 'unrelated scenery collision remains identical');

const distanceToBox = (x, z, c) => Math.hypot(Math.max(c.minX - x, 0, x - c.maxX), Math.max(c.minZ - z, 0, z - c.maxZ));
const freeAt = (colliders, x, z, radius = 0) => colliders.every(c => distanceToBox(x, z, c) > radius);
for (const [label, u, v] of [['T-REX', 2, 11], ['OSP Zarzecze', 20, 38]]) {
  const [x, z] = afterModule.DINO_OSP_PLAZA.toWorld(u, v);
  assert(!freeAt(before.colliders, x, z), `${label}: regression point hit an invisible enclosing-box corner before`);
  assert(freeAt(after.colliders, x, z, 0.55), `${label}: walker/bike-sized circle can traverse the open paving`);
  for (let heading = 0; heading < Math.PI * 2; heading += Math.PI / 8) {
    for (const along of [-1.25, 0, 1.25]) {
      assert(freeAt(after.colliders, x + Math.sin(heading) * along, z + Math.cos(heading) * along, 0.95), `${label}: a car fits across the former blocker at every heading`);
    }
  }
  console.log(`${label}: formerly blocked open plaza (${x.toFixed(2)}, ${z.toFixed(2)}) is clear for walking, bikes and car footprints`);
}

// Validate against the rendered ground-level solids, not guessed landmark radii.
const solids = new Map();
for (const [label, id, plinthWidth] of [['OSP Zarzecze', 'way-198736242', 16.2], ['T-REX', 'way-1285863579', 21.12]]) {
  const landmark = afterModule.LANDMARKS.find(l => l.id === id);
  const root = after.group.children.find(c => Math.hypot(c.position.x - landmark.x, c.position.z - landmark.z) < 0.01);
  assert(root, `${label}: actual rendered hero found`);
  const meshes = root.children.filter(c => c.isMesh && (
    Math.abs(c.geometry.parameters?.width - plinthWidth) < 1e-6 ||
    (label === 'OSP Zarzecze' && c.geometry.parameters?.width === 3.2 && c.geometry.parameters?.height === 12.6)
  ));
  assert.equal(meshes.length, label === 'OSP Zarzecze' ? 2 : 1);
  solids.set(label, meshes.map(mesh => {
    mesh.geometry.computeBoundingBox();
    return { mesh, inverse: mesh.matrixWorld.clone().invert(), bounds: mesh.geometry.boundingBox };
  }));
  const colliders = afterHero.filter(c => c.label === label);
  for (const { mesh, bounds } of solids.get(label)) {
    const size = bounds.getSize(new THREE.Vector3());
    const nx = Math.ceil(size.x / 0.25), nz = Math.ceil(size.z / 0.25);
    for (let ix = 0; ix <= nx; ix++) {
      for (let iz = 0; iz <= nz; iz++) {
        const p = new THREE.Vector3(bounds.min.x + size.x * ix / nx, 0, bounds.min.z + size.z * iz / nz).applyMatrix4(mesh.matrixWorld);
        assert(colliders.some(c => distanceToBox(p.x, p.z, c) < 1e-7), `${label}: every wall/plinth/tower footprint point remains solid`);
      }
    }
  }
}
let excess = 0;
for (const collider of afterHero) {
  for (const x of [collider.minX, collider.maxX]) {
    for (const z of [collider.minZ, collider.maxZ]) {
      const distance = Math.min(...solids.get(collider.label).map(({ inverse, bounds }) => {
        const local = new THREE.Vector3(x, 0, z).applyMatrix4(inverse);
        return Math.hypot(Math.max(bounds.min.x - local.x, 0, local.x - bounds.max.x), Math.max(bounds.min.z - local.z, 0, local.z - bounds.max.z));
      }));
      excess = Math.max(excess, distance);
    }
  }
}
assert(excess < 0.4, 'slice approximation cannot recreate metre-scale invisible corner wedges');
console.log(`Plaza colliders: ${beforeHero.length} -> ${afterHero.length}; full building/tower footprints preserved; maximum conservative corner excess ${excess.toFixed(3)} m; all unrelated building colliders identical.`);
