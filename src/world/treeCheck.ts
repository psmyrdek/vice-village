import * as THREE from 'three';
import type { TreeAnatomy } from './TreeBuilder';

/**
 * Measures every tree drawn within `radius` m of (x, z) as it stands in the scene (each instance's
 * matrix): whether the trunk reaches into the crown, and whether the crown sits on the trunk.
 * Covers the species trees (geometry with `userData.treeAnatomy`: the core, and any forest drawn
 * with `treeVariantGeometry()`) and crowns drawn apart from their trunks (`tagTreePair()`: the
 * streamed chunks' cone trees, the trails' forest). `__vv.treeCheck(x, z, r)`.
 *
 *  - gap: crown base on the trunk's axis minus the trunk's top (m); > 0 is a crown floating
 *    above its trunk, Infinity a crown that does not cover the trunk's axis at all;
 *  - reach: how far the trunk runs up into the crown, as a fraction of the crown's height;
 *  - offset: horizontal distance from the trunk's top to the crown's centroid (m), and the same
 *    over the crown's radius (offsetRel);
 *  - trunkToCrown: trunk radius at the ground over crown radius.
 */
export interface TreeCheckTree {
  kind: string;
  x: number;
  z: number;
  h: number;
  gap: number;
  reach: number;
  offset: number;
  offsetRel: number;
  crownR: number;
  trunkR: number;
}

interface Stat {
  n: number;
  maxGap: number;
  minReach: number;
  maxOffset: number;
  maxOffsetRel: number;
  minTrunkToCrown: number;
  floating: number;
  shallow: number;
}

const m = new THREE.Matrix4();
const mt = new THREE.Matrix4();
const v = new THREE.Vector3();
const tTop = new THREE.Vector3();
const cBase = new THREE.Vector3();
const cTop = new THREE.Vector3();
const cMid = new THREE.Vector3();
const root = new THREE.Vector3();

const r2 = (n: number) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : n);

export function treeCheck(scene: THREE.Object3D, x: number, z: number, radius: number, worst = 10) {
  const trees: TreeCheckTree[] = [];
  scene.updateMatrixWorld();
  scene.traverse((o) => {
    if (!(o as THREE.InstancedMesh).isInstancedMesh) return;
    const mesh = o as THREE.InstancedMesh;
    const own = mesh.geometry.userData.treeAnatomy as TreeAnatomy | undefined;
    const pair = mesh.userData.treePair as { trunk: THREE.InstancedMesh; index: number[] | null; anatomy: TreeAnatomy } | undefined;
    const a = own ?? pair?.anatomy;
    if (!a) return;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      m.premultiply(mesh.matrixWorld);
      root.set(0, 0, 0).applyMatrix4(m);
      if (Math.hypot(root.x - x, root.z - z) > radius) continue;
      if (pair) {
        // The trunk is its own mesh: its top from the trunk instance, the crown from this one
        pair.trunk.getMatrixAt(pair.index ? pair.index[i] : i, mt);
        mt.premultiply(pair.trunk.matrixWorld);
        tTop.set(...a.trunkTop).applyMatrix4(mt);
        cBase.set(0, a.crownBase ?? NaN, 0).applyMatrix4(m);
        cTop.set(0, a.crownTop, 0).applyMatrix4(m);
        root.set(0, 0, 0).applyMatrix4(mt);
      } else {
        tTop.set(...a.trunkTop).applyMatrix4(m);
        cBase.set(a.trunkTop[0], a.crownBase ?? NaN, a.trunkTop[2]).applyMatrix4(m);
        cTop.set(a.trunkTop[0], a.crownTop, a.trunkTop[2]).applyMatrix4(m);
      }
      cMid.set(...a.crownCentre).applyMatrix4(m);
      const sxz = v.setFromMatrixColumn(m, 0).length();
      const trunkSxz = pair ? v.setFromMatrixColumn(mt, 0).length() : sxz;
      const crownR = a.crownRadius * sxz;
      const trunkR = a.trunkRadius * trunkSxz;
      const gap = a.crownBase === null ? Infinity : cBase.y - tTop.y;
      const crownH = cTop.y - (a.crownBase === null ? cTop.y : cBase.y);
      const reach = a.crownBase === null || crownH <= 0 ? 0 : (tTop.y - cBase.y) / crownH;
      const offset = Math.hypot(cMid.x - tTop.x, cMid.z - tTop.z);
      trees.push({
        kind: own ? a.species : `${mesh.name || 'chunk'}:${a.species}`,
        x: r2(root.x),
        z: r2(root.z),
        h: r2(cTop.y - root.y),
        gap: r2(gap),
        reach: r2(reach),
        offset: r2(offset),
        offsetRel: r2(offset / Math.max(0.01, crownR)),
        crownR: r2(crownR),
        trunkR: r2(trunkR),
      });
    }
  });

  const byKind: Record<string, Stat> = {};
  const all: Stat = { n: 0, maxGap: -Infinity, minReach: Infinity, maxOffset: 0, maxOffsetRel: 0, minTrunkToCrown: Infinity, floating: 0, shallow: 0 };
  const add = (s: Stat, t: TreeCheckTree) => {
    s.n++;
    s.maxGap = Math.max(s.maxGap, t.gap);
    s.minReach = Math.min(s.minReach, t.reach);
    s.maxOffset = Math.max(s.maxOffset, t.offset);
    s.maxOffsetRel = Math.max(s.maxOffsetRel, t.offsetRel);
    s.minTrunkToCrown = Math.min(s.minTrunkToCrown, t.trunkR / Math.max(0.01, t.crownR));
    if (t.gap > 0) s.floating++;
    if (t.reach < 0.3) s.shallow++;
  };
  for (const t of trees) {
    add(all, t);
    add((byKind[t.kind] ??= { n: 0, maxGap: -Infinity, minReach: Infinity, maxOffset: 0, maxOffsetRel: 0, minTrunkToCrown: Infinity, floating: 0, shallow: 0 }), t);
  }
  const round = (s: Stat) => ({
    n: s.n,
    floating: s.floating,
    shallow: s.shallow,
    maxGap: r2(s.maxGap),
    minReach: r2(s.minReach),
    maxOffset: r2(s.maxOffset),
    maxOffsetRel: r2(s.maxOffsetRel),
    minTrunkToCrown: r2(s.minTrunkToCrown),
  });
  return {
    trees: trees.length,
    /** Crowns whose base is above their trunk's top; reach below 0.3 of the crown's height */
    all: round(all),
    byKind: Object.fromEntries(Object.entries(byKind).map(([k, s]) => [k, round(s)])),
    worst: trees.sort((a, b) => b.gap - a.gap || a.reach - b.reach).slice(0, worst),
  };
}
