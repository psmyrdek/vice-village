// Runs the full corridor baking pipeline (AGENTS.md order) after adding or changing a corridor
// in scripts/corridors-osm.mjs:
//   1. fetch-basin-osm.mjs --corridors (also runs build-road-index.mjs)
//   2. fetch-relief.mjs sheets landcover  (skipped with --local)
//   3. fetch-lidar.mjs --corridors --sheets  (skipped with --local)
//   4. bake-lidar.mjs
//   5. bake-basin-trees.mjs
//   6. bake-relief.mjs
//   7. fetch-basin-furniture.mjs --corridors
//   8. bake-road-grading.mjs
//   9. build-run-routes.mjs
//
// Usage: npm run bake:corridors [-- --local]
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const localOnly = process.argv.includes('--local');

const steps = [
  ['scripts/fetch-basin-osm.mjs', '--corridors'],
  ...(localOnly ? [] : [['scripts/fetch-relief.mjs', 'sheets', 'landcover'], ['scripts/fetch-lidar.mjs', '--corridors', '--sheets']]),
  ['scripts/bake-lidar.mjs'],
  ['scripts/bake-basin-trees.mjs'],
  ['scripts/bake-relief.mjs'],
  ['scripts/bake-expressway-nmt.mjs'],
  ['scripts/fetch-basin-furniture.mjs', '--corridors'],
  ['scripts/bake-road-grading.mjs'],
  ['scripts/build-run-routes.mjs'],
];

for (const args of steps) {
  console.log(`\n=== node ${args.join(' ')} ===`);
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}
console.log('\nbake:corridors done');
