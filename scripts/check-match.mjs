// Plays whole arcade matches (src/match) in node and checks them: npm run test:match [matches]
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'vv-match-'));
const outfile = join(dir, 'match.mjs');
await build({
  stdin: { contents: "export * from './src/match/fixture.ts'; export * from './src/match/kits.ts'; export * from './src/match/teams.ts'; export * from './src/match/MatchSim.ts';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile,
});
const M = await import(pathToFileURL(outfile));
rmSync(dir, { recursive: true, force: true });

assert.equal(M.OPPONENTS.length, 10);
assert.equal(new Set(M.OPPONENTS).size, 10);
assert(!M.OPPONENTS.some((n) => n.includes('Zarzecze')), 'LKS Zarzecze plays itself');

const total = Number(process.argv[2] ?? 120);
const start = performance.now();
const none = { x: 0, z: 0, sprint: false };

/** Plays one match to the end, checking every step. `drive` steers the player's man. */
function play(seed, { auto = true, grip = 1, snow = false, drive } = {}) {
  const f = M.drawFixture(seed);
  const s = f.sim;
  s.auto = auto;
  s.grip = grip;
  s.snow = snow;
  const halves = [0, 0];
  const ends = [];
  let still = 0, worstStill = 0, sx = 0, sz = 0, steps = 0, own = [0, 0];
  const count = {};
  while (s.phase !== 'full') {
    assert(++steps < 60 * 400, `match ${seed} never ends`);
    const before = s.ticks;
    const half = s.half;
    s.step(drive ? drive(s, steps) : none);
    if (s.half === half) halves[half - 1] += s.ticks - before;
    if (ends[s.half - 1] === undefined) ends[s.half - 1] = s.dir(0);
    for (const t of [0, 1]) assert.equal(s.players.filter((p) => p.team === t).length, 11);
    for (const p of s.players) {
      assert(Number.isFinite(p.x + p.z + p.vx + p.vz + p.face), `NaN player, match ${seed}`);
      assert(Math.abs(p.x) < 48 && Math.abs(p.z) < 30, `player off the pitch at ${p.x}, ${p.z}, match ${seed}`);
    }
    const b = s.ball;
    assert(Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz), `NaN ball, match ${seed}`);
    assert(Math.abs(b.x) < 50 && Math.abs(b.z) < 32 && b.y > 0 && b.y < 30, `ball gone at ${b.x}, ${b.y}, ${b.z}, match ${seed}`);
    if (s.phase !== 'play' || Math.hypot(b.x - sx, b.z - sz) > 1) { still = 0; sx = b.x; sz = b.z; }
    else worstStill = Math.max(worstStill, ++still / 60);
    if (s.owner) own[s.owner.team]++;
    for (const e of s.events) count[e] = (count[e] ?? 0) + 1;
    s.events.length = 0;
  }
  assert.deepEqual(halves, [180 * 60, 180 * 60], `halves of match ${seed}`);
  assert.equal(ends[0], -ends[1], 'no change of ends');
  assert(worstStill < 7, `ball stuck for ${worstStill.toFixed(1)} s, match ${seed}`);
  return { f, score: [...s.score], shots: [...s.shots], worstStill, own, count };
}

const opponents = new Map(M.OPPONENTS.map((n) => [n, 0]));
const goals = [], spread = {};
const sum = { w: 0, d: 0, l: 0, shots: 0, saves: 0, tackles: 0, posts: 0, home: 0, still: 0 };
for (let i = 0; i < total; i++) {
  const r = play(1000 + i * 7919, i % 4 === 1 ? { grip: 0.75 } : i % 4 === 2 ? { grip: 0.62, snow: true } : {});
  opponents.set(r.f.names[1], opponents.get(r.f.names[1]) + 1);
  const g = r.score[0] + r.score[1];
  goals.push(g);
  spread[g] = (spread[g] ?? 0) + 1;
  sum[r.score[0] > r.score[1] ? 'w' : r.score[0] < r.score[1] ? 'l' : 'd']++;
  sum.shots += r.shots[0] + r.shots[1];
  sum.saves += r.count.save ?? 0;
  sum.tackles += r.count.tackle ?? 0;
  sum.posts += r.count.post ?? 0;
  sum.home += r.own[0] / (r.own[0] + r.own[1]);
  sum.still = Math.max(sum.still, r.worstStill);
}
const mean = goals.reduce((a, b) => a + b, 0) / total;
console.log(`${total} matches in ${Math.round(performance.now() - start)} ms: goals ${mean.toFixed(2)} a match (${Math.min(...goals)} to ${Math.max(...goals)}), home W/D/L ${sum.w}/${sum.d}/${sum.l}`);
console.log(`per match: shots ${(sum.shots / total).toFixed(1)}, saves ${(sum.saves / total).toFixed(1)}, tackles ${(sum.tackles / total).toFixed(1)}, woodwork ${(sum.posts / total).toFixed(2)}; home possession ${((sum.home / total) * 100).toFixed(0)} %; longest still ball ${sum.still.toFixed(1)} s`);
console.log('goals:', JSON.stringify(spread));
console.log('opponents:', [...opponents].map(([n, c]) => `${n} ${c}`).join(', '));
assert(mean > 2 && mean < 9, 'goals a match out of range');
assert(Math.max(...goals) <= 20 && Object.keys(spread).length >= 5, 'no spread of goals');
assert(sum.w > total * 0.2 && sum.l > total * 0.2, 'one side always wins');
assert([...opponents.values()].every((c) => c > 0), 'an opponent is never drawn');

