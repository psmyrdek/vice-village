// Sensitivity suite: inject known defects into a real built core scene and
// prove the house auditor (scripts/world-audit-lib.mjs) fires the exact
// category for each one. The suite passes only if every injected defect is
// detected and the unmodified scene produces zero certain findings — the
// tolerances themselves are never relaxed here.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { writeFile, mkdir } from 'node:fs/promises';
import { loadWorld, chunks, segments } from './world-test-support.mjs';
import { renderedRoadAudit } from './road-solid-audit.mjs';
import { createHouseAuditor } from './world-audit-lib.mjs';

const m = await loadWorld();
const all = await chunks();
const roads = [...m.ROADS, ...all.flatMap((c) => segments(c.data))];
const car = new m.CarPhysics(), bike = new m.BikePhysics(), walker = new m.WalkerPhysics();
const movers = [
  { id: 'car', radius: car.capsuleRadius, halfSpan: car.capsuleHalfSpan },
  { id: 'road-bike', radius: bike.bikeRadius, halfSpan: 0 },
  { id: 'mtb', radius: bike.bikeRadius, halfSpan: 0 },
  { id: 'walker', radius: walker.radius, halfSpan: 0 },
];
const renderedRoads = renderedRoadAudit(m, all);

function freshCoreAudit(mutate) {
  const auditor = createHouseAuditor(m, { roads, renderedRoads, movers });
  const core = m.buildZarzeczeBuildings(m.OSM_BUILDINGS, m.ROADS, m.LANDMARKS);
  if (mutate) mutate(core);
  auditor.auditScene(core, 'core-sensitivity');
  return auditor;
}

// One real wall instance + its collider, addressed by sourceId.
function sampleWall(core, pick) {
  const mesh = core.group.children.find((c) => c.isInstancedMesh && c.userData.collisionRole === 'wall');
  const idx = pick(mesh.count);
  const sourceId = mesh.userData.sourceIds[idx];
  const collider = core.colliders.find((c) => c.sourceId === sourceId);
  assert(collider, `fixture wall ${sourceId} has no collider`);
  return { mesh, idx, sourceId, collider };
}
function transformInstance({ mesh, idx }, apply) {
  const mat = new THREE.Matrix4();
  mesh.getMatrixAt(idx, mat);
  const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
  mat.decompose(pos, quat, scale);
  apply(pos, quat, scale);
  mat.compose(pos, quat, scale);
  mesh.setMatrixAt(idx, mat);
  mesh.instanceMatrix.needsUpdate = true;
}
function moveCollider(c, dx, dz) {
  c.minX += dx; c.maxX += dx; c.minZ += dz; c.maxZ += dz;
  if (c.oriented) { c.oriented.x += dx; c.oriented.z += dz; }
  if (c.polygon) for (const p of c.polygon) { p.x += dx; p.z += dz; }
  if (c.polyXZ) for (let i = 0; i < c.polyXZ.length; i += 2) { c.polyXZ[i] += dx; c.polyXZ[i + 1] += dz; }
}
function centreOf(c) { return { x: (c.minX + c.maxX) / 2, z: (c.minZ + c.maxZ) / 2 }; }
function nearestRoad(p) {
  let best = null;
  for (const r of roads) {
    const dx = r.x2 - r.x1, dz = r.z2 - r.z1, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p.x - r.x1) * dx + (p.z - r.z1) * dz) / l2));
    const d = Math.hypot(p.x - (r.x1 + t * dx), p.z - (r.z1 + t * dz));
    if (!best || d < best.d) best = { road: r, d };
  }
  return best;
}

const certainIn = (auditor) => auditor.reports.filter((r) => r.severity === 'certain');
function expectFired(name, auditor, category, idHint) {
  const hits = certainIn(auditor).filter((r) => r.category === category && (!idHint || r.id.includes(idHint)));
  assert(hits.length > 0, `sensitivity ${name}: auditor stayed silent about injected '${category}'`);
  assert(hits.every((r) => Number.isFinite(r.x) && Number.isFinite(r.z) && typeof r.id === 'string'));
  return hits;
}

// Case 0: the untouched real core must be clean — otherwise every later
// "detection" could be background noise.
const clean = freshCoreAudit();
const cleanCertain = certainIn(clean);
assert.equal(cleanCertain.length, 0, `unmodified core is not clean: ${cleanCertain.map((r) => r.category).join(',')}`);
const cleanCategories = new Set(clean.reports.map((r) => r.category));

const results = [];
function record(name, categories, detail) { results.push({ name, categories, detail }); }

