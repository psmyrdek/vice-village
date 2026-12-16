// The turbo trainer without a trainer or a browser: the Bluetooth messages as bytes, and long
// rides over the whole map on the real bike solver with a rider who only pedals and picks exits.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'vv-trainer-'));
let world;
try {
  const outfile = join(dir, 'trainer.mjs');
  await build({
    entryPoints: ['scripts/trainer-world.mjs'], bundle: true, platform: 'node',
    format: 'esm', outfile, loader: { '.png': 'empty' },
  });
  world = await import(pathToFileURL(outfile));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const { BikePhysics, RideGuide, rideNetwork, rideExits, findRideSpot, isPointInLake, protocol, encodeFit } = world;
const view = (...b) => new DataView(Uint8Array.from(b).buffer);

// ---- messages
// Speed 25.00 km/h, cadence 90, power 210
assert.deepEqual(protocol.parseIndoorBikeData(view(0x44, 0, 0xc4, 0x09, 0xb4, 0, 0xd2, 0)), { watts: 210, cadence: 90 });
// "More data": no speed; average speed, average cadence, distance and resistance before power
assert.deepEqual(
  protocol.parseIndoorBikeData(view(0x7f, 0, 1, 1, 0xa0, 0, 2, 2, 3, 3, 3, 4, 4, 0x2c, 1)),
  { watts: 300, cadence: 80 });
assert.deepEqual(protocol.parseIndoorBikeData(view(0, 0, 0, 0)), { watts: null, cadence: null });
{
  const p = new protocol.PowerMeasurementParser();
  // Wheel (6 bytes) then crank data; the crank counters wrap
  const msg = (w, revs, time) => view(0x30, 0, w & 255, w >> 8, 9, 9, 9, 9, 9, 9, revs & 255, revs >> 8, time & 255, time >> 8);
  assert.deepEqual(p.parse(msg(180, 65535, 65024), 0), { watts: 180, cadence: null });
  assert.deepEqual(p.parse(msg(185, 1, 1024), 1500), { watts: 185, cadence: 2 * 60 * 1024 / 1536 });
  assert.equal(p.parse(msg(0, 1, 1024), 2500).cadence, 80);
  assert.equal(p.parse(msg(0, 1, 1024), 4500).cadence, 0);
}
// Heart rate: 8 bit, 16 bit, off the skin, on the skin, nothing measured yet
assert.deepEqual([[0, 142], [1, 142, 0], [4, 142], [6, 142], [0, 0]].map((b) => protocol.parseHeartRate(view(...b))), [142, 142, null, 142, null]);
assert.deepEqual([...protocol.ftmsGrade(0.055)], [0x11, 0, 0, 0x26, 0x02, 40, 51]);
assert.deepEqual([...protocol.ftmsGrade(-0.1)], [0x11, 0, 0, 0x18, 0xfc, 40, 51]);
assert.deepEqual([...protocol.wahooUnlock()], [0x20, 0xee, 0xfc]);
assert.deepEqual([...protocol.wahooGrade(0)], [0x46, 0x00, 0x80]);
assert.deepEqual([...protocol.wahooSimMode(75)], [0x43, 0x4c, 0x1d, 40, 0, 0xfe, 0x01]);

// ---- the ride as a FIT file, read back by its own definitions
{
  const t0 = 1765900000;
  const at = (s, dist, watts, cadence, hr) => ({ t: t0 + s, lat: 49.72, lon: 19.17, alt: 350.4, dist, speed: 8, watts, cadence, hr });
  // Three seconds, a minute's stop, two more
  const bytes = encodeFit([at(0, 0, 100, 80), at(1, 8, 200, 90, 140), at(2, 16, 300, null, 151),  at(62, 16, 100, 0), at(63, 24, 200, 100)], 60);
  const crc = (list) => list.reduce((c, b) => { c ^= b; for (let i = 0; i < 8; i++) c = c & 1 ? (c >> 1) ^ 0xa001 : c >> 1; return c; }, 0);
  assert.equal(crc([...bytes.slice(0, 14)]), 0);
  assert.equal(crc([...bytes]), 0);
  const v = new DataView(bytes.buffer);
  assert.equal(v.getUint32(4, true), bytes.length - 16);
  const defs = {}, got = [];
  for (let i = 14; i < bytes.length - 2;) {
    const head = bytes[i++];
    if (head & 0x40) {
      const fields = [];
      const n = bytes[i + 4];
      for (let f = 0; f < n; f++) fields.push([...bytes.slice(i + 5 + f * 3, i + 8 + f * 3)]);
      defs[head & 15] = { global: v.getUint16(i + 2, true), fields };
      i += 5 + n * 3;
    } else {
      const m = { global: defs[head].global };
      for (const [id, size, type] of defs[head].fields) {
        m[id] = size === 1 ? bytes[i] : size === 2 ? v.getUint16(i, true) : type === 0x85 ? v.getInt32(i, true) : v.getUint32(i, true);
        i += size;
      }
      got.push(m);
    }
  }
  const of = (g) => got.filter((m) => m.global === g);
  assert.deepEqual(of(20).map((m) => [m[5], m[7], m[4]]), [[0, 100, 80], [800, 200, 90], [1600, 300, 255], [1600, 100, 0], [2400, 200, 100]]);
  assert.deepEqual(of(20).map((m) => m[3]), [255, 140, 151, 255, 255]);
  assert.deepEqual([of(18)[0][16], of(18)[0][17], of(19)[0][15], of(19)[0][16]], [146, 151, 146, 151]);
  assert(Math.abs(of(20)[0][0] * 180 / 2 ** 31 - 49.72) < 1e-6);
  assert.deepEqual(of(21).map((m) => [m[253] + 631065600 - t0, m[1]]), [[0, 0], [2, 4], [62, 0], [63, 4]]);
  const [session] = of(18);
  assert.deepEqual([session[5], session[6], session[7], session[8], session[9], session[20], session[21], session[48]], [2, 58, 63000, 3000, 2400, 233, 300, 700]);
}

// ---- network
const paths = rideNetwork();
for (const mtb of [false, true]) {
  for (const path of paths) {
    if (path.trail && !mtb) continue;
    for (const forward of path.oneWay ? [true] : [true, false]) {
      const exits = rideExits({ path, forward }, mtb);
      for (const e of exits) {
        assert(mtb || e.ends.every(x => !x.path.trail), 'A trail offered to the road bike');
        assert(e.ends.every(x => x.forward || !x.path.oneWay), 'Wrong way up a one-way');
      }
      for (let i = 1; i < exits.length; i++) assert(exits[i - 1].angle >= exits[i].angle, 'Exits not left to right');
    }
  }
}

// ---- rides
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const mass = { roadbike: 83, mtb: 89 };
const worst = [];
function ride(vehicle, start, forward, seconds, watts, hz = 30) {
  const mtb = vehicle === 'mtb';
  const bike = new BikePhysics();
  bike.setBikeType(mtb ? 'mtb' : 'road');
  const pts = forward ? start.pts : start.pts.slice().reverse();
  const heading = Math.atan2(-(pts[1][0] - pts[0][0]), -(pts[1][1] - pts[0][1]));
  bike.reset(pts[0][0], pts[0][1], heading);
  const guide = new RideGuide();
  const s = bike.state;
  const r = { vehicle, from: start.name, at: pts[0].map(Math.round), km: 0, off: 0, offAt: null, lost: 0, choices: 0, wet: 0, offRoad: 0, still: 0, names: new Set() };
  let seen = null;
  for (let i = 0; i < seconds * hz; i++) {
    const c = guide.update(1 / hz, s, mtb, 1, [], []);
    if (!c) { r.lost++; break; }
    const choice = guide.choice(s.forwardSpeed);
    if (choice && !choice.locked && choice.exits !== seen) {
      seen = choice.exits;
      r.choices++;
      const want = Math.floor(random() * seen.length);
      guide.choose(want, s.forwardSpeed);
      const now = guide.choice(s.forwardSpeed);
      assert(!now || now.exits !== choice.exits || now.chosen === want, 'The exit picked did not take');
    }
    const x = s.position.x, z = s.position.z;
    bike.update(1 / hz, { throttle: c.drive && c.brake === 0 ? 1 : 0, brake: c.brake, steer: c.steer, handbrake: false, power: watts / mass[vehicle] }, [], []);
    r.km += Math.hypot(s.position.x - x, s.position.z - z) / 1000;
    const off = guide.debug.offLine;
    if (i > 2 * hz && off > r.off) { r.off = off; r.offAt = [x, z].map(v => +v.toFixed(1)).concat(+(s.forwardSpeed * 3.6).toFixed(0)); }
    r.names.add(guide.debug.path);
    if (isPointInLake(s.position.x, s.position.z)) r.wet++;
    if (!s.isOnRoad && bike.trailSurface === null) r.offRoad++;
    if (s.forwardSpeed < 0.3 && i > 3 * hz) r.still++;
  }
  worst.push(r);
  return r;
}
const long = paths.filter(p => p.len > 60);
const t0 = performance.now();
for (let i = 0; i < 40; i++) {
  const p = long[Math.floor(i * long.length / 40)];
  ride(i % 2 && !p.trail ? 'roadbike' : 'mtb', p, true, 300, [90, 200, 320, 600][i % 4]);
}
for (const t of paths.filter(p => p.trail && p.oneWay)) ride('mtb', t, true, 240, 150);
for (const p of paths.filter(p => p.a.ends.length === 1 && p.len > 20)
  .filter((_, i) => i % 4 === 0)) ride('roadbike', p, false, Math.min(60, 12 + p.len / 5), 220);
const km = worst.reduce((a, r) => a + r.km, 0);
console.log(`${paths.length} paths. ${worst.length} rides, ${km.toFixed(0)} km, ${worst.reduce((a, r) => a + r.choices, 0)} junctions in ${Math.round(performance.now() - t0)} ms`);
const show = (title, list, f) => { if (list.length) console.log(title, list.length, list.slice(0, 8).map(f)); };
const line = r => `${r.vehicle} ${r.from} ${r.at} off ${r.off.toFixed(2)} at ${r.offAt} offRoad ${r.offRoad} wet ${r.wet} still ${r.still} lost ${r.lost}`;
const bad = worst.filter(r => r.off > 1.5 || r.lost || r.wet || r.still > 30);
console.log(`Furthest from the middle: ${Math.max(...worst.map(r => r.off)).toFixed(2)} m`);
show('FAIL', bad.sort((a, b) => b.off - a.off), line);
show('off the asphalt', worst.filter(r => r.offRoad > 5).sort((a, b) => b.offRoad - a.offRoad), line);
if (bad.length) process.exitCode = 1;
assert(findRideSpot(0, 30, 0, false).dist < 60);
