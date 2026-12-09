// Tree collider certification: the round collider must match the actually rendered
// trunk at mover body heights, for every species variant, size, stretch, lean and
// yaw (core kit), and for every instanced chunk trunk against its own triangles.
// The oracle measures the transformed stem triangles directly, not the spec formula.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFile, writeFile } from 'node:fs/promises';
import { loadWorld, chunks } from './world-test-support.mjs';

const m = await loadWorld();
const realTrees = JSON.parse(await readFile('src/world/zarzeczeTrees.json', 'utf8'));
const BAND = [-0.25, 1.9];
const v = new THREE.Vector3();

/** Solid silhouette of a trunk-like prism (rings of vertices, linear between) within
 * the mover body band: interpolated cross-sections, transformed exactly like the
 * instance. Independent of the production spec's stepped scan. */
function solidBandReach(verts, matrix, origin, bandLow, bandHigh) {
  // Group the actual triangles' vertices into rings by height.
  const ringMap = new Map();
  for (let i = 0; i < verts.length; i += 3) {
    const y = Math.round(verts[i + 1] * 1e4) / 1e4;
    let ring = ringMap.get(y);
    if (!ring) ringMap.set(y, ring = []);
    const key = `${Math.round(verts[i] * 1e4)},${Math.round(verts[i + 2] * 1e4)}`;
    if (!ring.some(p => p.key === key)) ring.push({ key, x: verts[i], z: verts[i + 2] });
  }
  const rings = [...ringMap.entries()].sort((a, b) => a[0] - b[0]).map(([y, pts]) => ({ y, pts }));
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  let reach = 0;
  const test = (p) => {
    if (p.y >= bandLow && p.y <= bandHigh) reach = Math.max(reach, Math.hypot(p.x - origin.x, p.z - origin.z));
  };
  for (const ring of rings) {
    for (const p of ring.pts) test(a.set(p.x, ring.y, p.z).applyMatrix4(matrix));
  }
  // Cross-sections between rings: faces can bulge into the band where no vertex sits.
  for (let r = 0; r + 1 < rings.length; r++) {
    const lo = rings[r], hi = rings[r + 1];
    const n = Math.max(2, Math.ceil((hi.y - lo.y) / 0.05));
    for (let k = 1; k < n; k++) {
      const f = k / n;
      for (let i = 0; i < Math.min(lo.pts.length, hi.pts.length); i++) {
        const x = lo.pts[i].x + (hi.pts[i].x - lo.pts[i].x) * f;
        const z = lo.pts[i].z + (hi.pts[i].z - lo.pts[i].z) * f;
        const y = lo.y + (hi.y - lo.y) * f;
        test(b.set(x, y, z).applyMatrix4(matrix));
      }
    }
  }
  return reach;
}

function instanceMatrix(px, pz, p) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(px, 0, pz),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(p.tiltX, p.yaw, p.tiltZ)),
    new THREE.Vector3(p.size, p.size * p.stretch, p.size)
  );
}

/** Two-sided bound: never clip the visible trunk; never ghost it by more than the
 * prism's own flat-face inset (6-sided core trunk, 5-sided chunk trunk) plus slack. */
function assertFit(colliderR, reach, sides, label) {
  assert.ok(reach > 0.01, `${label}: stem has no solid volume in the mover band`);
  assert.ok(colliderR >= reach - 0.02, `${label}: collider ${colliderR.toFixed(3)} clips the trunk ${reach.toFixed(3)}`);
  const allowance = reach * (1 - Math.cos(Math.PI / sides)) + 0.05;
  assert.ok(colliderR <= reach + allowance, `${label}: collider ${colliderR.toFixed(3)} ghosts the trunk ${reach.toFixed(3)}`);
  return { ghost: colliderR - reach, clip: reach - colliderR };
}

