import * as THREE from 'three';
import { DITHER_GLSL, LOD_DISTANCES } from './DistanceLod';
import { foliageMap, softenCrown } from './Foliage';
import { dustWithSnow } from './SnowCover';
import type { JobStep } from './StreamScheduler';
import {
  TreeInstance,
  TreeSpecies,
  treeScale,
  treeVariantGeometry,
  treeVariantOf,
  writeTreeInstance,
} from './TreeBuilder';

/**
 * Unified Distance-LOD & Smooth Cross-Fade System for every tree on the map (both the Zarzecze
 * core and the streamed outer basin / mountain corridors).
 *
 * One continuous distance pipeline per tree, driven by shared GPU uniforms + CPU cell culling:
 *  - Near (0 .. NEAR_R + NEAR_BLEND): full species models per 200 m cell, casting shadows.
 *    Cross-fades out over [NEAR_R - NEAR_BLEND, NEAR_R + NEAR_BLEND] via screen-door IGN dither,
 *    then collapses vertices to 0 in the vertex shader (zero fragment cost).
 *  - Far (NEAR_R - NEAR_BLEND .. FAR_R): cheap crown proxies per 400 m cell, no shadow cast, no
 *    leaf alpha-test texture. Cross-fades IN with the exact complementary dither mask of near
 *    (zero holes, zero double overdraw), then smoothly thins 50% of trees across
 *    [THIN_START, THIN_END] while gently widening the survivors (1.0 -> 1.26), and finally
 *    dissolves out across [FAR_R - FAR_FADE, FAR_R] into the terrain's procedural canopy
 *    (TERRAIN_BODY, CANOPY_NEAR).
 *  - CPU cell visibility (`updateTreeLodVisibility`) turns off 200 m / 400 m cells only once
 *    every tree inside them has already faded to 0% in the shader — zero block popping.
 */

export const TREE_NEAR_R = LOD_DISTANCES.treeNear;
export const TREE_NEAR_BLEND = LOD_DISTANCES.treeNearBlend;
export const TREE_THIN_START = LOD_DISTANCES.treeThinStart;
export const TREE_THIN_END = LOD_DISTANCES.treeThinEnd;
export const TREE_FAR_R = LOD_DISTANCES.treeFar;
export const TREE_FAR_FADE = LOD_DISTANCES.treeFarFade;
export const TREE_NEAR_CELL = 200;
export const TREE_FAR_CELL = 400;

export interface TreeLodCell {
  cx: number;
  cz: number;
  size: number;
  group: THREE.Group;
}

export interface TreeLodSet {
  group: THREE.Group;
  nearCells: TreeLodCell[];
  farCells: TreeLodCell[];
  trees: number;
}

const WHITE = new THREE.Color(1, 1, 1);

const hash = (a: number, b: number, c = 0): number => {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return s - Math.floor(s);
};

export const isConiferSpecies = (s: TreeSpecies): boolean => s === 'spruce' || s === 'pine';

// ---------------------------------------------------------------------------------------------
// Shared LOD materials & far crown geometry
// ---------------------------------------------------------------------------------------------

const lodUniforms = {
  uNearR: { value: TREE_NEAR_R },
  uNearBlend: { value: TREE_NEAR_BLEND },
  uThinStart: { value: TREE_THIN_START },
  uThinEnd: { value: TREE_THIN_END },
  uFarR: { value: TREE_FAR_R },
  uFarFade: { value: TREE_FAR_FADE },
};

