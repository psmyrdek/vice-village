import assert from 'node:assert/strict';
import { ResolutionGovernor, QUALITY } from '../src/quality.ts';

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
console.log('Resolution governor checks passed');
