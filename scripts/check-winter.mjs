import { build } from 'esbuild';
import assert from 'node:assert/strict';

const { outputFiles } = await build({ entryPoints: ['src/winter/Slalom.ts'], bundle: true, format: 'esm', write: false });
const { Slalom, PENALTY } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

for (const sport of ['ski', 'snowboard']) {
  const race = new Slalom(480);
  function run(fps, aim, brake = false) {
    race.start(sport);
    race.step(2, 1, false, 0.25);
    assert.equal(race.distance, 0);
    for (let i = 0; i < fps * 180 && race.phase !== 'finish'; i++) {
      const side = race.gates[race.passed]?.offset ?? 0;
      race.step(1 / fps, aim ? Math.sign(side) : 0, brake, 0.25);
      assert(Math.abs(race.offset) <= 1.15);
    }
    assert.equal(race.phase, 'finish');
    assert.equal(race.passed, race.gates.length);
    assert.equal(race.missed, aim ? 0 : race.gates.filter(g => g.offset !== 0).length);
    assert.equal(race.score, race.time + PENALTY * race.missed);
    const score = race.score;
    race.step(1, 0, false, 0.25);
    assert.equal(race.score, score);
    return score;
  }
  const time = run(60, true);
  assert(Math.abs(time - run(20, true)) < 0.05);
  assert(run(30, true, true) > time);
  assert(run(60, false) > time);
  race.start();
  assert.equal(race.phase, 'choose');
  assert.equal(race.score, 0);
  console.log(sport, race.gates.length, 'gates, clean run', time.toFixed(2), 's');
}
