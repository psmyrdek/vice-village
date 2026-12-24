import { assetUrl } from '../assetUrl';
import * as THREE from 'three';
import { PackedLattice, unpackLattice, unpackShares } from './reliefLattice';
import { sampleReliefHeight } from './elevation';
import { BASIN_LC_RECT, basinLandcoverTexture, loadBasinLandcover, sampleBasinLandcover } from './basinLandcover';
import { getWaterFloorY, isPointInLake } from './mapData';
import { UPPER_RESERVOIR_POLYGON } from './upperReservoir';
import { corridorById } from './corridors';
import { SKRZYCZNE_MAST } from './summitFootprints';
import { QUALITY } from '../quality';

/**
 * The mountains beyond the camera's far plane, as real terrain.
 *
 * The streamed terrain stops at the camera's far plane (1100 m). Beyond it this layer draws the
 * real relief out to Skrzyczne, Klimczok, Pilsko and Babia Góra: a 100 m mesh of the 25 m relief
 * lattice over the streamed tile area, and a 250 m mesh of the horizon lattice around it
 * (public/terrain/horizonRelief.json, scripts/bake-relief.mjs, fetched after boot: the outer
 * mesh and the summit landmarks appear when it arrives). It is the same ground as the terrain tiles, so
 * from every place on the map the near ridges hide the far peaks in their real order: in
 * Międzybrodzie the Przegibek range closes the valley, and Skrzyczne only shows where nothing
 * nearer stands in the way.
 *
 * How it is drawn behind everything in one pass:
 *  - each vertex is pushed along its view ray onto a shell inside the far plane, so it lands on
 *    the same pixel (a triangle projects to the triangle of its projected corners);
 *  - its depth is written on a log scale of its true distance, so the layer hides itself
 *    correctly over 1 km to 60 km;
 *  - it is drawn first (renderOrder), then a marker clears the depth buffer, and the scene draws
 *    over it as usual. Fragments nearer than the far plane are dropped: there the terrain tiles
 *    are the ground.
 * Lighting and fog are the standard ones on the true view-space position, so the far relief
 * hazes exactly like the terrain in front of it (heightFog.ts).
 */

type HorizonFile = PackedLattice & { forest: string };
/** The horizon lattice, fetched after boot (not needed for the first frame). */
let HZ: HorizonFile = { minX: 0, minZ: 0, cell: 1, cols: 2, rows: 2, quant: 1, data: '', forest: '' };
let HZ_H: Float32Array | null = null;
let HZ_FOREST: Float32Array | null = null;
let horizonLoad: Promise<boolean> | null = null;
function loadHorizon(): Promise<boolean> {
  horizonLoad ??= fetch(assetUrl('terrain/horizonRelief.json'))
    .then((r) => (r.ok ? (r.json() as Promise<HorizonFile>) : null))
    .then((d) => {
      if (!d) return false;
      HZ = d;
      HZ_H = unpackLattice(d);
      HZ_FOREST = unpackShares(d.forest);
      return true;
    })
    .catch(() => false);
  return horizonLoad;
}

const INNER_STEP = QUALITY.name === 'mobile' ? 150 : 100;
const OUTER_STEP_MUL = QUALITY.name === 'mobile' ? 2 : 1;

const DEPTH_NEAR = 400;
const DEPTH_FAR = 80000;

const C_MEADOW = new THREE.Color('#5b8a3c');
const C_FIELD = new THREE.Color('#8f8a52');
const C_FOREST = new THREE.Color('#244a2a');
const C_FOREST_HIGH = new THREE.Color('#1f4130');
const C_BUILT = new THREE.Color('#8a8378');
const C_WATER = new THREE.Color('#2d4a58');
const C_ROCK = new THREE.Color('#6f7560');

function horizonAt(x: number, z: number, arr: Float32Array): number {
  const gx = THREE.MathUtils.clamp((x - HZ.minX) / HZ.cell, 0, HZ.cols - 1.001);
  const gz = THREE.MathUtils.clamp((z - HZ.minZ) / HZ.cell, 0, HZ.rows - 1.001);
  const c = gx | 0;
  const r = gz | 0;
  const tx = gx - c;
  const tz = gz - r;
  const i = r * HZ.cols + c;
  return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - tz) + (arr[i + HZ.cols] * (1 - tx) + arr[i + HZ.cols + 1] * tx) * tz;
}