// The same seed plays the same match
const a = play(42), b = play(42);
assert.deepEqual([a.score, a.shots, a.count], [b.score, b.shots, b.count]);

// Kits, far more draws than matches
let closest = Infinity;
const grass = M.GROUNDS;
for (let seed = 0; seed < 5000; seed++) {
  const [h, w] = M.drawFixture(seed).kits;
  const four = [h.shirt, w.shirt, h.keeper, w.keeper];
  assert(four.every((c) => Number.isInteger(c)), `kit missing, seed ${seed}`);
  const d = M.colourDistance(h.shirt, w.shirt);
  closest = Math.min(closest, d);
  assert(d >= M.MIN_TEAMS && Math.abs(M.lab(h.shirt)[0] - M.lab(w.shirt)[0]) >= M.MIN_TEAMS_LIGHTNESS, `teams alike, seed ${seed}`);
  for (const k of [h.keeper, w.keeper]) for (const s of [h.shirt, w.shirt]) assert(M.colourDistance(k, s) >= M.MIN_KEEPER, `keeper alike, seed ${seed}`);
  assert(M.colourDistance(h.keeper, w.keeper) >= M.MIN_KEEPER);
  for (const c of four) for (const g of grass) assert(M.colourDistance(c, g) >= M.MIN_GROUND, `lost on the ground, seed ${seed}`);
}
console.log(`5000 kit draws: teams never closer than ${closest.toFixed(0)} (CIE76)`);

