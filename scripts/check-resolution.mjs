import assert from 'node:assert/strict';
import { ResolutionGovernor, QUALITY, mobileBuffers } from '../src/quality.ts';

const phone = () => new ResolutionGovernor({ ...QUALITY, minPixelRatio: 0.85, maxPixelRatio: 1.5 }, 3);
const feed = (governor, count, cadence, steady = true) => {
  const changes = [];
  for (let i = 0; i < count; i++) {
    const next = governor.sample(cadence[i % cadence.length], steady);
    if (next !== null) changes.push(next);
  }
  return changes;
};

// A real refresh cap restores the same resolution once, and can end in play.
const lowPower = phone();
assert.deepEqual(feed(lowPower, 300, [33, 34, 33]), [1.2, 1.5]);
assert.deepEqual(feed(lowPower, 120, [1000 / 60]), []);
assert.deepEqual(feed(lowPower, 90, [25]), [1.2]);

// Missed refreshes are not a frame cap even at the exact same average.
assert.deepEqual(feed(phone(), 91, [1000 / 60, 50]), [1.2]);
const heavy = phone();
assert.deepEqual(feed(heavy, 50, [40]), [1.2]);
assert.deepEqual(feed(heavy, 120, [33, 34, 33]), [0.96, 1.2]);

// Discard chunk stalls, but keep the ordinary frames between them.
assert.deepEqual(feed(phone(), 100, [25, 25, 25, 25, 150]), [1.2]);
const jumps = phone();
assert.deepEqual(feed(jumps, 40, [25]), []);
assert.deepEqual(feed(jumps, 120, [40], false), []);
assert.deepEqual(feed(jumps, 40, [25]), []);
jumps.pin(true);
assert.deepEqual(feed(jumps, 200, [50]), []);
jumps.pin(null);
assert.deepEqual(feed(jumps, 200, [50]), [1.2, 0.96, 0.85]);
const portrait = mobileBuffers(390, 844, false);
assert.equal(portrait, mobileBuffers(844, 390, false));
assert.equal(mobileBuffers(1024, 768, false).maxPixelRatio, 1.5);
assert.equal(mobileBuffers(390, 844, true).maxPixelRatio, 1.1);
assert.equal(new ResolutionGovernor(portrait, 1).pixelRatio, 1);
const retina = new ResolutionGovernor(portrait, 3);
assert.equal(retina.pixelRatio, 2);
assert.deepEqual(feed(retina, 300, [25]), [1.6, 1.35]);
assert.deepEqual(feed(retina, 540, [17]), [1.69]);
assert.deepEqual(feed(retina, 160, [25]), [1.35]);
assert.deepEqual(feed(retina, 1800, [17]), []);
assert.deepEqual(feed(retina, 2400, [17]), [1.69, 2]);
assert.deepEqual(feed(new ResolutionGovernor(portrait, 3), 300, [33, 34, 33]), [1.6, 2]);
console.log('Resolution governor checks passed');
