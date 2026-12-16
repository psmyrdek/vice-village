import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadPhysics } from './physics.mjs';
import { parseScenario, simulate } from './scenario.mjs';
import { vehicleDrives } from './vehicle-drives.js';

const start = performance.now();
const physicsWorld = await loadPhysics();
const ready = performance.now();
const vehicles = ['mtb', 'roadbike', 'car'];
export const drives = await vehicleDrives(vehicles, physicsWorld());
const first = performance.now();
assert.equal(drives.length, 24);
const repeat = await vehicleDrives(vehicles, physicsWorld());
const second = performance.now();
assert.deepEqual(repeat, drives, 'Two runs with identical inputs diverged');
const failures = drives.filter(r => r.failures.length);
console.log(`World ready in ${Math.round(ready - start)} ms. 24 drives in ${Math.round(first - ready)} ms, repeat in ${Math.round(second - first)} ms.`);
for (const row of failures) console.error('FAIL', row.vehicle, row.name, row.failures.join(', '));

const world = physicsWorld();
// Positive control for the kerb sweep. The second Szus tabletop still
// launches a coasting MTB at the lip, with no jump button or speed bump.
for (const hz of [30, 60, 120]) {
  const request = parseScenario(new URLSearchParams({
    vehicle: 'mtb', pos: '-3025.73,-8218.667,-83.73', speed: 30, hz, tick: hz * 2,
  }));
  const { samples, sample } = simulate(world, request);
  const launch = samples.findIndex(s => s.airborne) / hz;
  assert(launch > 0.35 && launch < 0.7 && !sample.airborne, `Szus launch and landing at ${hz} Hz`);

  for (const { pos } of drives.filter(r => r.vehicle === 'car' && (r.name === 'uphill' || r.name === 'downhill'))) {
    const hold = parseScenario(new URLSearchParams({ vehicle: 'car', pos, hz, tick: hz, handbrake: 1 }));
    const stopped = simulate(world, hold);
    assert(stopped.samples.every(s => s.x === pos[0] && s.z === pos[1]), `Car rolled while braked at ${hz} Hz`);
  }
}

// Locate the actual pavement edge rather than guessing a start offset for each angle.
let lo = -6, hi = -7.6;
for (let i = 0; i < 16; i++) {
  const z = (lo + hi) / 2;
  world.apply({ vehicle: 'mtb', pos: [167, z, 0], weather: 'clear', time: 14 });
  if (world.ride().pavement) hi = z;
  else lo = z;
}
const suite = [];
const sweepStart = performance.now();
for (const vehicle of vehicles) {
  for (const speed of [5, 10, 15, 20, 25, 30]) {
    for (const angle of [15, 30, 45, 90]) {
      const heading = -85.3 + angle;
      const a = heading * Math.PI / 180;
      const pos = [167 + 0.4 * Math.sin(a), hi + 0.4 * Math.cos(a), heading];
      for (const weather of ['clear', 'storm']) {
        for (const hz of [30, 60, 120]) {
          const params = new URLSearchParams({ vehicle, pos, weather, speed, hz, tick: hz });
          const { samples } = simulate(world, parseScenario(params));
          const hit = samples.findIndex(s => s.pavement);
          const peak = samples.reduce((a, b) => a.gap > b.gap ? a : b);
          const jumped = samples.some(s => s.airborne) || peak.gap >= 0.2;
          const valid = hit > 0 && samples[0].road && samples.every(s => Number.isFinite(s.gap) && !s.water);
          const tick = jumped ? samples.indexOf(peak) : Math.max(0, hit);
          params.set('tick', tick);
          suite.push({ vehicle, speed, angle, weather, hz, hit, valid, jumped,
            peakCm: Math.round(peak.gap * 100), frame: '/frame.png?' + params });
        }
      }
    }
  }
}
assert.equal(suite.length, 432);
const invalid = suite.filter(r => !r.valid).length;
const jumps = suite.filter(r => r.valid && r.jumped);
console.log(`432 kerb crossings in ${Math.round(performance.now() - sweepStart)} ms. ${invalid} missed or invalid, ${jumps.length} launches.`);
for (const vehicle of vehicles) {
  const issues = jumps.filter(r => r.vehicle === vehicle);
  if (issues.length) console.log(vehicle, issues.length, 'launches, worst', Math.max(...issues.map(r => r.peakCm)), 'cm');
}

// No tyre is ever in the ground (src/vehicle/groundHold.ts): roads, verges, kerbs, meadows and
// banks all over the map, at town and at top speed, steering.
const SUNK = 0.002;
let deepest = { sunk: -Infinity };
let ticks = 0;
for (const vehicle of vehicles) {
  for (const [x, z] of [[-418, 700], [167, 2], [-1669, -7836], [-1541, -7704], [-2296, -8564], [2195, -2285], [2270, 1556], [2809, -4587], [-600, 2333], [4020, -1081]]) {
    for (const heading of [0, 60, 120, 180, 240, 300]) for (const [speed, steer] of [[20, 0.3], [50, 0], [vehicle === 'car' ? 150 : 70, -0.1]]) for (const hz of [30, 60]) {
      const params = new URLSearchParams({ vehicle, pos: [x, z, heading], speed, steer, hz, tick: hz * 4, throttle: 1 });
      for (const s of simulate(world, parseScenario(params)).samples) {
        ticks++;
        if (s.sunk > deepest.sunk) deepest = { vehicle, start: [x, z, heading], speed, hz, x: s.x, z: s.z, sunk: s.sunk };
      }
    }
  }
}
console.log(`${ticks} ticks over 1080 rough drives: deepest tyre ${(deepest.sunk * 100).toFixed(2)} cm in the ground.`);
if (deepest.sunk > SUNK) console.error('FAIL a tyre is in the ground', JSON.stringify(deepest));
mkdirSync('.vv-debug', { recursive: true });
writeFileSync('.vv-debug/physics.json', JSON.stringify({ drives, suite }, null, 2) + '\n');
if (failures.length || invalid || jumps.length || deepest.sunk > SUNK) process.exitCode = 1;