// Someone at the controls: runs at the goal, shoots near it, passes when pressed, tackles without the ball.
// And someone who never touches them.
const scripted = (s, n) => {
  const d = s.dir(0), p = s.active, o = s.owner;
  if (n % 30 === 0) { // two decisions a second, as people make them
    if (s.hasBall) {
      if (Math.hypot(46 * d - p.x, p.z) < 20) s.shoot();
      else if (s.players.some((q) => q.team === 1 && Math.hypot(q.x - p.x, q.z - p.z) < 2.2)) s.passOrTackle();
    } else if (s.players.some((q) => q.team === 0 && q.n > 0 && Math.hypot(q.x - s.ball.x, q.z - s.ball.z) < Math.hypot(p.x - s.ball.x, p.z - s.ball.z) - 2)) s.switchMan();
    else if (o && o.team === 1 && Math.hypot(o.x - p.x, o.z - p.z) < 1.9) s.passOrTackle();
  }
  const t = s.hasBall ? [46 * d, p.z * 0.4] : [s.ball.x, s.ball.z];
  const l = Math.hypot(t[0] - p.x, t[1] - p.z) || 1;
  return { x: (t[0] - p.x) / l, z: (t[1] - p.z) / l, sprint: true };
};
// An ordinary one: a decision a second, seldom sprints, steers by where the ball was half a second ago
// and off the line, changes men late.
const trail = [];
const ordinary = (s, n) => {
  if (n === 1) trail.length = 0;
  trail.push([s.ball.x, s.ball.z]);
  const [bx, bz] = trail[Math.max(0, trail.length - 30)];
  const d = s.dir(0), p = s.active, o = s.owner;
  if (n % 60 === 0) {
    if (s.hasBall) {
      if (Math.hypot(46 * d - p.x, p.z) < 24) s.shoot();
      else if (s.players.some((q) => q.team === 1 && Math.hypot(q.x - p.x, q.z - p.z) < 3)) s.passOrTackle();
    } else if (Math.hypot(p.x - bx, p.z - bz) > 12) s.switchMan();
    else if (o && o.team === 1 && Math.hypot(o.x - p.x, o.z - p.z) < 2.6) s.passOrTackle();
  }
  const a = (s.hasBall ? Math.atan2(-p.z * 0.6, 46 * d - p.x) : Math.atan2(bz - p.z, bx - p.x)) + Math.sin(n / 47) * 0.6;
  return { x: Math.cos(a), z: Math.sin(a), sprint: n % 360 < 120 };
};
const n = Math.max(20, total / 4);
for (const [name, drive] of [['quick player', scripted], ['ordinary player', ordinary], ['nobody at the controls', () => none]]) {
  let w = 0, d = 0, l = 0, gf = 0, ga = 0, sf = 0, sa = 0, ball = 0;
  for (let i = 0; i < n; i++) {
    const { score: [h, v], shots, own } = play(5 + i * 104729, { auto: false, drive });
    sf += shots[0]; sa += shots[1]; ball += own[0] / (own[0] + own[1]);
    if (h > v) w++; else if (h < v) l++; else d++;
    gf += h; ga += v;
  }
  console.log(`${name}: W/D/L ${w}/${d}/${l}, goals ${(gf / n).toFixed(1)} : ${(ga / n).toFixed(1)}, shots ${(sf / n).toFixed(1)} : ${(sa / n).toFixed(1)}, possession ${((ball / n) * 100).toFixed(0)} %`);
  if (name === 'quick player') assert(w > n * 0.7, 'the match is not beatable');
  else if (name === 'ordinary player') assert(w > n * 0.35 && l > 0, 'too hard for most, or no contest');
  else assert(l > w, 'the match wins itself');
}
// The ball goes where it is kicked: the shot pointed at the touchline and the pass pointed out
// with nobody that way both go straight there (out, unless someone is in the way); pointed at
// the goal, the shot is a shot.
for (const [kick, side] of [['shoot', 1], ['shoot', -1], ['pass', 1], ['goal', 0]]) {
  let outs = 0, shots = 0;
  for (let seed = 0; seed < 12; seed++) {
    const s = M.drawFixture(300 + seed).sim;
    s.auto = false;
    let n = 0;
    while (!(s.hasBall && s.phase === 'play') && ++n < 60 * 120) s.step(none);
    assert(s.hasBall, `the player's man never gets the ball, seed ${seed}`);
    if (kick === 'pass') {
      // Ten metres from the touchline, nobody near
      s.active.z = s.active.pz = side * 18;
      for (const p of s.players) if (p !== s.active && Math.hypot(p.x - s.active.x, p.z - s.active.z) < 8) p.z = p.pz = -side * 10;
      for (let i = 0; i < 20; i++) s.step(none);
      assert(s.hasBall, `lost the ball on the way to the touchline, seed ${seed}`);
    }
    const before = s.shots[0];
    const aim = kick === 'goal' ? { x: s.dir(0), z: 0, sprint: false } : { x: 0, z: side, sprint: false };
    s.step(aim);
    if (kick === 'pass') {
      // Only out when there is no man that way: move ours off that side first
      for (const p of s.players) if (p.team === 0 && p !== s.active && (p.z - s.active.z) * side > 0) p.z = s.active.z - side * 3;
      s.passOrTackle();
    } else s.shoot();
    shots += s.shots[0] - before;
    const { vx, vz } = s.ball;
    if (kick !== 'goal') assert(vz * side > 10 && Math.abs(vx) < Math.abs(vz) * 0.15, `${kick} pointed across went ${vx.toFixed(1)}, ${vz.toFixed(1)}, seed ${seed}`);
    for (let i = 0; i < 150 && s.phase === "play"; i++) s.step(none);
    if (s.phase === 'dead' && Math.abs(s.ball.z) >= 27.5) outs++;
  }
  if (kick === 'goal') assert(shots === 12, `pointed at the goal, only ${shots} of 12 were shots`);
  else assert(outs >= 8, `${kick} towards the touchline went out only ${outs} of 12 times`);
}
console.log('Kicks go where they are pointed.');
console.log('Match checks passed.');
