// Writes public/terrain/roadGrading.json: the graded longitudinal bed of every road on the map
// (src/world/roadGrading.ts), computed by the game's own code from the roads and the natural
// ground, so the game reads it at boot instead of computing it (about 130 ms on a desktop).
// Re-run after changing the roads (osmZarzecze.json, basinRoadIndex.json), the ground
// (public/terrain/*), the Przegibek bed, the bridges or level crossings; the game falls back to
// computing it (with a console warning) when the file was baked for other roads.
//   node scripts/bake-road-grading.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundled = await build({
  stdin: {
    contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'; export { packRoadGrading, roadGradingStats, setRoadGradingKeepOut } from './src/world/roadGrading.ts'",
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
globalThis.__VV_GRADING_COMPUTE = true;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
// Every building of the map (the core's OSM footprints and the basin's, as the forest reads
// them): the cut / fill slopes stop at them
const core = JSON.parse(readFileSync(join(root, 'src/world/osmZarzecze.json'), 'utf8')).buildings.map((b) => [b.x, b.z, b.w, b.d, b.rot ?? 0]);
const basin = JSON.parse(readFileSync(join(root, 'public/chunks/map-buildings.json'), 'utf8'));
// ... those where the bed moves the ground under them (footprint grown by 3 m) by over 30 cm
const moved = ([x, z, w, d, rot]) => {
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  for (const u of [-1, -0.5, 0, 0.5, 1]) {
    for (const v of [-1, -0.5, 0, 0.5, 1]) {
      const lx = u * (w / 2 + 3);
      const lz = v * (d / 2 + 3);
      const px = x + lx * c - lz * sn;
      const pz = z + lx * sn + lz * c;
      if (Math.abs(M.computeTerrainHeight(px, pz) - M.naturalTerrainHeight(px, pz)) > 0.3) return true;
    }
  }
  return false;
};
M.setRoadGradingKeepOut([...core, ...basin].filter(moved));
const out = M.packRoadGrading();
const file = join(root, 'public/terrain/roadGrading.json');
writeFileSync(file, JSON.stringify(out));
const s = M.roadGradingStats;
console.log(`${s.ways} ways, ${s.nodes} nodes, computed in ${s.ms} ms; max cut ${s.maxCut} m, max fill ${s.maxFill} m (at ${s.at})`);
console.log(`${out.keep.length / 5} buildings beside graded roads keep their ground`);
console.log(`wrote ${file}: ${(JSON.stringify(out).length / 1024).toFixed(0)} KB`);
