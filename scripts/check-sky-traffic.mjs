import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Flights use the terrain and shoreline under the player. Load the same ground
// data as the route builder before evaluating SkyTrafficSystem and mapData.
const root = fileURLToPath(new URL('../', import.meta.url));
const bundled = await build({
  stdin: {
    contents: "import './scripts/terrain-data-node.mjs'; export { SkyTrafficSystem } from './src/world/SkyTrafficSystem.ts';",
    resolveDir: root,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
globalThis.__VV_ROOT = root;
const { SkyTrafficSystem } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64'));

// The helicopter root stays in the scene (its searchlight must not drop out of the light count);
// only its body parts are hidden between flights, so "shown" means any non-searchlight part is visible.
const helicopterShown = helicopter =>
  helicopter.root.visible && helicopter.root.children.some(part => part !== helicopter.searchlight && part.visible);
const isShown = (system, root) => root === system.helicopter.root ? helicopterShown(system.helicopter) : root.visible;

const visibleAircraft = system => [
  ...system.airliners.map(plane => plane.root),
  system.helicopter.root, system.glider.root, system.propPlane.root,
].filter(root => isShown(system, root));

const random = Math.random;
try {
  let seed = 1729;
  Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32);
  for (const isNight of [false, true]) {
    const system = new SkyTrafficSystem();
    const initialWait = system.nextFlightIn;
    assert(initialWait >= 44.9 && initialWait <= 75);
    assert.equal(visibleAircraft(system).length, 0, 'no aircraft swarm on launch');
    let previous = null, lastEnd = null, firstAt = null;
    const gaps = [], kinds = new Set();
    let starts = 0;
    for (let frame = 0; frame < 36000; frame++) {
      const time = frame / 10;
      system.update(.1, time, isNight);
      const flight = system.activeFlight;
      const visible = visibleAircraft(system);
      assert.equal(visible.length, flight ? 1 : 0, 'one shared aircraft limit');
      for (const root of visible) assert(root.position.toArray().every(Number.isFinite));
      if (flight && !previous) {
        starts++;
        firstAt ??= time;
        kinds.add(flight.kind);
        if (lastEnd !== null) gaps.push(time - lastEnd);
        if (isNight) assert(['airliner', 'helicopter'].includes(flight.kind), 'no new soaring/sightseeing at night');
      }
      if (!flight && previous) lastEnd = time;
      if (flight?.kind !== 'helicopter') {
        assert.equal(system.helicopter.searchlight.intensity, 0, 'inactive helicopter cannot light the ground');
        assert.equal(system.helicopter.searchlightBeam.visible, false);
      }
      previous = flight;
    }
    assert(firstAt >= 44.9 && firstAt <= 75.1);
    assert(gaps.every(gap => gap >= 119.9 && gap <= 240.2), '2–4 quiet minutes between passes');
    assert(starts >= 10 && starts <= 22, 'aircraft remain occasional over a whole hour');
    assert(system.hawks.every(hawk => hawk.root.visible === !isNight), 'bird behaviour is preserved');
    console.log(`${isNight ? 'Night' : 'Day'}: ${starts} passes/hour, max 1 aircraft, ${Math.min(...gaps).toFixed(1)}–${Math.max(...gaps).toFixed(1)} s quiet gaps; ${[...kinds].join(', ')}`);
  }

  // Aircraft complete their paths, and an airliner never wraps across the sky.
  Math.random = () => 0;
  const airliner = new SkyTrafficSystem();
  airliner.nextFlightIn = 0;
  airliner.update(.1, 0, false);
  const plane = airliner.airliners[0];
  let previousPosition = plane.trackPos;
  for (let i = 1; i < 500; i++) {
    airliner.update(.1, i / 10, false);
    if (plane.root.visible) {
      assert(plane.trackPos >= previousPosition);
      previousPosition = plane.trackPos;
    }
  }
  assert.equal(plane.root.visible, false);
  for (let i = 0; i < 140; i++) airliner.update(.1, 50 + i / 10, false);
  assert(plane.contrails.every(puff => !puff.mesh.visible), 'contrails finish fading during cooldown');

  // Dusk does not teleport an existing glider away; it finishes and no new one launches.
  Math.random = () => .6;
  const glider = new SkyTrafficSystem();
  glider.nextFlightIn = 0;
  glider.update(.1, 0, false);
  assert.equal(glider.activeFlight.kind, 'glider');
  glider.update(.1, .1, true);
  assert(glider.glider.root.visible);
  for (let i = 0; i < 600; i++) glider.update(.1, i / 10, true);
  assert.equal(glider.activeFlight, null);
  assert.equal(glider.glider.root.visible, false);

  for (const [kind, roll, duration] of [['helicopter', .3, 78], ['prop', .9, 68]]) {
    Math.random = () => roll;
    const system = new SkyTrafficSystem();
    system.nextFlightIn = 0;
    system.update(.1, 0, false);
    assert.equal(system.activeFlight.kind, kind);
    const root = kind === 'helicopter' ? system.helicopter.root : system.propPlane.root;
    assert(Math.hypot(root.position.x, root.position.z) > 800, 'arrives from the distance');
    for (let i = 1; i < duration * 10; i++) system.update(.1, i / 10, false);
    assert(Math.hypot(root.position.x, root.position.z) > 800, 'departs into the distance');
    system.update(.1, duration, false);
    system.update(.1, duration + .1, false); // tolerate one frame of floating-point drift
    assert.equal(isShown(system, root), false);
  }
  Math.random = () => .9;
  const nightHelicopter = new SkyTrafficSystem();
  nightHelicopter.nextFlightIn = 0;
  for (let i = 0; i < 50; i++) nightHelicopter.update(.1, i / 10, true);
  assert.equal(nightHelicopter.activeFlight.kind, 'helicopter');
  assert(nightHelicopter.helicopter.searchlight.intensity > 1000, 'active rescue helicopter lights the ground at night');
  for (let i = 50; i < 800; i++) nightHelicopter.update(.1, i / 10, true);
  assert.equal(nightHelicopter.helicopter.searchlight.intensity, 0);
  console.log('PASS: startup, shared limit, cooldown, night selection, dusk transition, approaches, departures, contrails, inactive lights and birds');
} finally {
  Math.random = random;
}
