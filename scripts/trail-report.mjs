// How much of each MTB trail goes downhill (src/world/trailStats.ts; __vv.trailStats() in the
// game): length, drop, average grade, shares over 6 / 12 / 20 % down and near flat, the longest
// flat stretch, the steepest grade, climbs of the ground at the line and the most fill.
//   node scripts/trail-report.mjs [--json out.json]
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundled = await build({
  stdin: {
    contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'; export { allTrailStats } from './src/world/trailStats.ts'",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'error',
});
globalThis.__VV_ROOT = root;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

const stats = M.allTrailStats(M.getTerrainHeight);
const cols = [
  ['id', 10], ['length', 7], ['drop', 7], ['avgGrade', 9], ['over6', 6], ['over12', 7], ['over20', 7], ['flat', 6],
  ['longestFlat', 12], ['longestFlatAt', 14], ['steepest', 9], ['groundClimb', 12], ['groundMaxRise', 14], ['maxFill', 8],
];
console.log(cols.map(([k, w]) => k.padEnd(w)).join(''));
for (const s of stats) console.log(cols.map(([k, w]) => String(s[k]).padEnd(w)).join(''));
const j = process.argv.indexOf('--json');
if (j > 0) writeFileSync(process.argv[j + 1], JSON.stringify(stats, null, 1));