// Case 1: collider that claims a house the mesh does not contain (orphan).
{
  const aud = freshCoreAudit((core) => {
    const c = m.rotatedBox(-900.5, 500.5, 8, 8, 0.3, 'house:-900.5,500.5');
    c.minY = 0; c.maxY = 4;
    core.colliders.push(c);
  });
  const hits = expectFired('orphan collider', aud, 'orphan-collider');
  assert(hits.some((h) => Math.abs(h.x + 900.5) < 1e-9), 'orphan finding names its coordinates');
  assert(!cleanCategories.has('orphan-collider'));
  record('orphan collider', ['orphan-collider'], 'synthetic house: collider without any solid');
}

// Case 2: a wall whose collider went missing.
{
  let id;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => n >> 1);
    id = w.sourceId;
    core.colliders.splice(core.colliders.indexOf(w.collider), 1);
  });
  expectFired('missing collider', aud, 'missing-wall-collider', id);
  record('missing collider', ['missing-wall-collider'], `removed collider of ${id}`);
}

// Case 3: wall yawed +0.44 rad after its collider was built.
{
  let id;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => n >> 2);
    id = w.sourceId;
    transformInstance(w, (_p, q) => q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.44)));
  });
  expectFired('yaw mismatch', aud, 'collider-outside-solid', id);
  expectFired('yaw mismatch', aud, 'solid-outside-collider', id);
  record('instance yaw +0.44 rad', ['collider-outside-solid', 'solid-outside-collider'], id);
}

// Case 4: wall scaled to half size inside its collider.
{
  let id;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => (n * 3) >> 2);
    id = w.sourceId;
    transformInstance(w, (_p, _q, s) => s.multiplyScalar(0.5));
  });
  expectFired('scale mismatch', aud, 'collider-outside-solid', id);
  record('instance scale 0.5', ['collider-outside-solid'], id);
}

// Case 5: wall translated 3 m away from its collider.
{
  let id;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => n >> 3);
    id = w.sourceId;
    transformInstance(w, (p) => { p.x += 3; });
  });
  expectFired('translated solid', aud, 'solid-outside-collider', id);
  expectFired('translated solid', aud, 'collider-outside-solid', id);
  record('instance translated 3 m', ['solid-outside-collider', 'collider-outside-solid'], id);
}

// Case 6: collider slid 4 m onto the adjacent road while the solid stands
// still — a ghost wall that would stop movers next to an empty lot.
{
  let id, toRoad;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => (n * 5) >> 3);
    id = w.sourceId;
    const c0 = centreOf(w.collider);
    const near = nearestRoad(c0);
    toRoad = { dx: (near.road.x1 + near.road.x2) / 2 - c0.x, dz: (near.road.z1 + near.road.z2) / 2 - c0.z };
    const s = 4 / Math.hypot(toRoad.dx, toRoad.dz || 1);
    moveCollider(w.collider, toRoad.dx * s, toRoad.dz * s);
  });
  expectFired('collider onto road', aud, 'collider-outside-solid', id);
  record('collider shifted 4 m onto a real road', ['collider-outside-solid'], id);
}

// Case 7: the solid itself driven 4 m into the carriageway: certain road
// intrusion plus the mover-clearance review finding behind it.
{
  let id;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => (n * 7) >> 3);
    id = w.sourceId;
    const c0 = centreOf(w.collider);
    const near = nearestRoad(c0);
    const mid = { x: (near.road.x1 + near.road.x2) / 2, z: (near.road.z1 + near.road.z2) / 2 };
    const s = (near.d + near.road.width / 2) / (Math.hypot(mid.x - c0.x, mid.z - c0.z) || 1);
    const dx = (mid.x - c0.x) * s, dz = (mid.z - c0.z) * s;
    // Settle the moved solid on the ground of its new site, like a real relocation would.
    transformInstance(w, (p) => {
      p.y += m.getTerrainHeight(p.x + dx, p.z + dz) - m.getTerrainHeight(p.x, p.z);
      p.x += dx; p.z += dz;
    });
    moveCollider(w.collider, dx, dz);
    w.collider.minY = undefined; w.collider.maxY = undefined;
  });
  const intrusions = certainIn(aud).filter((r) => r.id.includes(id)
    && (r.category === 'solid-on-carriageway' || r.category === 'rendered-asphalt-overlap'));
  assert(intrusions.length > 0, `sensitivity: house shoved into the road went unnoticed: ${aud.reports.filter((r) => r.id.includes(id)).map((r) => r.category).join(',') || 'silence'}`);
  const moverHits = aud.reports.filter((r) => r.category.startsWith('mover-clearance:') && r.id.includes(id));
  assert(moverHits.length > 0, 'sensitivity: house in the road must also raise mover-clearance reviews');
  record('solid + collider moved onto a real road', [...new Set([...intrusions.map((r) => r.category), ...moverHits.map((r) => r.category)])], id);
}

