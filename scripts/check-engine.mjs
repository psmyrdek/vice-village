#!/usr/bin/env node
// The Skyline's engine (src/audio/rb26/EngineSim.ts), rendered in node and measured: is it a
// straight six at the revs asked for, does it answer the throttle, does it stay clean.
//   npm run test:engine            the checks
//   npm run test:engine -- a.wav   also writes a test drive to listen to
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = await build({ entryPoints: [join(root, 'src/audio/rb26/EngineSim.ts')], bundle: true, format: 'esm', write: false, logLevel: 'error' });
const { EngineSim } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let bad = 0;
const check = (ok, text) => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};

const SR = 48000, BLOCK = 128;
/** Renders `seconds` with the input `at(t)` set 60 times a second, as the game does. */
function render(seconds, at, { start = false, sr = SR } = {}) {
  const sim = new EngineSim(sr);
  const n = Math.floor((seconds * sr) / BLOCK) * BLOCK;
  const exhaust = new Float32Array(n), bay = new Float32Array(n), states = [];
  if (start) sim.start();
  let next = 0;
  for (let i = 0; i < n; i += BLOCK) {
    const t = i / sr;
    if (t >= next) {
      const { pop, ...input } = at(t);
      sim.set({ on: true, rpm: 950, throttle: 0, shifting: false, limiter: false, ...input });
      if (pop) sim.pop(pop);
      next += 1 / 60;
    }
    sim.render(exhaust.subarray(i, i + BLOCK), bay.subarray(i, i + BLOCK));
    states.push(sim.state);
  }
  return { exhaust, bay, states, at: (sec) => states[Math.min(states.length - 1, Math.floor((sec * sr) / BLOCK))] };
}
const rms = (x, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / (b - a));
};
const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const clean = (r) => [r.exhaust, r.bay].every((x) => x.every(Number.isFinite));
/** Level at `hz` (Goertzel over a Hann window), the best within ±1.5 %. */
function level(x, hz, sr = SR) {
  let best = 0;
  for (let k = -3; k <= 3; k++) {
    const w = (2 * Math.PI * hz * (1 + k * 0.005)) / sr;
    let re = 0, im = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length));
      re += v * Math.cos(w * i);
      im += v * Math.sin(w * i);
    }
    best = Math.max(best, Math.hypot(re, im));
  }
  return best;
}
const db = (r) => 20 * Math.log10(r);

// ---- a straight six at every speed: the third order leads, 1.5 and 4.5 growl underneath it,
// and what no even-firing six has (orders 2, 4, 5) stays far down
for (const [rpm, throttle] of [[950, 0], [2500, 0], [2500, 1], [4000, 1], [5500, 1], [7400, 1]]) {
  const r = render(1.6, () => ({ rpm, throttle }));
  const x = r.exhaust.subarray(SR * 0.8);
  const o = (k) => level(x, (rpm / 60) * k);
  const third = o(3), growl = db(Math.max(o(1.5), o(4.5)) / third), stray = db(Math.max(o(2), o(4), o(5)) / third);
  check(clean(r) && peak(r.exhaust) < 2.2 && growl < 0 && growl > -25 && stray < -12,
    `${rpm} rpm, throttle ${throttle}: half orders ${growl.toFixed(0)} dB, strays ${stray.toFixed(0)} dB, rms ${rms(x).toFixed(2)}, bay ${rms(r.bay, SR * 0.8).toFixed(3)}, peak ${peak(r.exhaust).toFixed(2)}`);
}

// ---- answers the driver
const idle = rms(render(1.6, () => ({})).exhaust, SR * 0.8), full = rms(render(1.6, () => ({ rpm: 5000, throttle: 1 })).exhaust, SR * 0.8);
check(full / idle > 2.5 && full / idle < 8, `full gas is ${(full / idle).toFixed(1)}× the idle`);
const boost = render(3, () => ({ rpm: 5000, throttle: 1 }));
check(boost.at(0.15).spool < 0.4 && boost.at(2.5).spool > 0.9, `turbo lag: ${boost.at(0.15).spool.toFixed(2)} after 0.15 s, ${boost.at(2.5).spool.toFixed(2)} after 2.5 s`);
check(render(2, () => ({ rpm: 1800, throttle: 1 })).at(1.9).spool < 0.02, 'no boost at 1800 rpm');

