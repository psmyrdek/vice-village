import * as THREE from 'three';
import { EMBANKMENT, EMBANKMENT_SAMPLES, embankmentProfile } from './zarzeczeEmbankment';
import { makeMasonry, proceduralize } from './ProceduralSurfaces';
import { createTerrainMaterial } from './TerrainMaterial';

/**
 * Draws the wał of Zarzecze exactly as zarzeczeEmbankment.ts defines it: grass slope toward the
 * village, concrete slab revetment toward the lake, and the paved path on the crest. The terrain mesh stays just below this surface (getTerrainMeshHeight).
 */

/** uv = metres (x down the slope, y along the wał): big cast slabs with weeds in the joints. */
const SLAB_BODY = /* glsl */ `
vec2 m = vProcUv;
float fp = pFoot(m);
vec2 bs = vec2(2.0, 3.0);
vec2 q = m / bs;
q.y += 0.5 * mod(floor(q.x), 2.0);
vec2 id = floor(q);
vec2 dE = (0.5 - abs(fract(q) - 0.5)) * bs;
float dj = min(dE.x, dE.y);
float fB = pFade(fp, 1.0);

float rnd = mix(0.5, pHash(id), fB);
vec3 col = mix(vec3(0.27, 0.28, 0.26), vec3(0.45, 0.45, 0.41), rnd);
col *= 0.8 + 0.4 * pFbm(m * 0.6 + 7.0);
col *= 1.0 + (pNoise(m * 90.0) - 0.5) * 0.2 * pFade(fp, 0.02);

// Open joints: dirt, with grass and moss pushing through in patches
float joint = pLine(dj, 0.06, fp) * fB;
float weeds = smoothstep(0.35, 0.7, pNoise(m * 0.5 + 3.0));
vec3 jointCol = mix(vec3(0.05, 0.05, 0.04), vec3(0.11, 0.2, 0.05), weeds);
col = mix(col, jointCol, joint * 0.9);

// Dark, damp band where the lake level comes and goes
float damp = smoothstep(1.3, 0.1, vProcW.y);
col = mix(col, vec3(0.07, 0.09, 0.06), damp * 0.6);

pCol = col;
pRough = mix(0.95, 0.7, damp);
pH = smoothstep(0.0, 0.07, dj) * 0.012 * fB;
`;

class Ribbons {
  private positions: number[] = [];
  private uvs: number[] = [];
  private indices: number[] = [];

  /**
   * One strip along the wał between sample `from` and sample `to`, spanning the offsets
   * a(i)..b(i) from the crest line (a < b, + = water side) at heights ya(i)..yb(i).
   */
  public add(
    from: number,
    to: number,
    a: (i: number) => number,
    ya: (i: number) => number,
    b: (i: number) => number,
    yb: (i: number) => number
  ): void {
    const S = EMBANKMENT_SAMPLES;
    const base = this.positions.length / 3;
    for (let i = from; i <= to; i++) {
      const oa = a(i);
      const ob = b(i);
      this.positions.push(S.x[i] + S.nx[i] * oa, ya(i), S.z[i] + S.nz[i] * oa);
      this.positions.push(S.x[i] + S.nx[i] * ob, yb(i), S.z[i] + S.nz[i] * ob);
      this.uvs.push(oa, i * S.step, ob, i * S.step);
    }
    for (let k = 0; k < to - from; k++) {
      const p = base + k * 2;
      this.indices.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
    }
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    // TerrainMaterial reads the vertex colour as a mask: all zero = plain meadow
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(this.positions.length), 3));
    geo.setIndex(this.indices);
    geo.computeVertexNormals();
    return geo;
  }
}

export function buildZarzeczeEmbankment(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'wal-zarzecze';
  const S = EMBANKMENT_SAMPLES;
  const E = EMBANKMENT;

  // The stretch that actually stands above the ground
  let first = 0;
  let last = S.count - 1;
  while (first < last && S.toeLand[first] === 0) first++;
  while (last > first && S.toeLand[last] === 0) last--;
  if (last - first < 2) return group;

  const crest = (i: number) => S.crestY[i];
  const SKIRT = 2.5; // the slopes carry on this far into the ground past their toes
  const landFoot = (i: number) => -(S.toeLand[i] + SKIRT);
  const waterFoot = (i: number) => S.toeWater[i] + SKIRT;
  const at = (offset: (i: number) => number) => (i: number) => embankmentProfile(S.crestY[i], offset(i));
  const fixed = (v: number) => () => v;

  const grass = new Ribbons();
  const slabs = new Ribbons();
  const path = new Ribbons();

  // Village side: grass slope, then the two grass shoulders either side of the path
  grass.add(first, last, landFoot, at(landFoot), fixed(-E.halfCrest), crest);
  grass.add(first, last, fixed(-E.halfCrest), crest, fixed(-E.pathHalf), (i) => crest(i) + E.pathLift);
  grass.add(first, last, fixed(E.pathHalf), (i) => crest(i) + E.pathLift, fixed(E.halfCrest), crest);
  // Water side: slabs facing the lake
  slabs.add(first, last, fixed(E.halfCrest), crest, waterFoot, at(waterFoot));
  // Paved path on the crest
  const top = (i: number) => crest(i) + E.pathLift;
  path.add(first, last, fixed(-E.pathHalf), top, fixed(E.pathHalf), top);

  const grassMesh = new THREE.Mesh(grass.build(), createTerrainMaterial());
  grassMesh.receiveShadow = true;
  group.add(grassMesh);

  const slabMat = proceduralize(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), {
    key: 'wal-slabs',
    body: SLAB_BODY,
  });
  const slabMesh = new THREE.Mesh(slabs.build(), slabMat);
  slabMesh.receiveShadow = true;
  group.add(slabMesh);

  const pathMat = makeMasonry(new THREE.MeshStandardMaterial({ color: '#a9a69c', roughness: 0.9, metalness: 0 }));
  const pathMesh = new THREE.Mesh(path.build(), pathMat);
  pathMesh.receiveShadow = true;
  group.add(pathMesh);

  return group;
}
