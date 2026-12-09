import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as THREE from 'three';

// Run the actual builder against the same builder without batching, including real DEM heights.
const source = await readFile(new URL('../src/world/RiverAndBridgeBuilder.ts', import.meta.url), 'utf8');
async function loadBuilder(batched) {
  const contents = (batched ? source : source.replaceAll('  batchStaticBoxes(g);', '')) + '\nexport { buildTresnaDam };';
  const result = await build({
    stdin: { contents, loader: 'ts', resolveDir: fileURLToPath(new URL('../src/world/', import.meta.url)) },
    bundle: true, write: false, format: 'esm', platform: 'node',
    plugins: [{ name: 'shared-three', setup(b) {
      b.onResolve({ filter: /^three$/ }, () => ({ path: import.meta.resolve('three'), external: true }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const [before, after] = await Promise.all([loadBuilder(false), loadBuilder(true)]);
const core = JSON.parse(await readFile(new URL('../src/world/osmZarzecze.json', import.meta.url), 'utf8')).bridges;
const streamed = [];
for (const name of await readdir(new URL('../public/chunks/', import.meta.url))) {
  if (!/^c_.*\.json$/.test(name)) continue;
  const chunk = JSON.parse(await readFile(new URL(`../public/chunks/${name}`, import.meta.url), 'utf8'));
  streamed.push(...(chunk.bridges ?? []));
}
function stats(root) {
  let nodes = 0, meshes = 0, bufferBytes = 0;
  const geometries = new Set();
  const triangles = new Map();
  root.traverse(object => {
    nodes++;
    if (!object.isMesh) return;
    meshes++;
    if (!geometries.has(object.geometry)) {
      geometries.add(object.geometry);
      for (const attribute of Object.values(object.geometry.attributes)) bufferBytes += attribute.array.byteLength;
      bufferBytes += object.geometry.index.array.byteLength;
    }
    if (object.isInstancedMesh) bufferBytes += object.instanceMatrix.array.byteLength;
    const mat = object.material;
    const key = `${mat.color.getHex()}:${mat.roughness}:${mat.metalness}:${object.castShadow}:${object.receiveShadow}`;
    triangles.set(key, (triangles.get(key) ?? 0) + object.geometry.index.count / 3 * (object.isInstancedMesh ? object.count : 1));
  });
  return { nodes, meshes, triangles, bufferBytes };
}
function verify(label, makeBefore, makeAfter, bridges) {
  let oldNodes = 0, newNodes = 0, oldMeshes = 0, newMeshes = 0, oldBytes = 0, newBytes = 0;
  for (const bridge of bridges) {
    const a = makeBefore(bridge), b = makeAfter(bridge);
    const aStats = stats(a), bStats = stats(b);
    assert.deepEqual(bStats.triangles, aStats.triangles, `${label}: triangles/materials/shadow flags preserved`);
    const aBounds = new THREE.Box3().setFromObject(a), bBounds = new THREE.Box3().setFromObject(b);
    if (!aBounds.isEmpty()) {
      for (const end of ['min', 'max']) {
        assert(aBounds[end].distanceTo(bBounds[end]) < .003, `${label}: world bounds preserved`);
      }
      if (bridge?.points?.length >= 2) {
        const p = bridge.points[0], q = bridge.points.at(-1);
        for (const t of [.1, .5, .9]) {
          const ray = new THREE.Raycaster(new THREE.Vector3(p[0] + (q[0] - p[0]) * t, 1000, p[1] + (q[1] - p[1]) * t), new THREE.Vector3(0, -1, 0));
          const oldHits = ray.intersectObject(a), newHits = ray.intersectObject(b);
          assert.equal(newHits.length > 0, oldHits.length > 0, `${label}: deck remains present`);
          if (oldHits.length) assert(Math.abs(oldHits[0].distance - newHits[0].distance) < .003, `${label}: deck surface unchanged`);
        }
      }
    }
    oldNodes += aStats.nodes; newNodes += bStats.nodes;
    oldMeshes += aStats.meshes; newMeshes += bStats.meshes;
    oldBytes += aStats.bufferBytes; newBytes += bStats.bufferBytes;
    // Streamed disposal must release each instance buffer and owned geometry without touching materials.
    b.traverse(object => {
      if (object.isInstancedMesh) object.dispose();
      if (object.isMesh) object.geometry.dispose();
    });
    a.traverse(object => { if (object.isMesh) object.geometry.dispose(); });
  }
  assert(newMeshes < oldMeshes / 4, `${label}: substantial mesh reduction`);
  console.log(`${label} (${bridges.length}): nodes ${oldNodes} -> ${newNodes}; meshes ${oldMeshes} -> ${newMeshes}; buffer bytes ${oldBytes} -> ${newBytes}; bounds, triangles, shadow flags and deck raycasts preserved`);
}
verify('Core bridges', before.buildBridgeMesh, after.buildBridgeMesh, core);
verify('Streamed bridges', before.buildBridgeMesh, after.buildBridgeMesh, streamed);
verify('Tresna dam', () => before.buildTresnaDam(), () => after.buildTresnaDam(), [null]);
