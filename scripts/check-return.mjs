#!/usr/bin/env node
// Leaves the car somewhere, goes on in every other mover, reloads the page, and goes back to the car
// with the player's own controls: npm run test:return [-- --mobile]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CAR = [455, 300];
const PLACES = { foot: [-35, 205], roadbike: [-35, 205], mtb: [-418, 700], boat: [900, 200] };

const LIB = `
const bad = [];
const check = (ok, text) => { if (!ok) bad.push(text); };
const key = (code) => { for (const t of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(t, { code, bubbles: true })); };
const settle = async () => { await __vv.frames(5); for (let i = 0; i < 1500 && __vv.isJumping(); i++) await __vv.frames(1); await __vv.frames(10); };
const far = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const me = () => { const p = __vv.state().pos; return { x: p[0], z: p[2] }; };
const models = (when) => {
  for (const [id, v] of Object.entries(__vv.state().vehicles)) check(v.off !== null && v.off < 0.5, when + ': the ' + id + ' is ' + (v.off === null ? 'not drawn' : 'drawn ' + v.off.toFixed(1) + ' m away from where it stands'));
};
`;
const run = (body) => `(async () => { ${LIB} ${body} return { bad, vehicles: __vv.state().vehicles, pos: __vv.state().pos }; })()`;

const back = (mover, car) => run(`
  check(__vv.state().vehicle === '${mover}', 'resumed as ' + __vv.state().vehicle);
  models('after the reload');
  ${car ? `check(far(__vv.state().vehicles.car, { x: ${car[0]}, z: ${car[1]} }) < 3, 'the car is not where it was left');` : ''}
  await __vv.apply({ vehicle: 'foot', pos: [100, 150] });
  const car = { ...__vv.state().vehicles.car };
  key('Backspace');
  await settle();
  check(far(me(), car) < 5, 'Backspace on foot leads ' + far(me(), car).toFixed(0) + ' m from the car');
  models('back at the car');
  key('KeyF');
  await __vv.frames(10);
  check(__vv.state().vehicle === 'car', 'F beside the car: ' + __vv.state().vehicle);
  check(far(me(), car) < 2, 'the car jumped when got into');
  models('in the car');
`);

const scenes = [];
for (const [mover, pos] of Object.entries(PLACES)) {
  scenes.push({ name: `leave-${mover}-1`, vehicle: 'car', pos: CAR });
  scenes.push({ name: `leave-${mover}-2`, vehicle: mover, pos });
  scenes.push({ name: `back-${mover}`, reload: true, eval: back(mover, CAR) });
}
// A save from before the vehicles were remembered: the car stands at the start
scenes.push({ name: 'old-1', vehicle: 'foot', pos: PLACES.foot, eval: run(`
  window.dispatchEvent(new Event('pagehide'));
  await __vv.frames(5);
  for (const k of Object.keys(localStorage)) {
    let d = null;
    try { d = JSON.parse(localStorage[k]); } catch { continue; }
    if (d?.session) { delete d.session.parked; localStorage[k] = JSON.stringify(d); }
  }
  Storage.prototype.setItem = () => {};
`) });
scenes.push({ name: 'back-old', reload: true, eval: back('foot', null) });

const dir = mkdtempSync(join(tmpdir(), 'vv-return-'));
const file = join(dir, 'scenes.json');
writeFileSync(file, JSON.stringify(scenes));
let failed = 0;
try {
  const out = execFileSync('node', ['scripts/shot.mjs', dir, '--scenes', file, '--viewport', '640x400', ...process.argv.slice(2)], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] });
  const json = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
  for (const r of json) {
    if (!r.name.startsWith('back')) continue;
    const problems = r.sceneEval?.bad ?? ['no result'];
    failed += problems.length;
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${r.name}${problems.map((p) => `\n       ${p}`).join('')}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log('The car is always where the player left it.');
