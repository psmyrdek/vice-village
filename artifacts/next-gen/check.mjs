import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const outfile = join(mkdtempSync(join(tmpdir(), 'vv-check-')), 'tests.mjs');
await build({
  stdin: { contents: `
    import './scripts/terrain-data-node.mjs';
    import "./artifacts/next-gen/browser-stub.js";
    export * from './src/world/Loops.ts';
    export * from './src/world/Runs.ts';
    export * from './src/save/ProgressStore.ts';
  `, resolveDir: process.cwd() },
  bundle:true, platform:'node', format:'esm', outfile, loader:{'.png':'empty'}
});
globalThis.__VV_ROOT = process.cwd();
const { LoopRace, LOOPS, progress, RunTracker, RUN_SITES, mergeDocs } = await import(outfile);
const race = new LoopRace();
for (const loop of LOOPS) {
  race.start(loop);
  const [a,b,c] = loop.stops;
  const visit = (p, drowned=false) => race.update(1,p.x,p.z,drowned);
  assert(!visit(b));
  assert(visit(a));
  assert(!visit(c));
  assert(!visit(b,true));
  assert(visit(b));
  assert(visit(c));
  assert(visit(a));
  assert(!race.active && race.record);
  assert.equal(progress.doc.loops[loop.id],5);
  race.start(loop);
  visit(a);
  race.start(null);
  assert(!visit(b));
}
console.log(LOOPS.length,'loops passed');
