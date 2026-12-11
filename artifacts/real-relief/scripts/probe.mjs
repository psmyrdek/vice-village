import { dirname, join } from 'node:path';
import { build } from 'esbuild';
const root = process.cwd();
const bundled = await build({ stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'; export * from './src/world/roadGrading.ts'; export {measureRoadSteps} from './src/world/roadSteps.ts'; export {roadBedWeight, readRoadBedY} from './src/world/przegibekCorridor.ts'; export {roadLines} from './src/world/roadSteps.ts'", resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
globalThis.__VV_ROOT = root; globalThis.__VV_GRADING_COMPUTE = true;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
globalThis.M = M;
const code = process.argv[2];
console.log(JSON.stringify(await eval(code)));