let specChecked = 0, ghostMax = 0, clipMax = 0;
for (const [species, variantCount] of Object.entries(m.TREE_VARIANTS)) {
  for (let variant = 0; variant < variantCount; variant++) {
    const stem = m.stemSpec(species, variant);
    const params = [];
    // Production-side transforms: the hashes the live tree dataset actually draws.
    for (let i = 0; i < 240; i++) {
      const t = realTrees[(i * 23 + variant * 7) % realTrees.length];
      const hp = m.treeInstanceParams(t[0], t[1], species);
      if (hp.variant === variant) params.push(hp);
    }
    // Parameter extremes the engine could emit, both tilt signs, two yaws.
    for (const size of [0.75, 0.85, 1.0, 1.35, 1.45, 1.9]) {
      for (const stretch of [0.9, 1.1, 1.3]) {
        for (const tilt of [0.045, -0.045]) {
          params.push({ variant, size, stretch, tiltX: tilt, tiltZ: tilt * 0.7, yaw: 0 });
          params.push({ variant, size, stretch, tiltX: -tilt, tiltZ: 0, yaw: Math.PI / 6 });
        }
      }
    }
    for (const p of params) {
      const col = m.treeCollider(0, 0, 0, species, p);
      const matrix = instanceMatrix(0, 0, p);
      const reach = solidBandReach(stem.verts, matrix, { x: 0, z: 0 }, BAND[0], BAND[1]);
      const { ghost, clip } = assertFit(col.circle, reach, 6,
        `${species}/${variant} size=${p.size} stretch=${p.stretch} tilt=${p.tiltX},${p.tiltZ} yaw=${p.yaw} pv=${p.variant}`);
      // Height range must cover every mover's probe at the trunk base (car contact
      // sphere reaches 1.62 m above ground; short apple trunks end lower but overlap).
      let top = -Infinity;
      for (let i = 0; i < stem.verts.length; i += 3) {
        v.set(stem.verts[i], stem.verts[i + 1], stem.verts[i + 2]).applyMatrix4(matrix);
        top = Math.max(top, v.y);
      }
      assert.ok(col.minY <= -0.2 && col.maxY >= Math.min(top, 1.61) - 0.01,
        `${species}/${variant}: collider height ${col.minY.toFixed(2)}..${col.maxY.toFixed(2)} vs trunk top ${top.toFixed(2)}`);
      ghostMax = Math.max(ghostMax, ghost);
      clipMax = Math.max(clipMax, clip);
      specChecked++;
    }
  }
}

// Sensitivity: 30 % fatter or thinner colliders must breach the two-sided bound.
for (const [species, sides, fattening] of [['spruce', 6, 1.3], ['birch', 6, 0.7]]) {
  const p = m.treeInstanceParams(12.5, -44.25, species);
  const reach = solidBandReach(m.stemSpec(species, p.variant).verts, instanceMatrix(0, 0, p), { x: 0, z: 0 }, BAND[0], BAND[1]);
  const mutated = m.treeCollider(0, 0, 0, species, p).circle * fattening;
  let threw = false;
  try { assertFit(mutated, reach, sides, 'mutant'); } catch { threw = true; }
  assert.ok(threw, `sensitivity: collider scaled by ${fattening} is caught for ${species}`);
}

// ---- Outer generator: every trunk instance has one collider of the right size ----
const all = await chunks();
const ws = Object.create(m.WorldStreamer.prototype);