function makeLodMaterial(mode: 'near' | 'far', key: string): THREE.MeshStandardMaterial {
  const mat =
    mode === 'near'
      ? new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.96,
          map: foliageMap(),
          alphaTest: 0.48,
        })
      : new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.96,
          // Match the mean linear tint of foliageMap() so near -> far never shifts brightness
          color: new THREE.Color(0.49, 0.46, 0.475),
        });

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lodUniforms);
    if (mode === 'near') {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
uniform float uNearR;
uniform float uNearBlend;
varying float vLodFade;`
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
vLodFade = 0.0;
#ifdef USE_INSTANCING
{
  vec3 vvTree = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  float vvD = distance( vvTree.xz, cameraPosition.xz );
  float vvStart = uNearR - uNearBlend;
  float vvEnd = uNearR + uNearBlend;
  if ( vvD >= vvEnd ) {
    transformed = vec3( 0.0 );
    vLodFade = 1.0;
  } else if ( vvD > vvStart ) {
    vLodFade = smoothstep( vvStart, vvEnd, vvD );
  }
  vLodFade = max( vLodFade, clamp( - modelMatrix[ 3 ].y, 0.0, 1.0 ) ); // arriving (TREE_ARRIVE_S)
}
#endif`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
varying float vLodFade;
${DITHER_GLSL}`
        )
        .replace(
          '#include <alphatest_fragment>',
          /* glsl */ `if ( vLodFade > 0.001 && vvDither( gl_FragCoord.xy ) < vLodFade ) discard;
#include <alphatest_fragment>`
        );
    } else {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
uniform float uNearR;
uniform float uNearBlend;
uniform float uThinStart;
uniform float uThinEnd;
uniform float uFarR;
uniform float uFarFade;
varying float vLodIn;
varying float vLodOut;`
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
vLodIn = 1.0;
vLodOut = 0.0;
#ifdef USE_INSTANCING
{
  vec3 vvTree = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  float vvD = distance( vvTree.xz, cameraPosition.xz );
  float vvNearStart = uNearR - uNearBlend;
  float vvNearEnd = uNearR + uNearBlend;
  float vvPick = fract( sin( dot( vvTree.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  float vvOut = max( smoothstep( uFarR - uFarFade, uFarR, vvD ), clamp( - modelMatrix[ 3 ].y, 0.0, 1.0 ) );
  if ( vvPick < 0.5 ) {
    // Stagger each thinned tree's fade-out across [uThinStart, uThinEnd] (45 m window per tree)
    float vvThinAt = mix( uThinStart, uThinEnd - 45.0, vvPick * 2.0 );
    vvOut = max( vvOut, smoothstep( vvThinAt, vvThinAt + 45.0, vvD ) );
  } else {
    // Surviving trees gently widen across the thinning band to keep the hillside full
    float vvWiden = smoothstep( uThinStart, uThinEnd, vvD );
    transformed.xz *= mix( 1.0, 1.26, vvWiden );
  }
  if ( vvD <= vvNearStart || vvOut >= 0.999 ) {
    transformed = vec3( 0.0 );
    vLodIn = 0.0;
    vLodOut = 1.0;
  } else {
    vLodIn = vvD < vvNearEnd ? smoothstep( vvNearStart, vvNearEnd, vvD ) : 1.0;
    vLodOut = vvOut;
  }
}
#endif`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
varying float vLodIn;
varying float vLodOut;
${DITHER_GLSL}`
        )
        .replace(
          '#include <alphatest_fragment>',
          /* glsl */ `if ( vLodIn < 0.999 || vLodOut > 0.001 ) {
  float vvN = vvDither( gl_FragCoord.xy );
  if ( ( vLodIn < 0.999 && vvN >= vLodIn ) || ( vLodOut > 0.001 && vvN < vLodOut ) ) discard;
}
#include <alphatest_fragment>`
        );
    }
  };
  mat.customProgramCacheKey = () => key;
  dustWithSnow(mat);
  return mat;
}

let cachedMats: { near: THREE.MeshStandardMaterial; far: THREE.MeshStandardMaterial } | null = null;
export function treeLodMaterials(): { near: THREE.MeshStandardMaterial; far: THREE.MeshStandardMaterial } {
  if (!cachedMats) {
    cachedMats = {
      near: makeLodMaterial('near', 'vv-tree-lod-near'),
      far: makeLodMaterial('far', 'vv-tree-lod-far'),
    };
  }
  return cachedMats;
}

function rampColors(geo: THREE.BufferGeometry, low: string, high: string): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position;
  const a = new THREE.Color(low);
  const b = new THREE.Color(high);
  const c = new THREE.Color();
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    c.copy(a).lerp(b, THREE.MathUtils.clamp(pos.getY(i), 0, 1));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

