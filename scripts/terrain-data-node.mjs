// Fills the game's ground data store (src/world/terrainData.ts) from public/terrain/ on disk, for
// node scripts that bundle mapData.ts with esbuild. Import it before mapData.ts:
//   stdin: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'"
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TERRAIN_FILES, setTerrainData } from '../src/world/terrainData.ts';

// The bundle runs from a data: URL, so the repository root comes from the script (or the cwd)
const pub = join(globalThis.__VV_ROOT ?? process.cwd(), 'public');
const data = {};
for (const [k, f] of Object.entries(TERRAIN_FILES)) {
  // The graded road bed is optional; scripts/bake-road-grading.mjs computes it afresh
  if (k === 'grading' && (globalThis.__VV_GRADING_COMPUTE || !existsSync(join(pub, f)))) {
    data[k] = null;
    continue;
  }
  data[k] = JSON.parse(readFileSync(join(pub, f), 'utf8'));
}
setTerrainData(data);
