// Writes src/world/basinRoadIndex.json: every road of every streamed chunk (name, OSM width,
// polyline, flags: 1 = main road (painted), 2 = the way is a road bridge itself), so code that must know all carriageways at once (street sign posts, the post
// audit in the debug API, the streamed road network's junctions in roadNetwork.ts) does not depend on which chunks happen to be loaded. A road lives
// in the chunk of its first point but can run on through up to two more chunks.
//
// Run after `node scripts/fetch-basin-osm.mjs` (which calls it at the end); standalone:
//   node scripts/build-road-index.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const chunksDir = join(root, 'public/chunks');
const roads = [];
for (const file of readdirSync(chunksDir).sort()) {
  if (!/^c_-?\d+_-?\d+\.json$/.test(file)) continue;
  const data = JSON.parse(readFileSync(join(chunksDir, file), 'utf8'));
  const bridgeWays = new Set((data.bridges ?? []).filter((b) => b.kind === 'road').map((b) => b.id.replace(/^bridge-/, '')));
  for (const r of data.roads ?? []) {
    if (!r.points || r.points.length < 2) continue;
    const isExp = r.highway === 'motorway' || r.highway === 'motorway_link';
    const flags = (r.isMain ? 1 : 0) | (bridgeWays.has(/^(?:basin|co[rs])-(\d+)-/.exec(r.id)?.[1] ?? '') ? 2 : 0) | (r.oneway ? 4 : 0) | (isExp ? 8 : 0);
    roads.push([r.name ?? '', r.width, r.points.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]), flags]);
  }
}
writeFileSync(join(root, 'src/world/basinRoadIndex.json'), JSON.stringify(roads));
console.log(`basinRoadIndex.json: ${roads.length} roads`);