function certifyChunk(built, label) {
  const trunks = built.group.children.filter(c => c.isInstancedMesh && c.geometry.type === 'CylinderGeometry');
  const colliders = built.colliders.filter(c => c.sourceId?.startsWith('tree:'));
  let instances = 0, worstGhost = 0, worstClip = 0;
  // The instance matrix round-trips through Float32, so pair by nearest centre (1 cm),
  // one-to-one; trunk spacing is metres, and the count assertion closes the set.
  const pool = colliders.map(c => ({ x: (c.minX + c.maxX) / 2, z: (c.minZ + c.maxZ) / 2, c, used: false }));
  const tm = new THREE.Matrix4();
  for (const mesh of trunks) {
    const verts = mesh.geometry.attributes.position.array;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, tm);
      const pos = new THREE.Vector3().setFromMatrixPosition(tm);
      const s = new THREE.Vector3().setFromMatrixScale(tm).x;
      const ground = pos.y - 1.1 * s; // trunk centre sits 1.1*s above the tree's ground point
      let col = null, best = 0.01;
      for (const e of pool) {
        if (e.used) continue;
        const d = Math.hypot(e.x - pos.x, e.z - pos.z);
        if (d < best) { best = d; col = e.c; }
      }
      assert.ok(col, `${label}: trunk instance ${i} at ${pos.x.toFixed(1)},${pos.z.toFixed(1)} has no collider`);
      for (const e of pool) if (e.c === col) e.used = true;
      const reach = solidBandReach(verts, tm, pos, ground + BAND[0], ground + BAND[1]);
      const { ghost, clip } = assertFit(col.circle, reach, 5, `${label} trunk ${i}`);
      assert.ok(col.minY <= ground - 0.1 && col.maxY >= ground + 1.61,
        `${label} trunk ${i}: collider height ${col.minY.toFixed(2)}..${col.maxY.toFixed(2)} misses the trunk at ${ground.toFixed(2)}`);
      worstGhost = Math.max(worstGhost, ghost);
      worstClip = Math.max(worstClip, clip);
      instances++;
    }
  }
  assert.equal(colliders.length, instances, `${label}: colliders and trunk instances stay paired`);
  return { instances, worstGhost, worstClip };
}

const sample = certifyChunk(ws.buildChunkScene('5_2', { cx: 5, cz: 2, roads: [], buildings: [], bridges: [] }), 'c_5_2');
assert.ok(sample.instances > 0, 'outer generator draws trunks at all');
let chunkInstances = 0, chunkGhost = 0, chunkClip = 0;
for (const { file, data } of all.slice(0, 8)) {
  const r = certifyChunk(ws.buildChunkScene(file.slice(2, -5), { ...data }), file);
  chunkInstances += r.instances;
  chunkGhost = Math.max(chunkGhost, r.worstGhost);
  chunkClip = Math.max(chunkClip, r.worstClip);
}

// A world collider consumed by every mover must behave exactly in the shared probe:
// no corner wedge around a round trunk, and no effect above the trunk's top.
const tree = m.treeCollider(50, 50, 0, 'spruce');
assert.equal(m.circleBoxContact(50 + tree.circle + 0.93, 50, 0.92, tree, 0.7), null, 'just outside a round trunk is free');
assert.ok(m.circleBoxContact(50 + tree.circle * 0.5, 50, 0.92, tree, 0.7), 'inside a round trunk is solid');
// Along the AABB diagonal of the same bounds the old enclosing box already blocked
// here (d ≤ 0.92 + r·√2); the round solid must leave it free with 10 cm to spare.
const d = tree.circle + 0.92 + 0.1;
const off = d / Math.SQRT2;
assert.equal(m.circleBoxContact(50 + off, 50 + off, 0.92, tree, 0.7), null, 'no invisible corner wedge around a tree');
assert.ok(d <= 0.92 + tree.circle * Math.SQRT2, 'the diagonal probe point is one the enclosing box would have blocked');
assert.equal(m.circleBoxContact(50, 50, 0.92, tree, tree.maxY + 2), null, 'movers above the trunk top are not ghosted');

const report = {
  scope: 'Core species kit: every variant against hashed and extreme size/stretch/lean/yaw using actual stem triangles in world space. Outer generator: every instanced trunk of a synthetic chunk plus eight real chunk files. Crowns deliberately stay soft (branches give way); trunk colliders carry the trunk height range so deck-level movers are untouched.',
  specChecked, coreGhostMaxM: +ghostMax.toFixed(4), coreClipMaxM: +clipMax.toFixed(4),
  chunkSampleInstances: sample.instances, chunkCertifiedInstances: chunkInstances,
  chunkGhostMaxM: +chunkGhost.toFixed(4), chunkClipMaxM: +chunkClip.toFixed(4),
  allowances: 'clip <= 2 cm; ghost <= prism inset (hex 1-cos(pi/6), pentagon 1-cos(pi/5)) + 5 cm scan slack',
};
await writeFile('artifacts/world-collisions/tree-colliders.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
