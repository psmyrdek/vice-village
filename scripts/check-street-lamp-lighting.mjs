import assert from 'node:assert/strict';
import { build } from 'esbuild';
import * as THREE from 'three';

const result = await build({ entryPoints: ['src/world/StreetLampLighting.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['three'] });
const compiled = result.outputFiles[0].text.replace(/from "three"/g, `from ${JSON.stringify(import.meta.resolve('three'))}`);
const { StreetLampLighting, STREET_LAMP_LIGHT_BUDGET } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const lamps = Array.from({ length: 200 }, (_, i) => ({
  x: i * 52 + 4.2, z: 0, nx: 1, nz: 0, roadWidth: 6, baseY: i % 2 ? -32 : 2,
}));
const heightAt = (x, z, cross, lamp) => {
  // Synthetic drivable bridge remains solid over water; other wet/off-road samples
  // are excluded. The renderer must honor the shared query's answer in every case.
  if ((z > 4 && lamp !== lamps[1]) || Math.abs(cross) > 4) return null;
  if (Math.abs(cross) > 3 && cross < 0) return null;
  return lamp.baseY + z * .03 + (cross > 3 ? .18 : .1);
};
let samples = 0;
const lighting = new StreetLampLighting(lamps, (...args) => { samples++; return heightAt(...args); });
assert.equal(lighting.actorLights.length, STREET_LAMP_LIGHT_BUDGET);
assert.equal(STREET_LAMP_LIGHT_BUDGET, 4);
assert(lighting.actorLights.every(light => !light.castShadow));
assert.equal(lighting.pools.castShadow, false);
assert.equal(lighting.pools.material.depthWrite, false);
assert.equal(lighting.pools.material.blending, THREE.AdditiveBlending);
assert.equal(lighting.pools.material.uniforms.uNight.value, 0);
for (const uniform of ['fogColor', 'fogNear', 'fogFar', 'fogDensity']) {
  assert(uniform in lighting.pools.material.uniforms, 'fog uniforms exist for renderer refreshFogUniforms');
}
const geometry = lighting.pools.geometry, p = geometry.attributes.position, index = geometry.index;
const verticesPerLamp = 15 * 21;
let pavement = 0, bridgeOverWater = 0;
const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
for (let i = 0; i < index.count; i++) {
  const vertex = index.getX(i), lamp = lamps[Math.floor(vertex / verticesPerLamp)];
  const x = p.getX(vertex), y = p.getY(vertex), z = p.getZ(vertex);
  const cross = x - (lamp.x - (lamp.roadWidth / 2 + 1.2));
  const expectedY = heightAt(x, z, cross, lamp);
  assert.notEqual(expectedY, null, 'no referenced triangle spills onto excluded water or off-road ground');
  assert(Math.abs(y - (expectedY + .012)) < .00001, 'pool conforms to road, raised pavement and below-dam heights');
  if (cross > 3) pavement++;
  if (lamp === lamps[1] && z > 4) bridgeOverWater++;
  if (i % 3 === 0) {
    a.fromBufferAttribute(p, index.getX(i)); b.fromBufferAttribute(p, index.getX(i + 1)); c.fromBufferAttribute(p, index.getX(i + 2));
    assert(b.sub(a).cross(c.sub(a)).y > 0, 'ground light faces upward');
  }
}
assert(pavement > 0 && bridgeOverWater > 0);
const lightReferences = [...lighting.actorLights];
const positionVersion = p.version, samplesAfterBuild = samples;
let maxActive = 0;
for (let frame = 0; frame < 3600; frame++) {
  const playerX = frame * 3;
  const dayFactor = frame < 1200 ? 1 : frame < 2400 ? .2 : 0;
  lighting.update(dayFactor, playerX, 0);
  assert.equal(lighting.actorLights.length, 4);
  assert(lighting.actorLights.every((light, i) => light === lightReferences[i]), 'lights are reused rather than allocated');
  const active = lighting.actorLights.filter(light => light.intensity > 0);
  maxActive = Math.max(maxActive, active.length);
  if (dayFactor === 1) {
    assert.equal(lighting.pools.visible, false);
    assert.equal(active.length, 0, 'ground and actor illumination off in daylight');
  } else {
    assert(lighting.pools.visible);
    assert(lighting.pools.material.uniforms.uNight.value > 0);
    for (const light of active) {
      assert(Math.abs(light.position.x - playerX) < 71, 'actor lighting follows nearest poles throughout route');
      assert(light.intensity <= 22 && light.intensity > 0);
      assert(light.position.y < 0 || light.position.y < 9, 'below-dam and ordinary fixture height retained');
    }
  }
}
lighting.update(0, -10000, 0);
assert(lighting.actorLights.every(light => light.intensity === 0), 'leaving lamps ends actor light effect');
lighting.update(1, 0, 0);
assert.equal(lighting.pools.visible, false, 'return to day ends ground illumination');
assert.equal(p.version, positionVersion, 'no per-frame vertex uploads');
assert.equal(samples, samplesAfterBuild, 'surface queries happen only while building static pools');
geometry.dispose(); lighting.pools.material.dispose();
console.log(`Street lamps: 200 fixtures -> one pool draw + ${STREET_LAMP_LIGHT_BUDGET} reused shadowless actor lights; pavement/bridge/water/below-dam geometry, night/day reset, fog uniforms, upward winding and zero runtime surface resampling passed (max ${maxActive} active nearby).`);

// Exercise the real map placement path without constructing the full browser world.
const worldBuild = await build({ entryPoints: ['src/world/ZarzeczeWorld.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['three', 'three/*'], logLevel: 'silent' });
const worldCompiled = worldBuild.outputFiles[0].text.replace(/from "(three[^"]*)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
const { ZarzeczeWorld } = await import(`data:text/javascript;base64,${Buffer.from(worldCompiled).toString('base64')}`);
const world = Object.create(ZarzeczeWorld.prototype);
world.group = new THREE.Group(); world.staticScenery = new THREE.Group(); world.streetLampBulbMats = [];
world.buildStreetLamps();
const realLighting = world.streetLighting;
assert.equal(realLighting.actorLights.length, 4);
assert(realLighting.actorLights.every(light => light.parent === world.group), 'reassigned lights stay outside frozen scenery');
assert.equal(realLighting.pools.parent, world.staticScenery);
const fixtures = (world.staticScenery.children.length - 1) / 2;
assert(fixtures > 4, 'production map exercises more lamps than real-light budget');
assert.equal(world.streetLampBulbMats.length, 1, 'all static bulbs share one day/night material');
assert(realLighting.pools.geometry.index.count > 0);
const positionSamples = realLighting.pools.geometry.attributes.position.count;
assert.equal(positionSamples, fixtures * 315, 'every placed lamp receives a ground-pool grid');
console.log(`Production map: ${fixtures} existing lanterns -> one ${realLighting.pools.geometry.index.count / 3}-triangle pool mesh, four dynamic actor lights, one shared bulb material.`);
realLighting.pools.geometry.dispose(); realLighting.pools.material.dispose();
