#!/usr/bin/env node
// Map-wide road validator (src/world/roadCheck.ts, also `__vv.roadCheck()` in the game): ribbon
// overlap, crossing markings, terrain through the asphalt, junctions without kerb fillets and
// height steps, and kerb / pavement levels along every pavement (kerbGap, pavementBelowRoad,
// kerbFloating, kerbBuried, terrainAbovePavement, pavementMoverMismatch), over the core and every
// streamed chunk.
//
//   node scripts/road-check.mjs                 the current builder (area surface)
//   node scripts/road-check.mjs --legacy        the old per-way ribbons, no lane model (baseline)
//   node scripts/road-check.mjs --checkpoint1   area surface + lane model, no tapers / added fillets
//   node scripts/road-check.mjs --json out.json full report with positions
//   node scripts/road-check.mjs --fail          exit 1 when a defect class the builder must keep
//                                               at zero is not (ribbonOverlap, markingsCrossing,
//                                               regionFailures)
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const mode = args.includes('--legacy') ? 'legacy' : args.includes('--checkpoint1') ? 'checkpoint1' : 'area';
const jsonAt = args.indexOf('--json');
const dir = mkdtempSync(join(tmpdir(), 'road-check-'));
const out = join(dir, 'check.mjs');
await build({
  stdin: {
    contents: `import ${JSON.stringify(join(root, 'scripts/terrain-data-node.mjs'))}; import { roadCheck } from ${JSON.stringify(join(root, 'src/world/roadCheck.ts'))}; export default roadCheck;`,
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
// --no-grading: the ground without the road beds (roadGrading.ts), for a before / after
if (args.includes('--no-grading')) globalThis.__VV_NO_GRADING = true;
const { default: roadCheck } = await import(pathToFileURL(out).href);
const report = roadCheck({ mode, places: 200 });
rmSync(dir, { recursive: true, force: true });
console.log(`road check (${report.mode}, ${report.ms} ms)`);
for (const [k, v] of Object.entries(report.counts)) console.log(`  ${k.padEnd(28)} ${v}`);
for (const [k, list] of Object.entries(report.places)) {
  if (!list.length) continue;
  console.log(`  ${k}: ${list.slice(0, 8).map((p) => `(${p.x},${p.z})${p.info ? ' ' + p.info : ''}`).join(' ')}${list.length > 8 ? ' …' : ''}`);
}
if (jsonAt >= 0) writeFileSync(args[jsonAt + 1], JSON.stringify(report, null, 1));
if (args.includes('--fail') && (report.counts.ribbonOverlap || report.counts.markingsCrossing || report.counts.regionFailures)) process.exit(1);