// ---- lifting off on boost: the dump valve flutters, then it is over
const lift = render(4, (t) => ({ rpm: 5500, throttle: t < 2 ? 1 : 0 }));
const slice = (x, a, b) => rms(x, Math.floor(a * SR), Math.floor(b * SR));
check(slice(lift.bay, 2.03, 2.2) > 2.5 * slice(lift.bay, 3.5, 3.9), `flutter ${slice(lift.bay, 2.03, 2.2).toFixed(3)}, gone to ${slice(lift.bay, 3.5, 3.9).toFixed(3)}`);

// ---- limiter: cut in bursts, and normal at once when it is left
const limit = render(2, (t) => ({ rpm: 7440, throttle: 1, limiter: t < 1.5 }));
const cuts = limit.states.reduce((n, s, i) => n + (s.cut && !limit.states[i - 1]?.cut ? 1 : 0), 0);
check(cuts > 12 && cuts < 19 && !limit.at(1.6).cut, `limiter: ${cuts} cuts in 1.5 s, none after`);

// ---- key, idle, off
const key = render(3, () => ({}), { start: true });
const flare = Math.max(...key.states.map((s) => s.rpm));
check(clean(key) && key.at(0.3).rpm < 400 && flare > 1500 && Math.abs(key.at(2.8).rpm - 950) < 60, `starts: cranks at ${key.at(0.3).rpm.toFixed(0)}, flares to ${flare.toFixed(0)}, idles at ${key.at(2.8).rpm.toFixed(0)}`);
const off = render(2, (t) => ({ on: t < 1, rpm: 3000 }));
check(peak(off.exhaust.subarray(SR * 1.8)) === 0 && peak(off.bay.subarray(SR * 1.8)) === 0, 'switched off is silence');

// ---- the same engine at the sample rates phones and sound cards use
for (const sr of [44100, 96000]) {
  const x = render(1.2, () => ({ rpm: 5000, throttle: 1 }), { sr }).exhaust;
  const v = rms(x, Math.floor(sr * 0.6));
  check(Math.abs(db(v / full)) < 1.5, `${sr} Hz: ${db(v / full).toFixed(1)} dB from 48 kHz`);
}

// ---- a drive through everything, for the clock and for the ear
const GEARS = [54, 88, 125, 164, 203, 248];
const drive = (() => {
  let v = 0, gear = 0, shift = 0, rpm = 950, was = 0;
  return (t) => {
    const dt = t - was;
    was = t;
    const gas = t > 3 && t < 13 ? 1 : 0, burn = t > 21.5 && t < 24;
    let pop = 0;
    shift = Math.max(0, shift - dt);
    if (gas && !shift) v += ((62 / (gear + 1.6)) * dt * (0.35 + rpm / 9000));
    else if (t > 14.5) v = Math.max(0, v - 28 * dt);
    const at = (g) => (v / GEARS[g]) * 8000;
    if (!shift && gas && at(gear) > 7500) { gear++; shift = 0.2; }
    if (!shift && !gas && gear && at(gear) < 2600) { gear--; shift = 0.14; pop = 0.5; }
    const want = burn ? 7440 : Math.max(950, gas && !gear ? 3200 : 0, at(gear));
    rpm += (want - rpm) * Math.min(1, dt * (shift ? 9 : 16));
    return { rpm, throttle: gas || burn ? 1 : 0, shifting: shift > 0, limiter: burn && rpm > 7000, pop };
  };
})();
const SECONDS = 26;
const t0 = performance.now();
const trip = render(SECONDS, drive, { start: true });
const cost = (performance.now() - t0) / (SECONDS * 10);
check(clean(trip) && peak(trip.exhaust) < 2.2, `test drive of ${SECONDS} s: no NaN, peak ${peak(trip.exhaust).toFixed(2)}`);
check(cost < 8, `costs ${cost.toFixed(1)} % of one core`);

const file = process.argv[2];
if (file) {
  const n = trip.exhaust.length, wav = Buffer.alloc(44 + n * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
  // The outside view's mix (CarAudio.ts), with room for the peaks
  for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(32767 * Math.tanh(0.75 * (0.62 * trip.exhaust[i] + 0.4 * trip.bay[i]))), 44 + i * 2);
  writeFileSync(file, wav);
  console.log(`wrote ${file}`);
}
process.exit(bad ? 1 : 0);
