// One-time (re-runnable) optimization pass for the NPC traffic GLBs.
//
// The raw Sketchfab/photo-scan exports carry up to ~800k triangles and hundreds of
// draw-call primitives per car; ~45 clones render in the main pass plus two shadow
// cascades. At traffic viewing distance none of that detail is resolvable, so this
// script rebuilds every fleet GLB to a runtime-friendly form:
//
//   decode Draco/meshopt → dedup → drop unused attributes → drop TANGENT (three.js
//   reconstructs tangents from screen-space derivatives; visually equivalent)
//   → dequantize → weld → join primitives that share a material → quadric decimation
//
// Material names are preserved (TrafficSystem tints paint/glass/tire materials by
// name), node animations are not used, and the output is a plain uncompressed GLB
// that the existing GLTFLoader path reads without any decoder changes.
//
// Usage: node scripts/optimize-traffic-glbs.mjs [--dry-run]

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, join, dequantize, flatten } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const TARGET_TRIS = 45_000; // per template; each is rasterized up to 3× per frame (main + 2 shadow cascades)
const SIMPLIFY_ERROR = Number(process.env.SIMPLIFY_ERROR || 0.02); // linear error cap in metres (model units)
const MICRO_TRIS = Number(process.env.MICRO_TRIS || 8); // drop floating photogrammetry flakes
const MICRO_SIZE = Number(process.env.MICRO_SIZE || 0.12); // …that are smaller than this bbox diagonal (m)

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
    'draco3d.encoder': await draco3d.createEncoderModule(),
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  });
await io.init();

function countTriangles(doc) {
  let tris = 0;
  let prims = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      prims++;
      const indices = prim.getIndices();
      tris += (indices ? indices.getCount() : prim.getAttribute('POSITION').getCount()) / 3;
    }
  }
  return { tris: Math.round(tris), prims };
}

/**
 * Photo-scan car exports carry thousands of floating 1–3-triangle flakes (tread tiles,
 * z-fighting deco layers, scan noise). They are invisible as geometry, cause z-fighting,
 * and lock quadric decimation (isolated components can't be simplified at all). Drop
 * every connected component that is tiny in both triangle count and bounding size.
 */
function dropMicroComponents(doc) {
  let droppedTris = 0;
  let droppedComps = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices();
      if (!indices) continue;
      const idx = indices.getArray();
      const pos = prim.getAttribute('POSITION');
      const posArr = pos.getArray();
      const vertCount = pos.getCount();
      const stride = pos.getElementSize();
      const parent = new Int32Array(vertCount).fill(-1);
      const find = (i) => {
        let r = i;
        while (parent[r] >= 0) r = parent[r];
        while (parent[i] >= 0) { const n = parent[i]; parent[i] = r; i = n; }
        return r;
      };
      const triCount = Math.floor(idx.length / 3);
      const triRoot = new Int32Array(triCount);
      // Merge with freshly recomputed roots on every link: degenerate triangles
      // (two identical indices, common after join/weld) make a cached root go stale
      // mid-triangle, and linking to a stale root would create a parent cycle.
      const union = (v1, v2) => {
        const r1 = find(v1);
        const r2 = find(v2);
        if (r1 !== r2) parent[r2] = r1;
      };
      for (let t = 0; t < triCount; t++) {
        const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
        union(a, b);
        union(a, c);
        triRoot[t] = find(a);
      }
      const compTris = new Map();
      for (let t = 0; t < triCount; t++) {
        const r = triRoot[t];
        let box = compTris.get(r);
        if (!box) compTris.set(r, { tris: 1, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
        else box.tris++;
        const box2 = compTris.get(r);
        for (let k = 0; k < 3; k++) {
          const v = idx[t * 3 + k] * stride;
          for (let c = 0; c < 3; c++) {
            const val = posArr[v + c];
            if (val < box2.min[c]) box2.min[c] = val;
            if (val > box2.max[c]) box2.max[c] = val;
          }
        }
      }
      const drop = new Uint8Array(triCount);
      let any = 0;
      for (let t = 0; t < triCount; t++) {
        const box = compTris.get(triRoot[t]);
        if (box.tris > MICRO_TRIS) continue;
        const dx = box.max[0] - box.min[0];
        const dy = box.max[1] - box.min[1];
        const dz = box.max[2] - box.min[2];
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) <= MICRO_SIZE) {
          drop[t] = 1;
          droppedTris += 1;
          droppedComps += 1;
          any = 1;
        }
      }
      if (!any) continue;
      const out = [];
      for (let t = 0; t < triCount; t++) {
        if (drop[t]) continue;
        out.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
      }
      indices.setArray(new (idx.constructor)(out));
    }
  }
  return { droppedTris, droppedComps };
}

