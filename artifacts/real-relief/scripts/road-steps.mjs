// Road smoothness over the whole map in node (the same numbers as __vv.roadSteps()):
//   node artifacts/real-relief/scripts/road-steps.mjs [out.json]
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const t0 = performance.now();
const bundled = await build({
  stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/roadSteps.ts'; export * from './src/world/mapData.ts'; export * from './src/world/roadGrading.ts'", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
globalThis.__VV_ROOT = root;
const t1 = performance.now();
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const t2 = performance.now();
const rep = M.measureRoadSteps({ top: 25 });
if (M.roadGradingStats) rep.grading = M.roadGradingStats;
rep.initMs = Math.round(t2 - t1);
console.log(JSON.stringify({ ...rep, worst: undefined }, null, 1));
for (const w of rep.worst) console.log(w.curv.toFixed(2), w.step.toFixed(2), w.name, w.at.join(','), w.length + ' m');
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(rep, null, 1));
