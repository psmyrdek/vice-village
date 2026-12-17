#!/usr/bin/env node
// The shore of Zarzecze: the terrain must not cover the wał's path, crest or slabs, and no road
// within 150 m of the lake may slope or lean more than a real one. Exits 1 when it does.
//   npm run test:shore
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_COVERED = { path: 0, crest: 0, slabs: 1, grass: 1 }; // % of samples
const MAX_PATH_GRADE = 6; // %
const MAX_GRADE = 12; // %
const MAX_CROSS = 4; // %

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'shore-'));
const out = join(dir, 'check.mjs');
await build({
  stdin: {
    contents: `import ${JSON.stringify(join(root, 'scripts/terrain-data-node.mjs'))}; export { shoreReport, checkSola } from ${JSON.stringify(join(root, 'scripts/shore-world.ts'))};`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  logLevel: 'error',
  loader: { '.png': 'empty' },
});
globalThis.__VV_ROOT = root;
const { shoreReport, checkSola } = await import(pathToFileURL(out).href);
const r = shoreReport();
rmSync(dir, { recursive: true, force: true });

checkSola();
console.log('ok   Soła at the Tresna outlet and under Beskidzka');
let bad = 0;
const line = (ok, text) => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
};
for (const [k, v] of Object.entries(r.wal)) {
  line(v.coveredPct <= MAX_COVERED[k], `wał ${k}: ${v.coveredPct.toFixed(1)} % under the terrain (worst ${v.worst.toFixed(2)} m at ${v.at})`);
}
line(r.pathGrade.worstPct <= MAX_PATH_GRADE, `wał path grade: ${r.pathGrade.worstPct.toFixed(1)} % at ${r.pathGrade.at}`);
r.roads.sort((a, b) => Math.max(b.gradePct / MAX_GRADE, b.crossPct / MAX_CROSS) - Math.max(a.gradePct / MAX_GRADE, a.crossPct / MAX_CROSS));
const steep = r.roads.filter((q) => q.gradePct > MAX_GRADE || q.crossPct > MAX_CROSS);
line(steep.length === 0, `${r.roads.length} roads by the shore, ${steep.length} too steep or leaning`);
for (const q of steep.length ? steep : r.roads.slice(0, 5)) {
  console.log(`       ${q.name}: grade ${q.gradePct.toFixed(1)} % at ${q.gradeAt}, crossfall ${q.crossPct.toFixed(1)} % at ${q.crossAt}`);
}
process.exit(bad ? 1 : 0);