/** Ground colour of the far relief: the same land cover the terrain shader paints near by. */
function groundColor(out: THREE.Color, x: number, z: number, h: number, wood: number, field: number, built: number, water: boolean): void {
  if (water) {
    out.copy(C_WATER);
    return;
  }
  out.copy(C_MEADOW).lerp(C_FIELD, field * 0.8);
  out.lerp(C_BUILT, built * 0.6);
  // Spruce takes over the higher Beskid slopes
  const forest = tmp.copy(C_FOREST).lerp(C_FOREST_HIGH, THREE.MathUtils.smoothstep(h, 220, 520));
  out.lerp(forest, wood);
  // Bare summit meadows (hale) and rock above ~1200 m ASL
  out.lerp(C_ROCK, THREE.MathUtils.smoothstep(h, 820, 1000) * 0.35);
  // A little per-vertex variety so slopes are not one flat colour
  const n = Math.sin(x * 0.0123 + z * 0.0071) * Math.cos(x * 0.0047 - z * 0.0131);
  out.multiplyScalar(0.92 + 0.12 * n);
}
const tmp = new THREE.Color();

interface GridSpec {
  minX: number;
  minZ: number;
  step: number;
  cols: number;
  rows: number;
  height: (x: number, z: number) => number;
  /** Cells whose four corners all fall in here are left out (another mesh covers them). */
  hole?: { minX: number; maxX: number; minZ: number; maxZ: number };
}

function buildGrid(spec: GridSpec): THREE.BufferGeometry {
  const { minX, minZ, step, cols, rows } = spec;
  const pos = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = minX + c * step;
      const z = minZ + r * step;
      const i = (r * cols + c) * 3;
      pos[i] = x;
      pos[i + 1] = spec.height(x, z);
      pos[i + 2] = z;
    }
  }
  const idx: number[] = [];
  const inHole = (x: number, z: number) =>
    !!spec.hole && x >= spec.hole.minX && x <= spec.hole.maxX && z >= spec.hole.minZ && z <= spec.hole.maxZ;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const x0 = minX + c * step;
      const z0 = minZ + r * step;
      if (inHole(x0, z0) && inHole(x0 + step, z0 + step)) continue;
      const a = r * cols + c;
      const b = a + cols;
      // Counter-clockwise seen from above (+Y)
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cols * rows * 3), 3));
  return geo;
}

interface FarUniforms {
  [k: string]: { value: number };
  uShell: { value: number };
  uMinDist: { value: number };
}

