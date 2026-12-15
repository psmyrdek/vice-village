#!/usr/bin/env node
// Rzuty do kosza (src/world/hoopShot.ts): the flight and the round. Exits 1 when a rule breaks.
//   npm run test:hoops
import { build } from 'esbuild';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = await build({ entryPoints: [join(root, 'src/world/hoopShot.ts')], bundle: true, format: 'esm', write: false, logLevel: 'error' });
const H = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let bad = 0;
const check = (ok, text) => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};
const shot = (i, aim, power, ...rest) => H.flyShot(...H.spotPosition(H.SPOTS[i]), aim, power, ...rest);
const N = H.SHOTS_PER_ROUND;
check(H.SPOTS.length === N, `${H.SPOTS.length} spots for ${N} shots`);

// Every value of both markers from every spot
const kinds = { swish: 0, rim: 0, out: 0, miss: 0 };
let nan = 0, farIn = 0, unmatched = 0, longest = 0, flights = 0;
for (let i = 0; i < N; i++) {
  for (let a = -1; a <= 1.0001; a += 0.04) {
    for (let p = -1; p <= 1.0001; p += 0.04) {
      const f = shot(i, a, p);
      flights++;
      kinds[f.outcome]++;
      if (f.path.some((n) => !Number.isFinite(n)) || !Number.isFinite(f.decidedAt)) nan++;
      if (f.made && (Math.abs(a) > 0.65 || Math.abs(p) > 0.65)) farIn++;
      if (f.made !== f.events.some((e) => e.kind === 'net')) unmatched++;
      longest = Math.max(longest, f.decidedAt);
    }
  }
}
check(nan === 0, `${flights} flights, no NaN`);
check(farIn === 0, `far-off timing (either marker over 0.65 off) never scores (${farIn} did)`);
check(unmatched === 0, 'a shot is in exactly when the ball went through the net');
check(Object.values(kinds).every((n) => n > 0), `every outcome happens: ${JSON.stringify(kinds)}`);
check(longest < 4.4, `decided within ${longest.toFixed(2)} s of the release`);
for (const y of [1.95, 2.2, 2.4]) {
  check(H.SPOTS.every((_, i) => shot(i, 0, 0, y).outcome === 'swish'), `perfect timing is clean from every spot (released at ${y} m)`);
}
const again = shot(8, 0.13, -0.2);
check(again.made === shot(8, 0.13, -0.2).made && again.path.length === shot(8, 0.13, -0.2).path.length, 'the same shot ends the same way');

// How long the marker stays where the shot goes in, with the other axis perfect
const windowMs = (i, axis) => {
  const at = (x) => shot(i, axis === 'aim' ? x : 0, axis === 'aim' ? 0 : x).made;
  let lo = 0, hi = 0;
  while (lo > -1 && at(lo - 0.005)) lo -= 0.005;
  while (hi < 1 && at(hi + 0.005)) hi += 0.005;
  return ((hi - lo) / (4 / H.sweepPeriod(i, axis))) * 1000;
};
const win = H.SPOTS.map((_, i) => [windowMs(i, 'aim'), windowMs(i, 'power')]);
console.log(`     window per shot (direction / power, ms): ${win.map((w) => w.map(Math.round).join('/')).join('  ')}`);
for (const [k, name] of ['direction', 'power'].entries()) {
  const half = (from) => win.slice(from, from + 5).reduce((s, w) => s + w[k], 0) / 5;
  check(half(5) < half(0), `${name} gets harder: ${half(0).toFixed(0)} ms, then ${half(5).toFixed(0)} ms`);
  check(win.every((w) => w[k] >= 70), `${name} stays beatable: never under 70 ms`);
}
for (let i = 1; i < N; i++) if (H.sweepPeriod(i, 'aim') >= H.sweepPeriod(i - 1, 'aim')) check(false, `shot ${i + 1} sweeps no faster`);

// Rounds played by people with a given timing error (standard deviation, ms)
let seed = 5;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const play = (sigma, dt) => {
  const r = new H.HoopRound((i, a, p) => shot(i, a, p), rnd);
  let wait = NaN, presses = 0, t = 0;
  for (; !r.over && t < 400; t += dt) {
    const before = r.phase + r.shot;
    r.update(dt);
    if (r.phase + r.shot !== before) wait = NaN;
    if (r.phase !== 'aim' && r.phase !== 'power') {
      if (rnd() < 0.2 && r.press()) check(false, `a press did something while ${r.phase}`);
      continue;
    }
    // Press at the second pass through the middle, give or take
    if (Number.isNaN(wait)) wait = H.sweepPeriod(r.shot, r.phase) * 0.75 + (gauss() * sigma) / 1000;
    if (r.t >= wait) {
      r.press();
      presses++;
      wait = NaN;
    }
  }
  return { made: r.made, shots: r.results.length, presses, t, over: r.over };
};
const mean = {};
for (const sigma of [0, 25, 45, 80, 160]) {
  let made = 0, wrong = 0, time = 0;
  const rounds = 150;
  for (let k = 0; k < rounds; k++) {
    const g = play(sigma, k % 2 ? 1 / 60 : 1 / 30);
    made += g.made;
    time += g.t;
    if (!g.over || g.shots !== N || g.presses !== N * 2) wrong++;
  }
  mean[sigma] = made / rounds;
  check(wrong === 0, `timing error ${sigma} ms: ${(made / rounds).toFixed(1)} of ${N}, ${(time / rounds).toFixed(0)} s a round, always ${N} shots`);
}
check(mean[25] > 6.5 && mean[45] > 4 && mean[160] < 2.5, 'good timing pays, guessing does not');

// A round left alone waits; a done one takes no more shots
const idle = new H.HoopRound((i, a, p) => shot(i, a, p), rnd);
for (let t = 0; t < 120; t += 0.05) idle.update(0.05);
check(idle.phase === 'aim' && idle.results.length === 0, 'a round waits for the player');
for (let i = 0; i < N; i++) {
  idle.shoot(0, 0);
  for (let k = 0; k < 400 && idle.phase !== 'walk' && !idle.over; k++) idle.update(0.02);
}
check(idle.over && idle.made === N && !idle.shoot(0, 0) && !idle.press() && idle.results.length === N, `ten perfect shots: ${idle.made} of ${N}, then nothing more counts`);

process.exit(bad ? 1 : 0);
