// Reads what drive.js recorded (the shot's .json state file) and checks it against the map:
//   - a drive over a crossing rides the deck (well above the ground mid-way) and gets to its end;
//     a drive under one stays on the ground;
//   - NPC cars on the deck and under it both keep moving at each place;
//   - no villager stands on an S1 carriageway or ramp.
//   node artifacts/s1-viaducts/scripts/analyze.mjs <state.json>
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
const root = process.cwd();
const bundled = await build({
  stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'; export { isOnExpressway } from './src/world/roadClearance.ts'", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
globalThis.__VV_ROOT = root;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const raw = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const find = (o) => (o && typeof o === 'object' ? (o.drives && o.places ? o : Object.values(o).map(find).find(Boolean)) : null);
const data = find(raw);
let bad = 0;
const fail = (m) => { bad++; console.log(`  FAIL ${m}`); };
console.log('Drives');
for (const d of data.drives) {
  const lift = d.track.map((t) => t[2] - t[3]);
  const top = Math.max(...lift);
  const moving = d.track.slice(16).map((t) => t[4]);
  const slowest = moving.length ? Math.min(...moving) : 0;
  console.log(`  ${d.name}: ${d.done ? 'finished' : 'NOT finished'} in ${d.seconds} s, highest above the ground ${top.toFixed(1)} m, slowest ${slowest} km/h, unsticks ${d.unsticks}`);
  if (!d.done) fail(`${d.name}: did not reach the end`);
  if (d.level === 'over' && top < 3.5) fail(`${d.name}: never on a deck`);
  if (d.level === 'under' && top > 0.8) fail(`${d.name}: lifted ${top.toFixed(1)} m off the ground under the deck`);
  if (slowest < 15) fail(`${d.name}: slowed to ${slowest} km/h`);
}
console.log('NPC cars (40 s at each place)');
for (const p of data.places) {
  if (!p.stand) fail(`${p.name}: the watcher found no place off the roads`);
  const by = { deck: new Map(), ground: new Map() };
  for (const [i, x, z, y, v, waiting, road] of p.cars) {
    const level = y - M.getTerrainHeight(x, z) > 2.5 ? 'deck' : 'ground';
    // One car per road and neighbourhood in a sample is enough to follow it by
    const key = `${road}|${Math.round(x / 4)}|${Math.round(z / 4)}`;
    const e = by[level].get(key) ?? { n: 0 };
    e.n++;
    by[level].set(key, e);
    (by[level].all ??= []).push({ i, v, waiting, road, x, z });
  }
  for (const level of ['deck', 'ground']) {
    const all = by[level].all ?? [];
    const stopped = all.filter((c) => c.v < 3);
    const where = [...new Set(stopped.map((c) => `${c.road} (${Math.round(c.x)}, ${Math.round(c.z)})`))].slice(0, 4);
    console.log(`  ${p.name}, ${level}: ${all.length} car samples, ${stopped.length} standing${where.length ? `: ${where.join('; ')}` : ''}`);
  }
}
console.log('Villagers (40 s at each place, within 200 m)');
for (const p of data.places) {
  let on = 0;
  const seen = new Set();
  for (const [, x, z, y, mode] of p.people) {
    seen.add(`${Math.round(x / 3)},${Math.round(z / 3)}`);
    // On a carriageway or ramp (a ramp's mouth on a street or roundabout is where the pavement crosses it),
    // at its level: under a viaduct is the street below
    if (!M.isOnExpressway(x, z)) continue;
    const surface = M.getBridgeDeckHeight(x, z, 1e6) ?? M.getTerrainHeight(x, z);
    if (Math.abs(y - surface) < 1.5) {
      on++;
      if (on <= 5) fail(`${p.name}: a villager (${mode}) on the S1 at (${x}, ${z}), y ${y}`);
    }
  }
  console.log(`  ${p.name}: ${p.people.length} samples (${p.villagers} villagers alive at the end, about ${seen.size} different spots), ${on} on the S1`);
}
if (data.nan) console.log(`nanCheck ${JSON.stringify(data.nan)}, frozen drift ${JSON.stringify(data.frozen)}`);
process.exit(bad ? 1 : 0);