/** Patches a material to draw as part of the far layer (see header). */
function farLayerMaterial<T extends THREE.Material>(mat: T, uniforms: FarUniforms, key: string): T {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uShell;\nvarying float vFarDist;')
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
vFarDist = length( mvPosition.xyz );
gl_Position = projectionMatrix * vec4( mvPosition.xyz * ( uShell / max( vFarDist, 1e-3 ) ), 1.0 );
float vvLogD = log( max( vFarDist, ${DEPTH_NEAR.toFixed(1)} ) / ${DEPTH_NEAR.toFixed(1)} ) / ${Math.log(DEPTH_FAR / DEPTH_NEAR).toFixed(6)};
gl_Position.z = ( clamp( vvLogD, 0.0, 1.0 ) * 1.998 - 0.999 ) * gl_Position.w;
`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uMinDist;\nvarying float vFarDist;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif ( vFarDist < uMinDist ) discard;');
    if (mat instanceof THREE.MeshStandardMaterial) {
      // Reuse the terrain's mipmapped OSM data. Carry the projection scale
      // through interpolation so the forest edges stay fixed as the eye moves.
      const rect = BASIN_LC_RECT;
      shader.uniforms.uReliefCover = { value: basinLandcoverTexture };
      shader.uniforms.uReliefRect = {
        value: new THREE.Vector4(rect.minX, rect.minZ, rect.maxX - rect.minX, rect.maxZ - rect.minZ),
      };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vReliefXZ;')
        .replace('vFarDist = length( mvPosition.xyz );', `
vFarDist = length( mvPosition.xyz );
vReliefXZ = vec3(position.xz, 1.0) * (uShell / max(vFarDist, 1e-3));`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uReliefCover;
uniform vec4 uReliefRect;
varying vec3 vReliefXZ;
float standNoise(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
vec2 groundXZ = vReliefXZ.xy / vReliefXZ.z;
vec2 uvCover = (groundXZ - uReliefRect.xy) / uReliefRect.zw;
vec3 cover = texture2D(uReliefCover, uvCover).rgb;
vec2 inside = min(uvCover, 1.0 - uvCover) * uReliefRect.zw;
float mapped = smoothstep(0.0, 360.0, min(inside.x, inside.y));
// Retain the averaged forest share outside the detailed map. The blue
// lake surface and grey built-up land receive no canopy stipple.
float greenLand = smoothstep(0.0, 0.06, diffuseColor.g - diffuseColor.b);
float wood = mix(smoothstep(0.0, 0.05, diffuseColor.g - diffuseColor.r), cover.g, mapped);
vec2 stand = mat2(0.8, 0.6, -0.6, 0.8) * groundXZ / 11.0;
vec2 cell = floor(stand);
vec2 f = smoothstep(vec2(0.0), vec2(1.0), fract(stand));
float crown = mix(mix(standNoise(cell), standNoise(cell + vec2(1,0)), f.x),
                  mix(standNoise(cell + vec2(0,1)), standNoise(cell + 1.0), f.x), f.y);
float resolved = 1.0 - smoothstep(0.32, 0.95, length(fwidth(stand)));
vec3 woodland = mix(vec3(0.013, 0.043, 0.017), vec3(0.044, 0.133, 0.035), 0.5 + (crown - 0.5) * resolved);
vec3 clearings = mix(vec3(0.092, 0.174, 0.046), vec3(0.26, 0.24, 0.09), cover.r);
vec3 land = mix(mix(clearings, vec3(0.24, 0.22, 0.185), cover.b), woodland, wood);
diffuseColor.rgb = mix(diffuseColor.rgb, land, 0.56 * greenLand * mapped);
diffuseColor.rgb *= 1.0 + (crown - 0.5) * resolved * wood * greenLand * 0.58;`);
    }
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

export interface DistantReliefResult {
  group: THREE.Group;
  update: (elapsedTime: number, dayFactor: number, skyColor: THREE.Color, anchorPos?: THREE.Vector3) => void;
  setWeatherFog: (fogCover: number, fogColor: THREE.Color) => void;
}

/** Where the lights on Żar stand: on the bank of the reservoir, or the top of its road. */
function zarTop(): THREE.Vector3 {
  const s = corridorById('zar')?.summit;
  const [x, z] = UPPER_RESERVOIR_POLYGON[0] ?? (s ? [s.x, s.z] : [3484, -7566]);
  return new THREE.Vector3(x, sampleReliefHeight(x, z) + 8, z);
}