let cachedFarGeos: { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry } | null = null;
/** Far crowns in unit size: instance scale = (crown radius, height, crown radius). */
export function treeFarGeometry(): { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry } {
  if (cachedFarGeos) return cachedFarGeos;
  const lower = new THREE.ConeGeometry(1, 0.62, 6, 1);
  lower.translate(0, 0.12 + 0.31, 0);
  const upper = new THREE.ConeGeometry(0.66, 0.5, 6, 1);
  upper.translate(0, 0.5 + 0.25, 0);
  const merged = new THREE.BufferGeometry();
  const a = lower.toNonIndexed();
  const b = upper.toNonIndexed();
  const pos = new Float32Array(a.attributes.position.array.length + b.attributes.position.array.length);
  pos.set(a.attributes.position.array as Float32Array, 0);
  pos.set(b.attributes.position.array as Float32Array, a.attributes.position.array.length);
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const conifer = rampColors(merged, '#163f27', '#3a7a4c');
  const ball = new THREE.IcosahedronGeometry(1, 0);
  ball.scale(1, 0.5, 1);
  ball.translate(0, 0.6, 0);
  const broad = rampColors(ball, '#2f6a2b', '#78ac48');
  softenCrown(broad, 0, 0.6, 0);
  for (const g of [conifer, broad]) {
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  cachedFarGeos = { conifer, broad };
  return cachedFarGeos;
}

/** Hidden stand-in meshes so boot prewarm compiles all near/far tree LOD shader variants. */
export function createTreeLodPrewarm(): THREE.Group {
  const prewarm = new THREE.Group();
  prewarm.name = 'trees-lod-prewarm';
  const { near, far } = treeLodMaterials();
  for (const [mat, shadow] of [[near, true], [far, false]] as const) {
    for (const receive of [true, false]) {
      const geo = shadow ? treeVariantGeometry('spruce', 0) : treeFarGeometry().conifer;
      const m = new THREE.InstancedMesh(geo, mat, 1);
      m.setColorAt(0, WHITE);
      m.castShadow = shadow;
      m.receiveShadow = receive;
      prewarm.add(m);
    }
  }
  prewarm.visible = false;
  return prewarm;
}

// ---------------------------------------------------------------------------------------------
// Cell building & visibility culling (shared by core & streamed forest)
// ---------------------------------------------------------------------------------------------

const dummy = new THREE.Object3D();
const tint = new THREE.Color();

function writeFarTreeInstance(mesh: THREE.InstancedMesh, i: number, t: TreeInstance): void {
  const geo = treeVariantGeometry(t.species, treeVariantOf(t.species, t.x, t.z));
  const bb = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
  const { sxz, sy } = treeScale(t, geo);
  const crown = ((bb.max.x - bb.min.x + bb.max.z - bb.min.z) / 4) * sxz;
  const h = bb.max.y * sy;
  dummy.position.set(t.x, t.y - 0.3, t.z);
  dummy.rotation.set(0, hash(t.x, t.z, 33) * Math.PI * 2, 0);
  dummy.scale.set(crown, h, crown);
  dummy.updateMatrix();
  mesh.setMatrixAt(i, dummy.matrix);
  tint.setHSL(0.27 + (hash(t.x, t.z, 33) - 0.5) * 0.1, 0.22, 0.78 + hash(t.x, t.z, 31) * 0.2).lerp(WHITE, 0.45);
  mesh.setColorAt(i, tint);
}

function getOrCreateCell(
  list: TreeLodCell[],
  parent: THREE.Group,
  originX: number,
  originZ: number,
  size: number,
  cellKey: string
): THREE.Group {
  const [ci, cj] = cellKey.split('_').map(Number);
  const gx = originX + ci * size;
  const gz = originZ + cj * size;
  let cell = list.find((e) => e.cx === gx && e.cz === gz);
  if (!cell) {
    cell = { cx: gx, cz: gz, size, group: new THREE.Group() };
    cell.group.visible = false;
    list.push(cell);
    parent.add(cell.group);
  }
  return cell.group;
}

function bucketTrees(
  trees: readonly TreeInstance[],
  originX: number,
  originZ: number
): { nearBuckets: Map<string, TreeInstance[]>; farBuckets: Map<string, TreeInstance[]> } {
  const nearBuckets = new Map<string, TreeInstance[]>();
  const farBuckets = new Map<string, TreeInstance[]>();
  for (const t of trees) {
    const nc = `${Math.floor((t.x - originX) / TREE_NEAR_CELL)}_${Math.floor((t.z - originZ) / TREE_NEAR_CELL)}`;
    const nk = `${nc}|${t.species}|${treeVariantOf(t.species, t.x, t.z)}`;
    (nearBuckets.get(nk) ?? nearBuckets.set(nk, []).get(nk)!).push(t);
    const fk = `${Math.floor((t.x - originX) / TREE_FAR_CELL)}_${Math.floor((t.z - originZ) / TREE_FAR_CELL)}|${isConiferSpecies(t.species) ? 'c' : 'b'}`;
    (farBuckets.get(fk) ?? farBuckets.set(fk, []).get(fk)!).push(t);
  }
  return { nearBuckets, farBuckets };
}

/** Builds a TreeLodSet synchronously (used for the Zarzecze core at boot). */
export function buildTreeLodSet(
  trees: readonly TreeInstance[],
  groupName: string,
  meshPrefix: string,
  originX = 0,
  originZ = 0
): TreeLodSet {
  const set: TreeLodSet = { group: new THREE.Group(), nearCells: [], farCells: [], trees: trees.length };
  set.group.name = groupName;
  const { near, far } = treeLodMaterials();
  const fg = treeFarGeometry();
  const { nearBuckets, farBuckets } = bucketTrees(trees, originX, originZ);

  for (const [bk, items] of nearBuckets) {
    const [cellKey, species, variant] = bk.split('|');
    const mesh = new THREE.InstancedMesh(treeVariantGeometry(species as TreeSpecies, Number(variant)), near, items.length);
    mesh.name = `${meshPrefix}-${species}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (let i = 0; i < items.length; i++) writeTreeInstance(mesh, i, items[i]);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    getOrCreateCell(set.nearCells, set.group, originX, originZ, TREE_NEAR_CELL, cellKey).add(mesh);
  }
  for (const [bk, items] of farBuckets) {
    const [cellKey, cls] = bk.split('|');
    const mesh = new THREE.InstancedMesh(cls === 'c' ? fg.conifer : fg.broad, far, items.length);
    mesh.name = `${meshPrefix}-far`;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    for (let i = 0; i < items.length; i++) writeFarTreeInstance(mesh, i, items[i]);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    getOrCreateCell(set.farCells, set.group, originX, originZ, TREE_FAR_CELL, cellKey).add(mesh);
  }
  return set;
}

/** Sliced StreamScheduler job builder for a TreeLodSet (used by ForestStreamer). */
export function* buildTreeLodSetSliced(
  trees: readonly TreeInstance[],
  groupName: string,
  meshPrefix: string,
  originX: number,
  originZ: number,
  out: { set: TreeLodSet | null }
): JobStep {
  const set: TreeLodSet = { group: new THREE.Group(), nearCells: [], farCells: [], trees: trees.length };
  set.group.name = groupName;
  const { near, far } = treeLodMaterials();
  const fg = treeFarGeometry();
  const { nearBuckets, farBuckets } = bucketTrees(trees, originX, originZ);
  yield;

  let k = 0;
  for (const [bk, items] of nearBuckets) {
    const [cellKey, species, variant] = bk.split('|');
    const mesh = new THREE.InstancedMesh(treeVariantGeometry(species as TreeSpecies, Number(variant)), near, items.length);
    mesh.name = `${meshPrefix}-${species}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (let i = 0; i < items.length; i++) {
      writeTreeInstance(mesh, i, items[i]);
      if (++k % 200 === 0) yield;
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    getOrCreateCell(set.nearCells, set.group, originX, originZ, TREE_NEAR_CELL, cellKey).add(mesh);
  }
  for (const [bk, items] of farBuckets) {
    const [cellKey, cls] = bk.split('|');
    const mesh = new THREE.InstancedMesh(cls === 'c' ? fg.conifer : fg.broad, far, items.length);
    mesh.name = `${meshPrefix}-far`;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    for (let i = 0; i < items.length; i++) {
      writeFarTreeInstance(mesh, i, items[i]);
      if (++k % 400 === 0) yield;
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    getOrCreateCell(set.farCells, set.group, originX, originZ, TREE_FAR_CELL, cellKey).add(mesh);
  }
  out.set = set;
}

/**
 * Updates CPU visibility of every near/far cell in `set` from the camera's XZ position.
 * Margins (+20 m) ensure a cell is only hidden AFTER every tree inside it has already faded to 0%
 * in the shader, eliminating block popping completely.
 */
export function updateTreeLodVisibility(set: TreeLodSet, camX: number, camZ: number): void {
  const nearLimit = TREE_NEAR_R + TREE_NEAR_BLEND + 16;
  const farLimit = TREE_FAR_R + 16;
  for (const c of set.nearCells) {
    const d = Math.hypot(Math.max(c.cx - camX, 0, camX - (c.cx + c.size)), Math.max(c.cz - camZ, 0, camZ - (c.cz + c.size)));
    c.group.visible = d < nearLimit;
  }
  for (const c of set.farCells) {
    const d = Math.hypot(Math.max(c.cx - camX, 0, camX - (c.cx + c.size)), Math.max(c.cz - camZ, 0, camZ - (c.cz + c.size)));
    c.group.visible = d < farLimit;
  }
}
