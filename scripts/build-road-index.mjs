// Writes src/world/basinRoadIndex.json: every road of every streamed chunk (name, OSM width,
// polyline, flags: bit 0 = main/painted, bit 1 = road bridge, bit 2 = oneway, bit 3 = expressway,
// bits 4..6 = OSM highway rank 0..5, bit 7 = rank present), so code that must know all carriageways
// at once (street sign posts, the post audit in the debug API, the streamed road network's junctions
// in roadNetwork.ts, trafficNetwork.ts) does not depend on which chunks happen to be loaded. A road
// lives in the chunk of its first point but can run on through up to two more chunks.
//
// Run after `node scripts/fetch-basin-osm.mjs` (which calls it at the end); standalone:
//   node scripts/build-road-index.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RANK_BY_HW = {
  motorway: 5,
  motorway_link: 5,
  trunk: 5,
  trunk_link: 5,
  primary: 5,
  primary_link: 5,
  secondary: 4,
  secondary_link: 4,
  tertiary: 3,
  tertiary_link: 3,
  unclassified: 2,
  residential: 1,
  living_street: 0,
  service: 0,
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const chunksDir = join(root, 'public/chunks');
const roads = [];
const files = readdirSync(chunksDir).filter((f) => /^c_-?\d+_-?\d+\.json$/.test(f)).sort().map((f) => JSON.parse(readFileSync(join(chunksDir, f), 'utf8')));
// A long viaduct's record lies in one chunk, the pieces of its way in several
const bridgeWays = new Set(files.flatMap((d) => d.bridges ?? []).filter((b) => b.kind === 'road').map((b) => b.id.replace(/^bridge-/, '')));
for (const data of files) {
  for (const r of data.roads ?? []) {
    if (!r.points || r.points.length < 2) continue;
    const isExp = r.highway === 'motorway' || r.highway === 'motorway_link';
    const rank = RANK_BY_HW[r.highway] ?? (r.isMain ? 3 : 1);
    const flags =
      (r.isMain ? 1 : 0) |
      (bridgeWays.has(/^(?:basin|co[rs])-(\d+)-/.exec(r.id)?.[1] ?? '') ? 2 : 0) |
      (r.oneway ? 4 : 0) |
      (isExp ? 8 : 0) |
      ((rank & 7) << 4) |
      128;
    roads.push([r.name ?? '', r.width, r.points.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10]), flags]);
  }
}
writeFileSync(join(root, 'src/world/basinRoadIndex.json'), JSON.stringify(roads));
console.log(`basinRoadIndex.json: ${roads.length} roads`);