export function buildDistantRelief(): DistantReliefResult {
  const group = new THREE.Group();
  group.name = 'DistantRelief';
  // The feature switch toggles `group`, the weather `content`
  const content = new THREE.Group();
  group.add(content);

  const uniforms: FarUniforms = { uShell: { value: 700 }, uMinDist: { value: 1040 } };
  const mat = farLayerMaterial(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }),
    uniforms,
    'vv-distant-relief'
  );

  // Inner: the relief lattice at INNER_STEP; outer: the horizon lattice around it
  const inner: GridSpec = {
    minX: BASIN_LC_RECT.minX,
    minZ: BASIN_LC_RECT.minZ,
    step: INNER_STEP,
    cols: Math.floor((BASIN_LC_RECT.maxX - BASIN_LC_RECT.minX) / INNER_STEP) + 1,
    rows: Math.floor((BASIN_LC_RECT.maxZ - BASIN_LC_RECT.minZ) / INNER_STEP) + 1,
    height: (x, z) => sampleReliefHeight(x, z),
  };
  const innerGeo = buildGrid(inner);

  const colorize = (geo: THREE.BufferGeometry, spec: GridSpec, fromLandcover: boolean): void => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const col = geo.attributes.color as THREE.BufferAttribute;
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = pos.getY(i);
      let wood: number;
      let field = 0;
      let built = 0;
      const inLc = x >= BASIN_LC_RECT.minX && x <= BASIN_LC_RECT.maxX && z >= BASIN_LC_RECT.minZ && z <= BASIN_LC_RECT.maxZ;
      if (fromLandcover && inLc) {
        // Average a few samples: one vertex stands for a 100 m cell
        wood = 0;
        for (const [ox, oz] of [[0, 0], [-spec.step / 3, 0], [spec.step / 3, 0], [0, -spec.step / 3], [0, spec.step / 3]]) {
          const lc = sampleBasinLandcover(x + ox, z + oz);
          wood += lc.wood / 5;
          field += lc.field / 5;
          built += lc.built / 5;
        }
      } else {
        wood = HZ_FOREST ? horizonAt(x, z, HZ_FOREST) : 0.5;
      }
      const water = inLc && Math.abs(h - getWaterFloorY(x, z, 0)) < 1.2 && isPointInLake(x, z);
      groundColor(c, x, z, h, wood, field, built, water);
      // Valleys see less of the sky than exposed ridges. Estimate curvature
      // directly on each surveyed grid, without touching its heights or edges.
      const stride = spec.cols;
      const column = i % stride;
      if (!water && column > 0 && column + 1 < stride && i >= stride && i + stride < pos.count) {
        const mean = (pos.getY(i - 1) + pos.getY(i + 1) + pos.getY(i - stride) + pos.getY(i + stride)) * 0.25;
        const exposure = THREE.MathUtils.clamp((h - mean) / spec.step, -0.13, 0.09);
        c.multiplyScalar(1 + 2.8 * exposure);
      }
      col.setXYZ(i, c.r, c.g, c.b);
    }
    col.needsUpdate = true;
  };
  colorize(innerGeo, inner, false);
  let inLcLoaded = false;
  void loadBasinLandcover().then(() => {
    inLcLoaded = true;
    colorize(innerGeo, inner, true);
  });

  const setCamera = (_r: THREE.WebGLRenderer, _s: THREE.Scene, camera: THREE.Camera): void => {
    const far = (camera as THREE.PerspectiveCamera).far ?? 1100;
    uniforms.uShell.value = far * 0.64;
    uniforms.uMinDist.value = far - 60;
  };
  const addLayer = (geo: THREE.BufferGeometry): void => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'distant-relief';
    mesh.frustumCulled = false;
    mesh.renderOrder = -30;
    mesh.onBeforeRender = setCamera;
    content.add(mesh);
  };
  addLayer(innerGeo);

  // After the far layer, the scene draws on a clear depth buffer
  const marker = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false })
  );
  marker.name = 'distant-relief-depth-clear';
  marker.frustumCulled = false;
  marker.renderOrder = -25;
  marker.onBeforeRender = (renderer) => renderer.clearDepth();
  content.add(marker);

  // ---- Landmarks on the real summits ----
  // Maszt RTV na Skrzycznem (1257 m): a red-and-white lattice mast about 90 m tall
  const mastUniforms: FarUniforms = { uShell: uniforms.uShell, uMinDist: uniforms.uMinDist };
  const redMat = farLayerMaterial(new THREE.MeshBasicMaterial({ color: 0xc8322c }), mastUniforms, 'vv-far-mast-red');
  const whiteMat = farLayerMaterial(new THREE.MeshBasicMaterial({ color: 0xe8ebee }), mastUniforms, 'vv-far-mast-white');
  const beaconMat = farLayerMaterial(new THREE.MeshBasicMaterial({ color: 0xff2a2a, fog: false }), mastUniforms, 'vv-far-mast-beacon');
  const mast = new THREE.Group();
  const { x, z, height } = SKRZYCZNE_MAST;
  mast.position.set(x, sampleReliefHeight(x, z), z);
  let y = 0;
  for (let i = 0; i < 6; i++) {
    const h = height / 6;
    const r0 = THREE.MathUtils.lerp(2.6, 0.7, i / 6);
    const r1 = THREE.MathUtils.lerp(2.6, 0.7, (i + 1) / 6);
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, h, 5), i % 2 ? whiteMat : redMat);
    seg.position.y = y + h / 2;
    y += h;
    mast.add(seg);
  }
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(2.4, 8, 6), beaconMat);
  beacon.position.y = y + 1;
  mast.add(beacon);
  mast.traverse((o) => {
    o.renderOrder = -30;
    o.frustumCulled = false;
    if (o instanceof THREE.Mesh) o.onBeforeRender = setCamera;
  });
  content.add(mast);

  // Góra Żar (761 m): the lamps round the pumped-storage reservoir, seen from afar at night (near by
  // the summit draws its own)
  // Transparent meshes draw after the horizon depth clear, even with a negative
  // renderOrder. Keep additive blending in the opaque pass and dim RGB directly.
  // Leave depth writes enabled for the marker’s clearDepth immediately after these lamps.
  const lampColor = new THREE.Color(0xffd27d);
  const zarMats: THREE.MeshBasicMaterial[] = [];
  const zarLights = new THREE.Group();
  zarLights.position.copy(zarTop());
  for (const [dx, dz, s] of [[-40, 10, 4], [0, 0, 5], [36, -12, 4]]) {
    const m = farLayerMaterial(
      new THREE.MeshBasicMaterial({ color: 0, blending: THREE.AdditiveBlending, fog: false }),
      mastUniforms,
      'vv-far-zar-light'
    );
    zarMats.push(m);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(s, 6, 5), m);
    bulb.position.set(dx, 0, dz);
    bulb.renderOrder = -29;
    bulb.frustumCulled = false;
    bulb.onBeforeRender = setCamera;
    zarLights.add(bulb);
  }
  content.add(zarLights);

  // The horizon lattice: the outer mesh around the relief lattice, and the summits
  void loadHorizon().then((ok) => {
    if (!ok) return;
    const innerMaxX = inner.minX + (inner.cols - 1) * inner.step;
    const innerMaxZ = inner.minZ + (inner.rows - 1) * inner.step;
    const oStep = HZ.cell * OUTER_STEP_MUL;
    const outer: GridSpec = {
      minX: HZ.minX,
      minZ: HZ.minZ,
      step: oStep,
      cols: Math.floor(((HZ.cols - 1) * HZ.cell) / oStep) + 1,
      rows: Math.floor(((HZ.rows - 1) * HZ.cell) / oStep) + 1,
      // Inside the inner mesh's rectangle the outer one dips a little, so where the two overlap
      // (one cell along the seam) the finer one is in front
      height: (x, z) => {
        const h = horizonAt(x, z, HZ_H!);
        const inside = x > inner.minX && x < innerMaxX && z > inner.minZ && z < innerMaxZ;
        return inside ? h - 8 : h;
      },
      hole: { minX: inner.minX + oStep, maxX: innerMaxX - oStep, minZ: inner.minZ + oStep, maxZ: innerMaxZ - oStep },
    };
    const outerGeo = buildGrid(outer);
    colorize(outerGeo, outer, false);
    colorize(innerGeo, inner, inLcLoaded);
    addLayer(outerGeo);
  });

  const beaconOn = new THREE.Color(0xff2b2b);
  const beaconDim = new THREE.Color(0x4a0f0f);
  let veiled = 0;
  const update = (elapsedTime: number, dayFactor: number): void => {
    const night = 1 - THREE.MathUtils.clamp(dayFactor, 0, 1);
    const blink = THREE.MathUtils.smoothstep(Math.sin(elapsedTime * Math.PI * 1.5), -0.15, 0.45);
    beaconMat.color.copy(beaconDim).lerp(beaconOn, blink * (0.4 + 0.6 * night)).multiplyScalar(1 - veiled);
    const zarVis = THREE.MathUtils.smoothstep(night, 0.15, 0.75) * (1 - veiled);
    zarMats.forEach((m, i) => {
      const flicker = 0.85 + 0.15 * Math.sin(elapsedTime * 2.1 + i * 2.3);
      m.color.copy(lampColor).multiplyScalar(zarVis * 0.85 * flicker);
    });
  };

  /** Thick fog or rain hides the far relief entirely (the haze reaches 100 % well before it). */
  const setWeatherFog = (fogCover: number): void => {
    veiled = THREE.MathUtils.clamp(fogCover, 0, 1);
    content.visible = fogCover < 0.995;
  };

  return { group, update, setWeatherFog };
}