const files = [
  'bmw-m2.glb',
  'mercedes-g63.glb',
  'nissan-silvia-s15.glb',
  'porsche-930.glb',
  'subaru-xv.glb',
  'toyota-corolla-2014.glb',
  'volvo-240.glb',
  'vw-golf-5.glb',
  'xiaomi-su7.glb',
].filter((f) => !process.env.ONLY || f.includes(process.env.ONLY));

let grandBefore = 0;
let grandAfter = 0;
for (const file of files) {
  const filePath = path.join(root, 'public/models/traffic', file);
  const beforeBytes = (await readFile(filePath)).byteLength;
  const doc = await io.read(filePath);
  const before = countTriangles(doc);
  grandBefore += before.tris;

  // Uniform vertex layout lets join merge everything that shares a material.
  await doc.transform(
    dedup(),
    prune({ keepAttributes: false }),
    dequantize(),
  );
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getAttribute('TANGENT')) prim.setAttribute('TANGENT', null);
    }
  }
  // Weld first so simplify sees indexed topology; flatten + join before simplify so
  // each material's shell is decimated as one connected surface, not in pieces.
  await doc.transform(weld(), flatten({ group: false }), join({ keepNames: false, overwrite: true }));

  const micro = dropMicroComponents(doc);
  if (micro.droppedComps > 0) {
    console.log(`  ${file}: dropped ${micro.droppedComps} floating micro-components (${micro.droppedTris} tris, scan noise / z-fight flakes)`);
  }

  const joined = countTriangles(doc);
  // meshopt's simplify only decimates ~4-6× per call, so iterate toward the budget;
  // each pass re-measures so the ratio applies to what's left.
  for (let pass = 0; pass < 5 && countTriangles(doc).tris > TARGET_TRIS; pass++) {
    const now = countTriangles(doc).tris;
    await doc.transform(simplify({
      simplifier: MeshoptSimplifier,
      ratio: Math.max(0.02, TARGET_TRIS / now),
      error: SIMPLIFY_ERROR,
    }));
    if (countTriangles(doc).tris >= now * 0.99) break; // no progress — respect the error cap
  }

  await doc.transform(dedup());

  const after = countTriangles(doc);
  grandAfter += after.tris;

  if (!dryRun) {
    await io.write(filePath, doc);
    const size = (await readFile(filePath)).byteLength;
    console.log(
      `${file}: ${before.tris.toLocaleString()} tris / ${before.prims} prims → ` +
        `${after.tris.toLocaleString()} tris / ${after.prims} prims, ` +
        `${(beforeBytes / 1e6).toFixed(1)} MB → ${(size / 1e6).toFixed(1)} MB`,
    );
  } else {
    console.log(
      `${file}: ${before.tris.toLocaleString()} tris / ${before.prims} prims → ` +
        `${after.tris.toLocaleString()} tris / ${after.prims} prims`,
    );
  }
}
console.log(`\nFleet total: ${grandBefore.toLocaleString()} tris → ${grandAfter.toLocaleString()} tris (${dryRun ? 'dry run' : 'written'})`);
