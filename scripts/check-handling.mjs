#!/usr/bin/env node
// How the car and the bikes handle, measured as a road test would: acceleration, stopping, a
// steady circle, a slide held on opposite lock, on dry and wet asphalt and on grass.
//   npm run test:handling              the checks
//   npm run test:handling -- --print   the figures only, nothing fails
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'vv-handling-'));
let M;
try {
  await build({
    stdin: {
      contents: `import './scripts/terrain-data-node.mjs';
        export { CarPhysics } from './src/vehicle/CarPhysics.ts';
        export { BikePhysics } from './src/vehicle/BikePhysics.ts';
        export { getTerrainHeight, isPointInLake } from './src/world/mapData.ts';`,
      resolveDir: process.cwd(), loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: join(dir, 'm.mjs'), loader: { '.png': 'empty' }, logLevel: 'error',
  });
  M = await import(pathToFileURL(join(dir, 'm.mjs')));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const print = process.argv.includes('--print');
let bad = 0;
const check = (ok, text) => {
  if (!ok) bad++;
  console.log(`${print ? '    ' : ok ? 'ok  ' : 'FAIL'} ${text}`);
};

// The flattest open ground on the map is the test pad; whether it is asphalt is up to the test
let pad = null;
for (let x = -3000; x <= 3000; x += 100) for (let z = -6000; z <= 3000; z += 100) {
  let lo = Infinity, hi = -Infinity;
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
    const px = x + i * 40, pz = z + j * 40;
    const y = M.isPointInLake(px, pz) ? NaN : M.getTerrainHeight(px, pz);
    lo = Math.min(lo, y); hi = Math.max(hi, y);
  }
  if (hi - lo < (pad?.fall ?? Infinity)) pad = { x, z, fall: hi - lo };
}
console.log(`     test pad at ${pad.x}, ${pad.z}: ${pad.fall.toFixed(1)} m of fall over 240 m`);

const NONE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
/** A mover on the pad at `kmh`; `drive(state, t)` returns the controls, or null to stop. */
function test(vehicle, { kmh = 0, road = true, grip = 1, hz = 60 }, drive, limit = 60) {
  const m = vehicle === 'car' ? new M.CarPhysics() : new M.BikePhysics();
  if (vehicle !== 'car') m.setBikeType(vehicle === 'mtb' ? 'mtb' : 'road');
  m.checkOnRoad = () => road;
  m.surfaceGrip = grip;
  m.reset(pad.x, pad.z, 0);
  m.state.vz = -kmh / 3.6;
  m.state.forwardSpeed = kmh / 3.6;
  const start = m.state.position.clone();
  const at = start.clone();
  const log = [];
  for (let t = 0; t < limit; t += 1 / hz) {
    const s = m.state;
    const v = Math.hypot(s.vx, s.vz);
    log.push({ t, v, x: at.x - start.x, z: at.z - start.z, h: s.heading, lat: s.lateralSpeed, fwd: s.forwardSpeed, lean: m.leanAngle, drift: s.isDrifting });
    const input = drive(s, t, m);
    if (!input) break;
    m.update(1 / hz, { ...NONE, ...input }, []);
    // Put back every step: the pad is flat and has no end
    at.x += s.position.x - start.x;
    at.z += s.position.z - start.z;
    s.position.copy(start);
    s.groundNormal.set(0, 1, 0);
  }
  return log;
}
const dist = (log) => log.reduce((d, p, i) => d + (i ? Math.hypot(p.x - log[i - 1].x, p.z - log[i - 1].z) : 0), 0);
const sprint = (vehicle, to, opts = {}) => test(vehicle, opts, (s) => (s.speedKmh >= to ? null : { throttle: 1, sprint: true })).at(-1).t;
const stop = (vehicle, kmh, opts = {}) => {
  const log = test(vehicle, { kmh, ...opts }, (s) => (Math.hypot(s.vx, s.vz) < 0.3 ? null : { brake: 1 }));
  return dist(log);
};
/** Full lock with the speed held: lateral acceleration (m/s²), radius (m) and slip angle (deg) once settled. */
function circle(vehicle, kmh, opts = {}, steer = 1) {
  const log = test(vehicle, { kmh, ...opts }, (s, t) => (t > 3 ? null : { steer, throttle: s.speedKmh < kmh ? 1 : 0 }));
  const tail = log.filter((p) => p.t > 1.5);
  const rate = (tail.at(-1).h - tail[0].h) / (tail.at(-1).t - tail[0].t);
  const v = tail.reduce((a, p) => a + p.v, 0) / tail.length;
  const slip = Math.max(...tail.map((p) => Math.abs(Math.atan2(p.lat, Math.abs(p.fwd))))) * 57.3;
  return { g: (v * rate) / 9.81, r: v / rate, v: v * 3.6, slip, lean: tail.at(-1).lean * 57.3, heading: log.at(-1).h };
}
const n1 = (x) => x.toFixed(1);

// ---------------------------------------------------------------- figures
const to100 = sprint('car', 100), to200 = sprint('car', 200);
const dry = stop('car', 100), wet = stop('car', 100, { grip: 0.75 }), snow = stop('car', 100, { grip: 0.62 }), grass = stop('car', 100, { road: false });
check(to100 > 2.8 && to100 < 5.2 && to200 < 19, `car 0-100 in ${n1(to100)} s, 0-200 in ${n1(to200)} s`);
check(dry > 22 && dry < 34 && wet > dry * 1.2 && snow > wet && grass > dry, `car 100-0: dry ${n1(dry)} m, wet ${n1(wet)} m, snow ${n1(snow)} m, grass ${n1(grass)} m`);
for (const kmh of [15, 30, 50, 80, 120, 180]) {
  const a = circle('car', kmh), b = circle('car', kmh, { grip: 0.75 });
  check(a.g < 3.5 && (kmh < 80 || a.slip < 12) && (kmh < 80 || (a.g > 2.4 && b.g < a.g * 0.9)),
    `car full lock at ${kmh}: ${n1(a.g)} g, radius ${n1(a.r)} m, slip ${n1(a.slip)}° (now ${Math.round(a.v)} km/h); wet ${n1(b.g)} g, ${n1(b.r)} m`);
}
// It goes where the keys point, with the gas held as players hold it: seconds for a 90° bend, and
// degrees turned in the first quarter of a second
for (const [kmh, dryMost, wetMost, first] of [[30, 1, 1.15, 12], [50, 1.05, 1.35, 12], [80, 1.4, 1.8, 9], [120, 1.95, 2.6, 7], [160, 2.5, 3.3, 5]]) {
  const bend = (throttle, grip) => {
    const log = test('car', { kmh, grip }, (s, t) => (s.heading > Math.PI / 2 || t > 5 ? null : { throttle, steer: 1 }));
    return { t: log.at(-1).t, v: log.at(-1).v * 3.6, first: (log.find((p) => p.t > 0.249) ?? log.at(-1)).h * 57.3 };
  };
  const gas = bend(1, 1), wetGas = bend(1, 0.75), off = bend(0, 1);
  check(gas.t < dryMost && wetGas.t < wetMost && off.t < dryMost + 0.2 && gas.first > first,
    `car 90° bend from ${kmh} on the gas: ${gas.t.toFixed(2)} s (out at ${Math.round(gas.v)} km/h, ${n1(gas.first)}° in the first 0.25 s), wet ${wetGas.t.toFixed(2)} s, off the gas ${off.t.toFixed(2)} s`);
}
for (const v of ['roadbike', 'mtb']) {
  const d = stop(v, 30), w = stop(v, 30, { grip: 0.75 }), off = stop(v, 30, { road: false });
  check(d > 3.2 && d < 7 && w > d * 1.15 && off > d, `${v} 30-0: dry ${n1(d)} m, wet ${n1(w)} m, grass ${n1(off)} m`);
  for (const hz of [30, 60, 120]) {
    const tap = test(v, { kmh: 28, hz }, (_, t) => ({ steer: t < 0.15 ? 1 : 0 }), 1);
    const peak = Math.max(...tap.map((p) => Math.abs(p.lean))) * 180 / Math.PI;
    check(peak > 4 && peak < 15 && Math.abs(tap.at(-1).lean) < 0.01,
      `${v} at ${hz} Hz, 150 ms tap at 28 km/h: peak ${n1(peak)}°, upright after release`);
  }
  for (const kmh of [8, 15, 25, 28, 40]) {
    const a = circle(v, kmh), b = circle(v, kmh, { grip: 0.75 });
    // The lean must be the one that balances the turn
    const need = Math.atan(a.g) * 57.3;
    if (kmh === 28) {
      const right = circle(v, kmh, {}, -1), grass = circle(v, kmh, { road: false });
      check(a.lean >= 20 && a.lean <= 24 && Math.abs(right.lean + a.lean) < 1 &&
        b.lean < a.lean && grass.lean < a.lean,
        `${v} 28 km/h lean: left ${n1(a.lean)}°, right ${n1(right.lean)}°, wet ${n1(b.lean)}°, grass ${n1(grass.lean)}°`);
    }
    check(a.g < 1 && Math.abs(need - a.lean) < 4 && b.g <= a.g + 0.01, `${v} full lock at ${kmh}: ${n1(a.g)} g, radius ${n1(a.r)} m, leans ${n1(a.lean)}° (balance ${n1(need)}°); wet ${n1(b.g)} g`);
  }
}

// ---------------------------------------------------------------- slides
/** Peak of what `f` reads off the log. */
const most = (log, f) => Math.max(...log.map(f));
/** Slip angle in degrees; below 15 km/h a car on full lock is not sliding, only turning. */
const angle = (p) => (p.v < 4.2 ? 0 : 1) * Math.abs(Math.atan2(p.lat, Math.abs(p.fwd))) * 57.3;
const spun = (log) => log.some((p) => p.fwd < -1);

for (const hz of [30, 60, 120]) {
  // A road-speed pull should set up a drift, even with full steering, without
  // rotating broadside or carrying on into a U-turn once the keys are released.
  for (const [kmh, grip, steer] of [[120, 1, 1], [160, 0.75, -1], [200, 1, -1]]) {
    const slide = test('car', { kmh, hz, grip }, (s, t) => ({
      steer: t < 0.9 ? steer : 0, handbrake: t >= 0.25 && t < 0.9,
    }), 3);
    const peak = most(slide, angle);
    const turn = most(slide, p => p.h * steer * 57.3);
    check(peak > 15 && peak < 40 && turn > 30 && turn < 100 && !spun(slide) && angle(slide.at(-1)) < 3,
      `${hz} Hz: handbrake at ${kmh} km/h, grip ${grip}: ${n1(peak)}° slide, ${n1(turn)}° turn and recovery`);
  }
  // Hold a full second, then catch the slide on the gas with opposite lock.
  const catchSlide = test('car', { kmh: 120, hz }, (s, t) => ({
    steer: t < 1.25 ? 1 : t < 1.85 ? -1 : 0, handbrake: t >= 0.25 && t < 1.25, throttle: 1,
  }), 3);
  const exit = catchSlide.find(p => p.t >= 1.85);
  check(!spun(catchSlide) && most(catchSlide, angle) < 40 && angle(exit) < 12,
    `${hz} Hz: countersteer after a long handbrake pull brings the slide down to ${n1(angle(exit))}°`);
  // A flick of the handbrake at 70: the tail comes out, and letting go of everything catches it
  const flick = test('car', { kmh: 70, hz }, (s, t) => (t > 4 ? null : { steer: t < 0.9 ? 1 : 0, handbrake: t > 0.25 && t < 0.9 }));
  check(most(flick, angle) > 20 && !spun(flick) && angle(flick.at(-1)) < 3 && flick.some((p) => p.drift), `${hz} Hz: handbrake flick swings the tail out ${n1(most(flick, angle))}° and it comes back by itself`);
  // A slide held on the gas with the wheel worked against it, as a player does with two keys
  let was = 0;
  const held = test('car', { kmh: 60, hz }, (s, t) => {
    if (t > 4.5) return null;
    if (t < 0.8) return { steer: 1, handbrake: t > 0.2, throttle: 0 };
    const a = Math.atan2(s.lateralSpeed, s.forwardSpeed) * 57.3;
    const soon = a + (a - was) * hz * 0.3; // drivers look a third of a second ahead
    was = a;
    return { throttle: 1, steer: soon > 32 ? -1 : soon < 22 ? 1 : 0 };
  });
  const mid = held.filter((p) => p.t > 1 && p.t < 4);
  check(!spun(held) && mid.filter((p) => angle(p) > 12).length / mid.length > 0.6, `${hz} Hz: a slide can be held on the gas (${Math.round((100 * mid.filter((p) => angle(p) > 12).length) / mid.length)} % of 3 s over 12°, at most ${n1(most(held, angle))}°)`);
}
// Full gas and full lock out of a corner, lane changes, lifting off in a bend: no spins
for (const kmh of [40, 90, 150, 200]) for (const grip of [1, 0.75, 0.62]) {
  const power = test('car', { kmh, grip }, (s, t) => (t > 3 ? null : { throttle: 1, steer: 1 }));
  const lift = test('car', { kmh, grip }, (s, t) => (t > 3 ? null : { throttle: t < 1 ? 1 : 0, steer: 1, brake: t > 1.5 && s.forwardSpeed > 2 ? 1 : 0 }));
  const swerve = test('car', { kmh, grip }, (s, t) => (t > 4 ? null : { throttle: 1, steer: t < 0.5 ? 1 : t < 1.1 ? -1 : t < 1.6 ? 1 : 0 }));
  check(![power, lift, swerve].some(spun) && angle(swerve.at(-1)) < 4,
    `${kmh} km/h, grip ${grip}: at most ${n1(most(power, angle))}° on the gas, ${n1(most(lift, angle))}° lifting and braking, ${n1(most(swerve, angle))}° in a swerve (${n1(angle(swerve.at(-1)))}° after)`);
}
// Straight on is straight on, and standing still is still
const straight = test('car', {}, (s, t) => (t > 6 ? null : { throttle: 1 }));
check(Math.abs(straight.at(-1).h) < 1e-6 && Math.abs(straight.at(-1).x) < 0.01, `full gas from rest runs straight (${straight.at(-1).h}, ${straight.at(-1).x})`);
const back = test('car', {}, (s, t) => (t > 4 ? null : { brake: 1, steer: 0.5 }));
check(back.at(-1).fwd < -8 && Math.abs(back.at(-1).h) > 0.5, `reverses at ${n1(-back.at(-1).fwd * 3.6)} km/h and steers`);
process.exit(bad && !print ? 1 : 0);
