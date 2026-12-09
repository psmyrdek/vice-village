import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import * as THREE from 'three';

// Exercise the real factories without the browser-only image/canvas loading stage.
const source = await readFile(new URL('../src/world/Vegetation.ts', import.meta.url), 'utf8');
const result = await build({ stdin: { contents: source + '\nexport { createGrass, createBushes, createReeds, GRASS_LAYERS, MOBILE_GRASS_LAYERS, MOBILE_BUSH_LIMIT, MOBILE_REED_LIMIT, MASK_RES };', resolveDir: new URL('../src/world/', import.meta.url).pathname, loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node', external: ['three', 'three/*'], logLevel: 'silent' });
const compiled = result.outputFiles[0].text.replace(/from "(three[^"]*)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
const { createGrass, createBushes, createReeds, GRASS_LAYERS, MOBILE_GRASS_LAYERS, MOBILE_BUSH_LIMIT, MOBILE_REED_LIMIT, MASK_RES } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const uniforms = { uCam: { value: new THREE.Vector2() }, uTime: { value: 0 }, uWind: { value: new THREE.Vector2() } };
const mask = new THREE.DataTexture(), height = new THREE.DataTexture();
const desktop = createGrass(mask, height, uniforms), mobile = createGrass(mask, height, uniforms, MOBILE_GRASS_LAYERS);
assert.equal(desktop.geometry.instanceCount, 35756, 'desktop wrapped-grid budget unchanged');
assert(mobile.geometry.instanceCount <= desktop.geometry.instanceCount * .35, 'mobile submits at least 65% fewer full tuft shader invocations');
assert.deepEqual(mobile.geometry.attributes.position.array, desktop.geometry.attributes.position.array, 'tuft blades, flowers and seed stalks retain their original shape');
assert.deepEqual(mobile.geometry.attributes.aKind.array, desktop.geometry.attributes.aKind.array);
const shader = mesh => {
  const compiled = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
  mesh.material.onBeforeCompile(compiled, {});
  return compiled;
};
const desktopShader = shader(desktop), mobileShader = shader(mobile);
assert.equal(mobileShader.vertexShader, desktopShader.vertexShader, 'mask/terrain placement and wind shader remain identical');
assert.equal(mobileShader.fragmentShader, desktopShader.fragmentShader, 'material/light/night appearance shader unchanged');
assert.equal(mobileShader.uniforms.uMask.value, mask);
assert.equal(mobileShader.uniforms.uHeight.value, height);
assert.equal(mobileShader.uniforms.uCam, uniforms.uCam);
assert.equal(mobileShader.uniforms.uWind, uniforms.uWind);
for (const [mesh, layers] of [[desktop, GRASS_LAYERS], [mobile, MOBILE_GRASS_LAYERS]]) {
  const grid = mesh.geometry.attributes.aGrid, layer = mesh.geometry.attributes.aLayer;
  for (let i = 0; i < grid.count; i++) {
    const cell = grid.getZ(i), period = grid.getW(i), fadeStart = layer.getX(i), radius = layer.getY(i);
    assert(cell > 0 && fadeStart > 0 && fadeStart < radius);
    assert(period + .00001 >= 2 * (radius + cell), 'wrap grid covers fade-out edge plus cell jitter');
    assert(layers.some(profile => Math.abs(profile.cell - cell) < .00001 && profile.radius === radius));
  }
  assert.equal(mesh.castShadow, false);
  assert.equal(mesh.receiveShadow, true);
}
const trianglesPerTuft = desktop.geometry.attributes.position.count / 3;
console.log(`Grass: desktop ${desktop.geometry.instanceCount} tufts / ${desktop.geometry.instanceCount * trianglesPerTuft} submitted triangles -> mobile ${mobile.geometry.instanceCount} / ${mobile.geometry.instanceCount * trianglesPerTuft} (${(100 * (1 - mobile.geometry.instanceCount / desktop.geometry.instanceCount)).toFixed(1)}% less); identical tuft, height/mask/wind/light shaders.`);

const combined = new Uint8Array(MASK_RES * MASK_RES * 4), exclusion = new Uint8ClampedArray(combined.length);
for (let i = 0; i < combined.length; i += 4) { combined[i] = 255; combined[i + 1] = 220; }
const masks = { combined, exclusion };
const desktopBushes = createBushes(masks), mobileBushes = createBushes(masks, MOBILE_BUSH_LIMIT);
const desktopReeds = createReeds(masks, uniforms), mobileReeds = createReeds(masks, uniforms, MOBILE_REED_LIMIT);
assert(mobileBushes.count < desktopBushes.count);
assert(mobileReeds.count < desktopReeds.count);
assert(mobileBushes.count <= MOBILE_BUSH_LIMIT && mobileReeds.count <= MOBILE_REED_LIMIT);
assert.equal(mobileBushes.geometry.attributes.position.count, desktopBushes.geometry.attributes.position.count);
assert.equal(mobileReeds.geometry.attributes.position.count, desktopReeds.geometry.attributes.position.count);
assert.equal(mobileReeds.material.customProgramCacheKey(), desktopReeds.material.customProgramCacheKey());
// Masks, rather than a reduced-quality bypass, remain the authority for exclusion.
combined.fill(0);
const excludedBushes = createBushes(masks, MOBILE_BUSH_LIMIT);
assert.equal(excludedBushes.count, 0, 'no shrubs on excluded ground');
exclusion.fill(255);
const excludedReeds = createReeds(masks, uniforms, MOBILE_REED_LIMIT);
assert.equal(excludedReeds.count, 0, 'no reeds in roads/buildings/beach exclusions');
console.log(`Factory budgets: bushes ${desktopBushes.count} -> ${mobileBushes.count}; shoreline reeds ${desktopReeds.count} -> ${mobileReeds.count}; geometry/shader fidelity and hard-mask exclusions retained.`);
for (const mesh of [desktop, mobile, desktopBushes, mobileBushes, desktopReeds, mobileReeds, excludedBushes, excludedReeds]) {
  mesh.geometry.dispose(); mesh.material.dispose(); if (mesh.isInstancedMesh) mesh.dispose();
}
mask.dispose(); height.dispose();
