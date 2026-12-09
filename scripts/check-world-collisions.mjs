import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { renderedRoadAudit } from './road-solid-audit.mjs';
import { createHouseAuditor } from './world-audit-lib.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { loadWorld, chunks, segments } from './world-test-support.mjs';

const baseline = process.argv.includes('--baseline');
const overrides = {};
if (baseline) {
  let s = execFileSync('git', ['show', '1319959:src/world/BuildingBuilder.ts'], { encoding: 'utf8' });
  s = s.replace('    mesh.castShadow = castShadow;', '    mesh.userData.sourceIds = items.map(b => `house:${b.x},${b.z}`);\n    if(setTransform === placeWall) mesh.userData.collisionRole="wall";\n    mesh.castShadow = castShadow;');
  overrides['BuildingBuilder.ts'] = s;
}
const m = await loadWorld(overrides), all = await chunks();
const roads = [...m.ROADS, ...all.flatMap(c => segments(c.data))];
const renderedRoads = renderedRoadAudit(m, all);
const car = new m.CarPhysics(), bike = new m.BikePhysics(), walker = new m.WalkerPhysics();
const movers = [
  { id: 'car', radius: car.capsuleRadius, halfSpan: car.capsuleHalfSpan },
  { id: 'road-bike', radius: bike.bikeRadius, halfSpan: 0 },
  { id: 'mtb', radius: bike.bikeRadius, halfSpan: 0 },
  { id: 'walker', radius: walker.radius, halfSpan: 0 },
];
const auditor = createHouseAuditor(m, { roads, renderedRoads, movers });

const core = m.buildZarzeczeBuildings(m.OSM_BUILDINGS, m.ROADS, m.LANDMARKS);
auditor.auditScene(core, 'core');
for (const { file, data } of all) auditor.auditScene(m.buildStreamedHouses(data.buildings, segments(data)), file.slice(2, -5));
const housePairReportsFrom = auditor.reports.length;
auditor.auditHousePairs();

// Distinguish house-house overlaps inherited from OSM geometry from those
// *created* by the road-clearance relocation: rerun placement with relocations
// disabled and compare pair identities (position-independent, OSM-way based).
// An overlap the relocation itself created is a certain defect of this system.
const before = createHouseAuditor(m, { roads, renderedRoads, movers });
const beforeOverlaps = [];
before.auditScene(m.buildZarzeczeBuildings(m.OSM_BUILDINGS, m.ROADS, m.LANDMARKS, { applyRelocations: false }), 'core');
for (const { file, data } of all) {
  before.auditScene(m.buildStreamedHouses(data.buildings, segments(data), { applyRelocations: false }), file.slice(2, -5));
}
before.auditHousePairs(beforeOverlaps);
const beforeIds = new Set(beforeOverlaps.map((r) => r.id));
let relocationCreated = 0;
for (const r of auditor.reports.slice(housePairReportsFrom)) {
  if (beforeIds.has(r.id)) continue;
  r.category = 'house-house-overlap-by-relocation';
  r.severity = 'certain';
  relocationCreated++;
}

const { reports, counters } = auditor;
reports.sort((a, b) => a.chunk.localeCompare(b.chunk) || a.id.localeCompare(b.id) || a.category.localeCompare(b.category) || String(a.road).localeCompare(String(b.road)));
const certain = reports.filter(r => r.severity === 'certain').length, review = reports.length - certain;
const categories = reports.reduce((out, r) => ((out[r.category] = (out[r.category] ?? 0) + 1), out), {});
const report = {
  scope: 'Procedural house walls/foundations: core and all content chunk files, plus house-collider pairs and relocated positions. Tree trunk colliders are certified by check-tree-colliders.mjs; landmarks by the plaza regression. Imported props, bridge barriers, trains and water obstacles are not certified.',
  asphaltTriangles: renderedRoads.triangles, chunks: all.length,
  buildings: counters.buildings, instances: counters.instances, colliders: counters.colliders,
  movers, moverClearanceChecks: counters.moverClearanceChecks,
  relocatedHouses: counters.relocatedHouses, maxRelocationM: +counters.maxRelocationM.toFixed(3),
  houseHouseOverlaps: auditor.reports.length - housePairReportsFrom, relocationCreatedOverlaps: relocationCreated,
  certain, review, categories, reports,
};
await mkdir('artifacts/world-collisions', { recursive: true });
if (baseline) {
  await writeFile('artifacts/world-collisions/before.json.gz', gzipSync(JSON.stringify(report, null, 2) + '\n'));
  await writeFile('artifacts/world-collisions/before-summary.json', JSON.stringify({ ...report, reports: reports.slice(0, 8) }, null, 2) + '\n');
} else await writeFile('artifacts/world-collisions/audit.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, reports: reports.slice(0, 8) }, null, 2));
if (!baseline) assert.equal(certain, 0, 'certain world collision failures; see artifacts/world-collisions/audit.json');
export { };