// Case 8: relocated house dropped into the lake (solid and collider move as
// one, so only the water rule may fire).
{
  let id, steps = 0;
  const aud = freshCoreAudit((core) => {
    const w = sampleWall(core, (n) => {
      // start from the easternmost wall instance: closest to the lake
      let best = 0, mesh = core.group.children.find((c) => c.isInstancedMesh && c.userData.collisionRole === 'wall');
      const mat = new THREE.Matrix4(), v = new THREE.Vector3();
      for (let i = 1; i < mesh.count; i++) {
        mesh.getMatrixAt(i, mat); v.setFromMatrixPosition(mat);
        const b = new THREE.Vector3(); mesh.getMatrixAt(best, mat); b.setFromMatrixPosition(mat);
        if (v.x > b.x) best = i;
      }
      return best;
    });
    id = w.sourceId;
    for (let guard = 0; guard < 120; guard++) {
      const c = centreOf(w.collider);
      if (m.isPointInLake(c.x, c.z)) break;
      transformInstance(w, (p) => { p.x += 4; });
      moveCollider(w.collider, 4, 0);
      steps++;
    }
    assert(m.isPointInLake(centreOf(w.collider).x, centreOf(w.collider).z), 'case 8: never reached the lake');
  });
  const hits = expectFired('relocation into water', aud, 'relocated-into-water', id);
  assert(hits[0].metres >= 1);
  record('relocated house into the lake', ['relocated-into-water'], `${id} after ${steps * 4} m east`);
}

// Case 9: two retained houses sharing ground -> review finding, not certain.
{
  const aud = freshCoreAudit();
  const a = m.rotatedBox(1200.5, 1200.5, 8, 6, 0, 'house:1200.5,1200.5');
  const b = m.rotatedBox(1205.5, 1200.5, 8, 6, 0, 'house:1205.5,1200.5'); // 5 m centres, 8 m wide -> 3 m overlap
  a.minY = 0; a.maxY = 4; b.minY = 0; b.maxY = 4;
  aud.houses.push(
    { id: a.sourceId, chunk: 'core-sensitivity', collider: a, centre: new THREE.Vector3(1200.5, 0, 1200.5) },
    { id: b.sourceId, chunk: 'core-sensitivity', collider: b, centre: new THREE.Vector3(1205.5, 0, 1200.5) },
  );
  const before = aud.reports.length;
  aud.auditHousePairs();
  const overlap = aud.reports.slice(before).find((r) => r.id.includes('1200.5') && r.id.includes('1205.5'));
  assert(overlap, 'sensitivity: overlapping houses not reported');
  assert.equal(overlap.category, 'house-house-overlap');
  assert(Math.abs(overlap.metres - 3) < 0.01, `expected 3 m overlap depth, got ${overlap.metres}`);
  assert.equal(overlap.severity, 'review');
  assert(!cleanCategories.has('house-house-overlap'));
  record('house-house overlap pair', ['house-house-overlap'], 'synthetic 3 m penetration, review severity');
}

// Case 10: two colliders at the same spot but vertically stacked must NOT
// be reported (height separation works).
{
  const aud = freshCoreAudit();
  const a = m.rotatedBox(1210.5, 1210.5, 8, 6, 0, 'house:1210.5,1210.5');
  const b = m.rotatedBox(1212.5, 1210.5, 8, 6, 0, 'house:1212.5,1210.5');
  a.minY = 0; a.maxY = 3; b.minY = 6; b.maxY = 9; // bridge-level separation
  aud.houses.push(
    { id: a.sourceId, chunk: 'core-sensitivity', collider: a, centre: new THREE.Vector3(1210.5, 0, 1210.5) },
    { id: b.sourceId, chunk: 'core-sensitivity', collider: b, centre: new THREE.Vector3(1212.5, 0, 1210.5) },
  );
  const before = aud.reports.length;
  aud.auditHousePairs();
  const stacked = aud.reports.slice(before).filter((r) => r.id.includes('1210.5') || r.id.includes('1212.5'));
  assert.equal(stacked.length, 0, `height-separated overlap must not be reported: ${stacked.map((r) => r.category).join(',')}`);
  record('vertical separation ignored', [], 'stacked colliders correctly produce no finding');
}

const report = {
  note: 'Each case injects one defect into a freshly built real core scene and requires the auditor to fire the named category. Case 0 proves the unmodified scene yields zero certain findings, so no detection below is background noise.',
  cleanCore: { certain: cleanCertain.length, review: clean.reports.length },
  cases: results,
};
await mkdir('artifacts/world-collisions', { recursive: true });
await writeFile('artifacts/world-collisions/sensitivity.json', JSON.stringify(report, null, 2) + '\n');
console.log(`Audit sensitivity: ${results.length} injected-defect cases detected (${results.map((r) => r.categories.join('+') || 'none').join(', ')}); clean core certain=${cleanCertain.length}.`);
