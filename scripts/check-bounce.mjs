import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { DataUtils } from 'three';

const { outputFiles } = await build({
  entryPoints: ['src/world/localIrradiance.ts'], platform: 'node', bundle: true, write: false, format: 'esm',
});
const { LocalIrradiance, localLightMap, lightOrigin, LIGHT_SPAN } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);
const scene = new LocalIrradiance();
function read(x, z) {
  const offset = (z * LIGHT_SPAN + x) * 4;
  return Array.from(localLightMap.image.data.slice(offset, offset + 4), DataUtils.fromHalfFloat);
}
for (const angle of [0, Math.PI / 2, Math.PI / 4]) {
  const c = Math.cos(angle), s = Math.sin(angle);
  scene.begin();
  scene.wall(64.5, 64.5, 4, 7, c, s, -8, 6);
  scene.publish(0, 0);
  for (const sign of [-1, 1]) {
    const sample = r => read(64 + sign * Math.round(r * c), 64 - sign * Math.round(r * s));
    const [weight, nx, nz, altitude] = sample(6);
    assert.ok(weight > sample(10)[0] && sample(10)[0] > 0);
    assert.ok(Math.abs(nx / weight - sign * c) < 0.002);
    assert.ok(Math.abs(nz / weight + sign * s) < 0.002);
    assert.equal(altitude / weight, -8);
    assert.equal(sample(17)[0], 0);
  }
}
scene.begin();
scene.crown(5.5, 5.5, 4, 12, 680);
assert.equal(read(5, 5)[0], 0, 'pending tile must not change the live texture');
scene.publish(400, -7250);
assert.deepEqual(lightOrigin.toArray(), [400, -7250, 1 / LIGHT_SPAN]);
const [shade, x, z, y] = read(5, 5);
assert.ok(shade > read(8, 5)[0] && x === 0 && z === 0);
assert.ok(Math.abs(y / shade - (680 + 12 * 0.72)) < 1);
assert.deepEqual(read(68, 60), [0, 0, 0, 0]);
console.log('Local light checks passed for rotated walls, signed heights, trees and tile replacement.');

function porch(i, j) {
  return read(i + (j % 2) * 64, LIGHT_SPAN + Math.floor(j / 2));
}
scene.begin();
scene.porch(65, 63, 24, 0);
scene.porch(65, 71, 29, Math.PI);
scene.publish(0, 0);
assert.deepEqual(porch(32, 31), [65, 63, 24, 4]);
assert.equal(porch(32, 32)[2], 24);
assert.equal(porch(32, 34)[2], 29);
assert.equal(porch(32, 30)[3], 0);
assert.equal(porch(32, 36)[3], 0);
scene.begin();
scene.publish(0, 0);
assert.equal(porch(32, 31)[3], 0);
console.log('Doorway grid passed both row parities, direction, nearest source and reset.');
