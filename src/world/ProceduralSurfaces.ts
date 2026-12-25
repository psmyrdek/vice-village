import { snowCover, dustWithSnow } from './SnowCover';
import * as THREE from 'three';

/**
 * Resolution-independent surface detail.
 *
 * Every pattern here (roof tiles, pavers, windows, furrows, road markings, cracks…) is a
 * function evaluated per pixel in metres, not a bitmap: there is no texel grid to magnify, so
 * nothing blurs up close, nothing repeats, and nothing stretches when a wall is longer than the
 * image painted for it. Edges are antialiased against the pixel footprint (`pFoot`), and detail
 * smaller than a pixel fades to its mean colour (`pFade`) instead of shimmering.
 *
 * `proceduralize` splices a surface body into a MeshStandardMaterial, so lighting, shadows, fog
 * and the weather system's wet-road tweaks keep working unchanged.
 */

/** sRGB hex -> linear GLSL vec3 literal. */
function C(hex: string): string {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

const VERTEX_PARS = /* glsl */ `
varying vec3 vProcW;   // world position
varying vec3 vProcR;   // world-oriented position relative to the object / instance origin
varying vec3 vProcL;   // object-space position in metres (unit geometry * scale)
varying vec3 vProcN;   // object-space normal
varying vec3 vProcWN;  // world-space normal
varying vec4 vProcI;   // xyz = object size in metres, w = per-object random
varying vec2 vProcUv;
uniform vec3 uProcDims;
`;

const VERTEX_NORMAL = /* glsl */ `
vProcWN = inverseTransformDirection(transformedNormal, viewMatrix);
`;

const VERTEX_MAIN = /* glsl */ `
{
  mat4 pm = modelMatrix;
  #ifdef USE_INSTANCING
    pm = modelMatrix * instanceMatrix;
  #endif
  vec3 pScale = vec3(length(pm[0].xyz), length(pm[1].xyz), length(pm[2].xyz));
  vec3 pOrigin = pm[3].xyz;
  vProcW = (pm * vec4(transformed, 1.0)).xyz;
  vProcR = vProcW - pOrigin;
  vProcL = position * pScale;
  vProcN = normal;
  vProcI = vec4(pScale * uProcDims, fract(sin(dot(pOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453));
  vProcUv = uv;
}
`;

const FRAGMENT_PARS = /* glsl */ `
varying vec3 vProcW;
varying vec3 vProcR;
varying vec3 vProcL;
varying vec3 vProcN;
varying vec3 vProcWN;
varying vec4 vProcI;
varying vec2 vProcUv;

float pHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 pHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float pNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(pHash(i), pHash(i + vec2(1.0, 0.0)), u.x),
    mix(pHash(i + vec2(0.0, 1.0)), pHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float pFbm(vec2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * pNoise(p);
    p = p * 2.03 + vec2(17.1, 9.7);
    a *= 0.5;
  }
  return s / 0.9375;
}
/** x = distance to nearest cell point, y = distance to the cell border, z = cell random. */
vec3 pVoronoi(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  float id = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 r = g + pHash2(i + g) - f;
      float d = dot(r, r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        id = pHash(i + g + 7.7);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  d1 = sqrt(d1);
  d2 = sqrt(d2);
  return vec3(d1, 0.5 * (d2 - d1), id);
}
/** Size of one pixel in the units of p (metres). */
float pFoot(vec2 p) {
  vec2 w = fwidth(p);
  return max(max(w.x, w.y), 1e-5);
}
/**
 * 1 while a repeating feature of the given size is resolved on screen, 0 before it reaches two
 * pixels per repeat: past that it could only alias into moire, so it settles to its mean.
 */
float pFade(float foot, float size) {
  return 1.0 - smoothstep(0.16 * size, 0.5 * size, foot);
}
float pBox(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
/** Antialiased coverage of a signed distance (negative = inside). */
float pFill(float d, float aa) {
  return 1.0 - smoothstep(-aa, aa, d);
}
/** Antialiased coverage of a <= x <= b. */
float pBand(float x, float a, float b, float aa) {
  return clamp(smoothstep(a - aa, a + aa, x) - smoothstep(b - aa, b + aa, x), 0.0, 1.0);
}
/**
 * Coverage of a line of half-width hw at distance d from its centre. Thinner than a pixel, it
 * fades in proportion instead of being drawn a full pixel wide (which would thicken it).
 */
float pLine(float d, float hw, float foot) {
  return clamp((hw - d) / foot + 0.5, 0.0, 1.0) * clamp(3.0 * hw / foot, 0.0, 1.0);
}
/** Tilts the shading normal by the slope of a height field given in metres. */
vec3 pBump(vec3 N, vec3 surfPos, float h, float faceDir) {
  vec3 dpdx = dFdx(surfPos);
  vec3 dpdy = dFdy(surfPos);
  float dhx = dFdx(h);
  float dhy = dFdy(h);
  vec3 r1 = cross(dpdy, N);
  vec3 r2 = cross(N, dpdx);
  float det = dot(dpdx, r1) * faceDir;
  vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
  return normalize(abs(det) * N - grad);
}
`;

export interface SurfaceSpec {
  /** Unique per distinct shader source (three caches compiled programs by this key). */
  key: string;
  /** GLSL statements that set pCol / pRough / pH / pEmis. */
  body: string;
  /** Extra GLSL declarations (uniforms, helper functions). */
  pars?: string;
  /** Optional adjustment once the light probes and the sky have been evaluated. */
  indirect?: string;
  /** Extra GLSL declarations for the vertex shader (in addition to the standard varyings). */
  vertexPars?: string;
  defines?: Record<string, number | string>;
  uniforms?: Record<string, THREE.IUniform>;
  /** true: pEmis masks the material's emissive colour (lit windows). 'add': pEmis is added as light. */
  emissive?: boolean | 'add';
  /** Vertex colours are used as a mask by the body, not multiplied into the surface. */
  vertexColorIsMask?: boolean;
  /** Size in metres of non-instanced geometry already authored in metres. */
  dims?: THREE.Vector3;
  /** Extra GLSL appended to the vertex main block (may read `position`, write `transformed`). */
  vertex?: string;
}

export function proceduralize<T extends THREE.MeshStandardMaterial>(mat: T, spec: SurfaceSpec): T {
  const uniforms: Record<string, THREE.IUniform> = {
    uProcDims: { value: spec.dims ?? new THREE.Vector3(1, 1, 1) },
    ...spec.uniforms,
  };
  const defines = Object.entries(spec.defines ?? {})
    .map(([k, v]) => `#define ${k} ${v}`)
    .join('\n');

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}\n${spec.vertexPars ?? ''}`)
      .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>\n${VERTEX_NORMAL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_MAIN}\n${spec.vertex ?? ''}`);

    let fs = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${defines}\n${FRAGMENT_PARS}\n${spec.pars ?? ''}`)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        vec3 pCol = vec3(1.0);
        float pRough = 1.0;
        float pH = 0.0;
        vec3 pEmis = vec3(0.0);
        {
          ${spec.body}
        }
        diffuseColor.rgb *= pCol;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor * pRough, 0.04, 1.0);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>\nnormal = pBump(normal, -vViewPosition, pH, faceDirection);`
      );
    if (spec.emissive) {
      const op = spec.emissive === 'add' ? '+=' : '*=';
      fs = fs.replace('#include <emissivemap_fragment>', `totalEmissiveRadiance ${op} pEmis;`);
    }
    if (spec.vertexColorIsMask) {
      fs = fs.replace('#include <color_fragment>', '');
    }
    if (spec.indirect) {
      fs = fs.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${spec.indirect}`);
    }
    shader.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `proc:${spec.key}`;
  if (/^(roof-|masonry-|paver|facade-|foundation)/.test(spec.key)) dustWithSnow(mat);
  return mat;
}

// ---------------------------------------------------------------------------
// Asphalt
// ---------------------------------------------------------------------------

/**
 * One asphalt shader for every carriageway, ribbon and junction alike (one program, one look).
 * What differs comes from the `roadMark` vertex attribute written by roadNetwork.ts:
 *   x = carriageway width (m); 0 on junction polygons, which have no lane direction
 *   y = ROAD_MARK_* flags: 1 painted, 2 / 4 start / end at a junction, 8 / 16 give way there,
 *       32 through road on a junction, 64 one-way carriageway (no centre line), 128 hatched
 *       approach to a splitter island (u > 1 beyond the lane line, uv.y from the split)
 *   z = metres from the piece's start, w = metres to its end
 * uv = (0..1 across the carriageway, metres along / 22) on ribbons.
 * Surface grain, aggregate and cracks are in world metres, so they run continuously across
 * ribbons and junctions. The lane-bound detail (polished wheel paths, dusty verges, repair
 * patches) fades out over the metres before a junction, where traffic turns and spreads,
 * so ribbon and junction meet without a tonal step; painted lines end at the junction edge.
 */
const ASPHALT_VERTEX_PARS = /* glsl */ `
attribute vec4 roadMark;
varying vec4 vRoadMark;
`;

// All asphalt materials, including those mounted after weather initialization.
export const asphaltWetness = { value: 0 };
const ASPHALT_PARS = /* glsl */ `
uniform float uWetness;
uniform float uSnow;
varying vec4 vRoadMark;
float pFlag(float flags, float bit) {
  return mod(floor(flags / bit + 0.001), 2.0);
}
`;

const ASPHALT_BODY = /* glsl */ `
vec2 w = vProcW.xz;
float fp = pFoot(w);

float big = pFbm(w * 0.045);
float mid = pFbm(w * 0.55 + 31.0);
// Oxidised stretches expose pale crushed rock. Fresh binder is darker and
// cooler. The mask lives in world space so it crosses junctions and tiles.
float grit = (pNoise(w * 19.0) - 0.5) * pFade(fp, 0.086);
float aggregate = (pNoise(w * 6.7) - 0.5) * pFade(fp, 0.29);
float age = pNoise(w * 0.06 + 5.0);
float fretting = smoothstep(0.35, 0.69, mid + 0.22 * aggregate + 0.12 * grit);
float exposed = smoothstep(0.26, 0.76, 0.54 * big + 0.21 * age + 0.34 * fretting);
vec3 col = mix(${C('#414248')}, ${C('#686660')}, exposed);
float rough = 0.84 + 0.2 * fretting;
float h = 0.0028 * aggregate + 0.0016 * grit - 0.003 * fretting;

// Coarse, angular aggregate in a matrix of smaller chips. The unresolvable
// pebbles hand their contrast over to the broader mineral flecks.
float fAgg = pFade(fp, 0.04);
vec3 agg = fAgg > 0.0 ? pVoronoi(w * 36.0) : vec3(0.0);
float stone = (1.0 - smoothstep(0.24, 0.6, agg.x)) * smoothstep(0.0, 0.11, agg.y) * fAgg;
float quartz = smoothstep(0.78, 0.96, agg.z) * stone;
col *= max(0.18, 1.0 + stone * (agg.z - 0.53) + 0.37 * grit + 0.35 * aggregate);
col = mix(col, ${C('#acaba2')}, quartz * (0.18 + 0.23 * exposed));
h += stone * (0.001 + 0.0012 * fretting);

float roadW = vRoadMark.x;
float flags = floor(vRoadMark.y + 0.5);
float dS = vRoadMark.z;
float dE = vRoadMark.w;
float isLane = step(0.5, roadW);
float jS = pFlag(flags, 2.0);
float jE = pFlag(flags, 4.0);
// 0 at a junction's edge, 1 from ~12 m on: traffic there keeps to its lanes
float wear = isLane * mix(1.0, smoothstep(0.5, 12.0, dS), jS) * mix(1.0, smoothstep(0.5, 12.0, dE), jE);

float u = vProcUv.x;
float v = vProcUv.y * 22.0;

// Wheel spacing in metres. On narrow unmarked lanes and one-way ramps a single
// pair straddles the middle. Broader streets carry traffic on both sides.
float unmarked = 1.0 - pFlag(flags, 1.0);
float single = max(pFlag(flags, 64.0), unmarked * (1.0 - smoothstep(4.4, 5.7, roadW)));
float wander = pNoise(vec2(u * 2.0, v * 0.12)) - 0.5;
float side = (u - 0.5) * roadW + 0.23 * wander;
float axle = abs(side) - 0.25 * roadW;
float rut = mix(abs(abs(axle) - 0.76), abs(abs(side) - min(0.76, 0.22 * roadW)), single);
float streak = (pNoise(vec2(u * 98.0, v * 0.37)) - 0.5) * pFade(max(fwidth(u) * 98.0, fwidth(v) * 0.37), 1.0);
float track = (1.0 - smoothstep(0.045, 0.55 + 0.2 * wander, rut + 0.05 * aggregate))
  * wear * (0.84 + 0.32 * wander);
col *= 1.0 + (0.32 + 0.32 * streak - 0.14 * fretting) * track;
h += 0.001 * streak * track - 0.004 * track;
rough -= 0.19 * track;

// Broken asphalt lip, ochre grit and scattered larger gravel. Do not extend
// onto the inner triangle of a tapered carriageway or over a painted edge.
float roadside = min(abs(u), abs(1.0 - u)) * roadW;
float dust = pNoise(w * 1.7);
float shoulder = wear * step(u, 1.0);
float eroded = roadside + (0.16 * aggregate + 0.09 * grit - 0.14 * dust) * unmarked;
float verge = (1.0 - smoothstep(0.0, 0.34 + unmarked * (0.19 + 0.43 * dust), eroded)) * shoulder;
float gravel = (1.0 - smoothstep(0.03, 0.17 + 0.18 * fretting, eroded)) * unmarked * shoulder;
float lip = pBand(eroded, 0.12, 0.2, 0.05 + fp) * unmarked * shoulder;
col *= 1.0 - 0.27 * verge - 0.32 * lip;
col = mix(col, ${C('#937955')} * (0.74 + 0.4 * mid + grit + 0.4 * aggregate), verge * (0.18 + 0.32 * unmarked));
col = mix(col, mix(${C('#685741')}, ${C('#c8b692')}, clamp(0.43 + grit + aggregate + 0.35 * stone, 0.0, 1.0)), gravel);
h += (0.005 * grit + 0.009 * aggregate + 0.004 * stone) * gravel - 0.003 * lip;
rough = mix(rough, 1.0, gravel);

// Saw-cut repairs with a hand-sealed perimeter. Fit the full patch inside
// its half of the carriageway, even on a narrow ribbon.
vec2 pg = vec2(floor(v / 14.0), floor(u * 2.0));
vec2 pr = pHash2(pg + 3.1);
float laneHalf = 0.25 * roadW;
float patchHalf = min(0.51 + 0.58 * pr.y, 0.58 * laneHalf);
vec2 pq = vec2((u - 0.5 * pg.y - 0.25) * roadW - (pr.x - 0.5) * 0.32 * laneHalf,
               v - (pg.x + 0.3 + 0.4 * pr.y) * 14.0);
float pd = pBox(pq, vec2(patchHalf, 1.0 + pr.x * 2.0)) - 0.075;
pd += (dust - 0.5) * 0.11 + 0.053 * aggregate + 0.024 * grit;
float roomS = dS - pq.y - mix(4.0, 10.0, jS);
float roomE = dE + pq.y - mix(4.0, 10.0, jE);
float hasPatch = step(0.66, pHash(pg + 9.4)) * step(2.4, roadW) * step(0.0, min(roomS, roomE))
  * step(pg.y, 1.5) * step(-0.5, pg.y);
float pAA = min(fp * 0.8 + 0.01, 0.15);
hasPatch *= pFade(fp, 2.4);
float pIn = pFill(pd, pAA) * hasPatch;
vec3 repair = ${C('#34363a')} * (0.78 + 0.52 * pr.y + 0.38 * grit + 0.22 * aggregate);
col = mix(col, repair + 0.18 * col, pIn);
rough = mix(rough, 0.83 - 0.12 * track, pIn);
float patchSeam = pBand(pd, -0.035, 0.035, pAA) * hasPatch * (0.7 + 0.3 * dust);
h += 0.004 * pIn;

// Both old sealed joints and fine, branching fissures. Stretches with fresh
// binder have fewer cracks. Neither survives a recent resurfacing patch.
vec2 cw = w + 0.66 * (vec2(pNoise(w * 0.8), pNoise(w * 0.8 + 50.0)) - 0.5);
cw += vec2(0.09, -0.14) * aggregate + vec2(0.041, 0.025) * grit;
vec3 cv = pVoronoi(cw * 0.39);
float worn = smoothstep(0.16, 0.6, 0.55 * age + 0.45 * fretting);
float split = pNoise(w * 0.45 + 17.0);
float crack = pLine(cv.y / 0.39, 0.015, fp) * smoothstep(0.22, 0.56, split);
float hairline = pLine(abs(split - 0.49), 0.003, fp * 0.58) * (1.0 - smoothstep(0.02, 0.16, cv.y));
float tar = max(patchSeam, max(crack, hairline) * (0.28 + 0.72 * worn) * (1.0 - pIn));
col = mix(col, ${C('#16181b')}, tar * 0.92);
rough = mix(rough, 0.54, tar);
h += 0.0018 * tar;

// Painted lines (marked two-lane roads only): analytic edges, razor sharp at any distance.
// Across a T-junction the through road's lines carry on along its straight side (uv.x is then
// metres from that edge, roadMark.z its width); the side street's mouth has no edge line.
float thru = pFlag(flags, 32.0) * (1.0 - isLane);
float uu = thru > 0.5 ? u / max(dS, 1.0) : u;
float fuu = fwidth(uu) * 0.75;
float painted = max(pFlag(flags, 1.0) * isLane, thru);
float edgeLine = pBand(uu, 0.035, 0.035 + 0.0176, fuu) + (1.0 - thru) * pBand(uu, 1.0 - 0.035 - 0.0176, 1.0 - 0.035, fuu);
float dashPos = fract(v / 2.75) * 2.75;
float dash = pBand(dashPos, 0.0, 2.75 * 0.53, fwidth(v) * 0.75);
// One-way carriageways (ROAD_MARK_ONEWAY) have edge lines only
float centreLine = pBand(uu, 0.5 - 0.0098, 0.5 + 0.0098, fuu) * dash * (1.0 - pFlag(flags, 64.0) * isLane);
float paint = max(edgeLine, centreLine) * painted;

// P-21 hatching before a splitter island's nose: diagonal bars between the two carriageways'
// inner lane lines (u > 1 on each; v = metres from the split, the same on both, so the bars
// meet in the middle as chevrons)
float hatchOn = pFlag(flags, 128.0) * pFlag(flags, 1.0) * isLane;
float he = (u - 1.0) * roadW;
float hbar = pBand(fract((v + he) / 3.0) * 3.0, 0.0, 0.5, fwidth(v + he) * 0.75 + 0.004);
paint = max(paint, hatchOn * hbar * smoothstep(0.18, 0.28, he));

// Give-way line (P-13, a row of triangles pointing at the driver) across the lane that
// enters a priority road: at a piece's start that lane is u > 0.5, at its end u < 0.5
float lat = (u - 0.5) * roadW;
vec2 gw = vec2(pFlag(flags, 8.0) * isLane, pFlag(flags, 16.0) * isLane);
float gd = gw.x > 0.5 && lat > 0.0 ? dS : (gw.y > 0.5 && lat < 0.0 ? dE : -1.0);
float gl = abs(lat);
float gk = (fract((gl - 0.2) / 0.75) - 0.5) * 0.75;
float gHalf = 0.25 * clamp(1.0 - (gd - 0.3) / 0.6, 0.0, 1.0);
float tooth = pFill(abs(gk) - gHalf, fp * 0.7 + 0.004) * pBand(gd, 0.3, 0.9, fp * 0.7)
  * pBand(gl, 0.2, 0.5 * roadW - 0.35, fp);
paint = max(paint, tooth);

// Worn through where tyres and frost have chipped it
float chips = smoothstep(-0.28, 0.16, aggregate + 0.56 * grit + 0.15 * stone);
paint *= 0.9 * mix(1.0, 0.45 + 0.55 * chips, pFade(fp, 0.25)) * (1.0 - 0.8 * tar);
col = mix(col, ${C('#e9edf0')}, paint);
rough = mix(rough, 0.74, paint);
h += paint * 0.0015;

// Water collects unevenly in the worn binder. Reuse its world-space noise
// so the sheen continues across ribbon, junction and streaming boundaries.
float film = uWetness * smoothstep(0.37, 0.67, big * 0.53 + mid * 0.47 + 0.085 * track - 0.17 * pIn - 0.23 * gravel);
pCol = col * (1.0 - (0.34 * uWetness + 0.24 * film) * (1.0 - 0.68 * paint));
pRough = rough * (1.0 - 0.38 * uWetness - 0.39 * film);
pH = h * (1.0 - 0.7 * film);
// Existing wheel paths compact the snow. Keep the markings readable through slush.
float slush = uSnow * clamp(0.23 + 0.4 * big + 0.2 * mid - 0.56 * track + 0.16 * grit, 0.04, 0.86);
pCol = mix(pCol, vec3(0.69, 0.77, 0.87), slush);
pRough = mix(pRough, 0.93, slush);
`;

/**
 * The asphalt material. Geometry drawn with it must carry the `roadMark` attribute (see
 * roadNetwork.ts). `name` must contain "asphalt": WeatherSystem finds wet-road surfaces by it.
 */
export function createAsphaltMaterial(name = 'asphalt'): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.04 });
  mat.name = name;
  mat.userData.proceduralAsphalt = true;
  return proceduralize(mat, {
    key: 'asphalt',
    uniforms: { uWetness: asphaltWetness, uSnow: snowCover },
    body: ASPHALT_BODY,
    pars: ASPHALT_PARS,
    vertexPars: ASPHALT_VERTEX_PARS,
    vertex: 'vRoadMark = roadMark;',
  });
}

// ---------------------------------------------------------------------------
// Sidewalk pavers (kostka brukowa) & concrete
// ---------------------------------------------------------------------------

/** uv is metres / 1.8 (see GeoAccumulator.addPrismAbs): 20 x 10 cm blocks in running bond. */
const PAVER_BODY = /* glsl */ `
vec2 m = vProcUv * 1.8;
float fp = pFoot(m);
float fB = pFade(fp, 0.1);

vec2 bs = vec2(0.2, 0.1);
vec2 q = m / bs;
q.x += 0.5 * mod(floor(q.y), 2.0);
vec2 id = floor(q);
vec2 dE = (0.5 - abs(fract(q) - 0.5)) * bs;
float dj = min(dE.x, dE.y);

float rnd = mix(0.5, pHash(id), fB);
vec3 col = mix(${C('#8a9098')}, ${C('#a9aeb4')}, rnd);
col = mix(col, ${C('#9c948a')}, step(0.8, rnd) * 0.7 * fB);
col *= 0.84 + 0.32 * pFbm(m * 0.7 + 11.0);
col *= 1.0 + (pNoise(m * 140.0) - 0.5) * 0.22 * pFade(fp, 0.014);

// Sand-filled joints, with moss creeping in along the damp ones
float joint = pLine(dj, 0.0045, fp);
vec3 jointCol = mix(${C('#4c4a45')}, ${C('#4d5a36')}, smoothstep(0.55, 0.75, pNoise(m * 0.9 + 40.0)));
col = mix(col, jointCol, max(joint * 0.9, 0.1 * (1.0 - fB)));

pCol = col;
pRough = 1.0 - 0.12 * rnd;
pH = smoothstep(0.0, 0.012, dj) * 0.004 * fB;
`;

export function createPaverMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.01 });
  return proceduralize(mat, { key: 'paver', body: PAVER_BODY });
}

/** Cast concrete / plaster / roofing felt: tinted by the material colour, grain in world metres. */
const CONCRETE_BODY = /* glsl */ `
vec3 an = abs(normalize(vProcWN));
vec2 m = an.y > 0.6 ? vProcW.xz : vec2(an.x > an.z ? vProcW.z : vProcW.x, vProcW.y);
float fp = pFoot(m);
float tone = 0.86 + 0.3 * pFbm(m * 0.9);
tone *= 1.0 + (pNoise(m * 120.0) - 0.5) * GRAIN * pFade(fp, 0.016);
// Rain streaks down vertical faces
float streak = smoothstep(0.5, 0.9, pFbm(vec2(m.x * 3.1, m.y * 0.3))) * (1.0 - step(0.6, an.y));
tone *= 1.0 - STREAK * streak;
#if SEAMS == 1
  // Overlapping strips of roofing felt
  float sd = abs(fract(m.x / 1.0) - 0.5) * 1.0;
  tone *= 1.0 - 0.3 * (1.0 - smoothstep(0.01, 0.02 + fp, sd)) * pFade(fp, 0.5);
#endif
pCol = vec3(tone);
pH = (pNoise(m * 60.0) - 0.5) * 0.002 * pFade(fp, 0.03);
`;

export function makeMasonry<T extends THREE.MeshStandardMaterial>(
  mat: T,
  opts: { grain?: number; streak?: number; seams?: boolean } = {}
): T {
  const grain = opts.grain ?? 0.16;
  const streak = opts.streak ?? 0.1;
  const seams = opts.seams ? 1 : 0;
  return proceduralize(mat, {
    key: `masonry-${grain}-${streak}-${seams}`,
    body: CONCRETE_BODY,
    defines: { GRAIN: grain.toFixed(3), STREAK: streak.toFixed(3), SEAMS: seams },
  });
}

// ---------------------------------------------------------------------------
// Roofs
// ---------------------------------------------------------------------------

export type RoofKind = 'terracotta' | 'brown' | 'graphite' | 'copper';

/**
 * Works on any pitched plane: courses are laid out from the world-space slope direction, so
 * rows are level and tiles keep their real size whatever the roof's scale or UVs.
 */
const ROOF_BODY = /* glsl */ `
vec3 n = normalize(vProcWN);
if (n.y < 0.0) n = -n;
float sl = max(length(n.xz), 0.08);
vec2 hd = n.xz / sl;
float along = dot(vProcR.xz, vec2(-hd.y, hd.x));
float down = -vProcR.y / sl;
vec2 m = vec2(along, down);
float fp = pFoot(m);
float seed = vProcI.w;

float h = 0.0;
float rough = 1.0;
vec3 col;

#if KIND == 1
  // Coil-coated steel. Long panels run uninterrupted from ridge to gutter.
  // Across-panel derivatives stay small even when viewed nearly edge-on.
  float pitch = 0.575;
  float strip = along / pitch + seed;
  float x = (fract(strip) - 0.5) * pitch;
  float joint = 0.5 * pitch - abs(x);
  float pixel = max(fwidth(along), 1e-5);
  float resolved = pFade(pixel, pitch);
  float panel = (pHash(vec2(floor(strip), seed * 31.0)) - 0.5) * resolved;

  // A folded edge catches the sun, with an occluded crease on each side.
  // Broaden the apparent fold by the pixel width, preserving its area.
  float width = 0.026 + 0.5 * pixel;
  float fold = (1.0 - smoothstep(0.0, width, joint)) * (0.026 / width) * resolved;
  float crease = (1.0 - smoothstep(0.0, 0.086 + 0.4 * pixel, joint)) * resolved;
  float bow = 1.0 - x * x * (4.0 / (pitch * pitch));
  float runoff = pNoise(m * vec2(3.1, 0.31) + seed * 47.0);
  float patina = pNoise(m * 0.68 + seed * 32.0);
  col = mix(COL_A, COL_B, 0.56 + 0.34 * panel + 0.22 * (runoff - 0.5));
  col *= 0.96 + 0.12 * patina - 0.56 * crease + 1.26 * fold;
  h = 0.032 * fold + 0.005 * bow * resolved;
  rough = 0.68 + 0.11 * panel + 0.16 * patina - 0.22 * fold;

  #ifdef RIDGE
    // Folded ridge flashing with a dark return, spanning both slopes.
    float rd = (vProcI.y - vProcL.y) / sl;
    float cap = pFill(rd - 0.23, fp);
    float edge = pLine(abs(rd - 0.23), 0.031, fp);
    col = mix(col, mix(COL_A, COL_B, 0.71), cap) * (1.0 - 0.65 * edge);
    h = mix(h, 0.044, cap);
  #endif
#elif KIND == 2
  // Standing-seam copper sheet with verdigris
  float pw = 0.52;
  float fS = pFade(fp, 0.12);
  float panel = floor(along / pw);
  float sx = (fract(along / pw) - 0.5) * pw;
  float pr = mix(0.5, pHash(vec2(panel, seed * 31.0)), fS);
  float pat = pFbm(m * vec2(1.6, 0.5) + seed * 40.0);
  col = mix(${C('#5f8a76')}, ${C('#86b39c')}, pat);
  col = mix(col, ${C('#6d5a44')}, smoothstep(0.62, 0.8, pFbm(m * 0.8 + 90.0)) * 0.55);
  col *= 0.9 + 0.2 * pr;
  float sd = (abs(sx) - pw * 0.5) / 0.016;
  float seam = exp(-sd * sd);
  col = mix(col, col * 0.6, seam * 0.55 * fS);
  h = seam * 0.02 * fS;
  rough = 0.95 + 0.25 * pat;
#else
  vec2 ts = vec2(TILE_W, TILE_L);
  // Looking up from the road foreshortens courses much more than columns.
  // Filter each direction independently so the resolved ridges survive.
  vec2 foot = max(fwidth(m), vec2(0.00001));
  float fAcross = pFade(foot.x, TILE_W);
  float fCourse = pFade(foot.y, TILE_L);
  float fT = min(fAcross, fCourse);
  vec2 q = m / ts;
  vec2 id = floor(q);
  vec2 f = fract(q);
  float rnd = mix(0.5, pHash(id + seed * 91.0), fT);

  col = mix(COL_A, COL_B, 0.18 + 0.68 * rnd);
  col = mix(col, COL_C, smoothstep(0.81, 0.96, rnd) * 0.65 * fT);

  // S-profile clay pantile. The exposed roll is smoother than the trough.
  float prof = 0.5 + 0.5 * cos(6.2832 * (f.x - 0.3));
  prof = prof * prof * (3.0 - 2.0 * prof);
  col *= mix(0.94, 0.53 + 0.82 * prof, fAcross);
  h += prof * 0.045 * fAcross;

  // Sunlit bevel immediately above the recessed joint. A shallow ramp
  // over the tile keeps the overlapping courses readable from the street.
  float lap = smoothstep(0.0, 0.18, f.y);
  float lip = smoothstep(0.73, 0.93, f.y);
  col *= mix(1.0, (0.82 + 0.32 * f.y + 0.29 * lip) * (0.54 + 0.46 * lap), fCourse);
  h += lap * (0.004 + 0.014 * f.y) * (1.0 - smoothstep(0.94, 1.0, f.y)) * fCourse;

  // Weathering: run-off streaks down the slope and lichen blooms
  float streak = pNoise(vec2(along * 2.6 + seed * 60.0, down * 0.22));
  col *= 0.82 + 0.34 * streak;
  float lichen = smoothstep(0.6, 0.78, pFbm(m * 1.4 + seed * 70.0));
  col = mix(col, LICHEN, lichen * LICHEN_AMT);
  col *= 0.92 + 0.16 * seed;
  rough = 0.92 + 0.18 * lichen - 0.1 * rnd - 0.28 * (prof - 0.5) * fAcross;

  #ifdef RIDGE
    // Half-round ridge tiles capping the apex
    float rd = (vProcI.y - vProcL.y) / sl;
    float cap = pFill(rd - 0.17, fp);
    float along2 = vProcL.x / 0.42;
    float capJoint = 1.0 - smoothstep(0.01, 0.02 + fp, (0.5 - abs(fract(along2) - 0.5)) * 0.42);
    vec3 capCol = mix(COL_A, COL_B, 0.62) * (1.33 - 0.6 * smoothstep(0.0, 0.17, rd)) * (1.0 - 0.45 * capJoint * fT);
    col = mix(col, capCol, cap);
    h = mix(h, sqrt(max(0.0, 1.0 - (rd / 0.17) * (rd / 0.17))) * 0.05, cap);
  #endif
#endif

// Folded metal drip edge over a darker fascia. The overhang below the
// tiles is a shaded soffit, not a second sunlit tiled roof.
if (vProcUv.y > 1.5) {
  float edge = vProcUv.y - 2.0;
  col = mix(${C('#292321')}, ${C('#655044')}, edge);
  col = mix(col, ${C('#827e75')}, smoothstep(0.74, 0.82, edge));
  col *= 0.62 + 0.38 * smoothstep(0.0, 0.18, edge);
  rough = 0.62;
  h = 0.0;
} else if (!gl_FrontFacing && vProcN.y > 0.0) {
  col = ${C('#684833')} * (0.7 + 0.25 * pNoise(vProcL.xz * vec2(3.0, 17.0)));
  h = 0.0;
}

pCol = col;
// Snow fills the troughs first and dulls the finish of upward-facing metal.
float cover = uSnow * vCatch;
pRough = mix(rough, 1.5, cover);
pH = h * (1.0 - 0.78 * cover);
`;

const ROOF_PALETTES: Record<RoofKind, Record<string, string | number>> = {
  terracotta: {
    KIND: 0, TILE_W: '0.30', TILE_L: '0.36',
    COL_A: C('#8e3825'), COL_B: C('#b04c30'), COL_C: C('#c2683f'),
    LICHEN: C('#8d8a6a'), LICHEN_AMT: '0.4',
  },
  brown: {
    KIND: 0, TILE_W: '0.30', TILE_L: '0.36',
    COL_A: C('#48301f'), COL_B: C('#6c4530'), COL_C: C('#7a5238'),
    LICHEN: C('#5f6a44'), LICHEN_AMT: '0.45',
  },
  graphite: {
    KIND: 1, COL_A: C('#282d33'), COL_B: C('#50545a'),
  },
  copper: { KIND: 2 },
};

export function createRoofMaterial(
  kind: RoofKind,
  opts: { roughness?: number; metalness?: number; ridge?: boolean } = {}
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    roughness: opts.roughness ?? 0.8,
    metalness: opts.metalness ?? 0,
    side: THREE.DoubleSide,
  });
  const defines = { ...ROOF_PALETTES[kind] };
  if (opts.ridge) defines.RIDGE = 1;
  return proceduralize(mat, { key: `roof-${kind}-${opts.ridge ? 1 : 0}`, body: ROOF_BODY, defines });
}

// ---------------------------------------------------------------------------
// House facades
// ---------------------------------------------------------------------------

export type FacadeArch = 'kostka' | 'beskidzki' | 'cottage';

/**
 * A whole elevation generated from the wall's real size: storeys from its height, window bays
 * from its length. Windows, doors and shutters are signed-distance shapes of fixed physical
 * size, so a long wall gets more windows instead of wider ones. Each building and each window
 * draws its own random numbers (plaster shade, curtains, blinds, lights on at night).
 */
export const FACADE_PARS = /* glsl */ `
uniform vec3 uWall;
uniform vec3 uTrim;
uniform vec3 uAccent;

/** Glazing, frame, mullions and curtains for an opening of half-size b centred on p. */
void pWindow(
  vec2 p, vec2 b, float panes, float aa, float rnd, float rnd2, vec3 frameCol,
  #ifdef ARCH
    vec2 sight,
  #endif
  inout vec3 col, inout float rough, inout vec3 emis
) {
  float dOuter = pBox(p, b);
  float inFrame = pFill(dOuter, aa);
  if (inFrame <= 0.0) return;

  float ft = 0.055;
  vec2 gb = b - ft;
  float inGlass = pFill(pBox(p, gb), aa);
  // Mullions between panes, plus a transom on two-light windows
  float paneW = 2.0 * gb.x / panes;
  float dm = (0.5 - abs(fract((p.x + gb.x) / paneW) - 0.5)) * paneW;
  float bars = 1.0 - smoothstep(0.02, 0.02 + aa * 0.6, dm);
  bars = max(bars, panes < 2.5 ? pBand(p.y, gb.y * 0.32 - 0.018, gb.y * 0.32 + 0.018, aa) : 0.0);
  // Only the edge mullions exist at the glass border; suppress the ones on the frame itself
  bars *= step(0.03, gb.x - abs(p.x));
  float glassM = inGlass * (1.0 - bars);

  float gy = clamp(p.y / max(0.01, gb.y) * 0.5 + 0.5, 0.0, 1.0);
  vec2 drape = p;
  float roomLight = 1.0;
  #ifdef ARCH
    // Project the same sight line as the masonry reveal onto the curtain
    // rail and back wall. A ray beyond that wall's bounds sees a return
    // or the ceiling. All panes share one room, even as the rider passes.
    float detail = pFade(aa, 0.48);
    drape -= 0.16 * sight * detail;
    vec2 rear = p - sight * (2.65 + rnd * 1.2);
    vec2 edge = abs(rear - vec2(0.0, 0.18)) - vec2(1.7 + 0.6 * rnd2, 1.38);
    float back = pFill(max(edge.x, edge.y), 0.06 + aa);
    float ceiling = smoothstep(1.46, 1.66, rear.y) * smoothstep(-0.15, 0.15, edge.y - edge.x);
    // Dark hallway behind the opening, occluded by both the side walls
    // and near curtains. Suppress the cutout on the small door light.
    vec2 hall = rear - vec2(mix(-1.03, 1.03, rnd2), -0.22);
    float opening = pFill(pBox(hall, vec2(0.44, 1.03)), 0.04 + aa) * step(0.4, b.y);
    roomLight = mix(1.0, 0.60 + 0.76 * ceiling + back * (0.54 - 0.95 * opening), detail);
    // Sky and ground shift across the pane with the eye elevation.
    float horizon = smoothstep(-0.08, 0.16, -sight.y + (rnd - 0.5) * 0.035);
    float glancing = smoothstep(0.24, 4.2, dot(sight, sight));
    vec3 glass = mix(${C('#111d22')}, ${C('#344960')}, horizon) * roomLight;
    glass += ${C('#88b1d6')} * glancing * (0.10 + 0.23 * horizon);
  #else
  vec3 glass = mix(${C('#141d28')}, ${C('#31475f')}, gy);
  // Sky caught in the pane: a soft diagonal sheen that differs per pane
  float pane = floor((p.x + gb.x) / paneW);
  float sheen = 1.0 - smoothstep(0.0, 0.25, abs(fract((p.x * 0.9 + p.y * 0.6) * 0.9 + pane * 0.37 + rnd) - 0.5));
  glass += ${C('#9fc4e4')} * sheen * 0.16;
  #endif

  // Net curtains gathered at the sides, sometimes a blind pulled part-way down
  float fold = 0.82 + 0.18 * sin(drape.x * 95.0 + rnd * 20.0) * pFade(aa, 0.055);
  float curtain = smoothstep(0.5, 0.78, abs(drape.x) / gb.x) * step(0.3, rnd2);
  curtain = max(curtain, step(0.82, rnd2) * 0.85);
  float blind = step(rnd2, 0.22) * pFill(gb.y * (1.0 - 1.2 * rnd) - p.y, aa);
  vec3 inside = mix(glass, ${C('#d9d6cc')} * fold, curtain * 0.5);
  inside = mix(inside, ${C('#c9c3b2')} * (0.9 + 0.1 * sin(p.y * 160.0)), blind * 0.9);
  // The reveal shades the top and one side of the glass
  inside *= 0.62 + 0.38 * smoothstep(0.0, 0.07, min(gb.y - p.y, gb.x - abs(p.x + 0.02)));

  vec3 frame = frameCol * (0.9 + 0.1 * smoothstep(-b.y, b.y, p.y));
  vec3 wcol = mix(frame, inside, glassM);
  col = mix(col, wcol, inFrame);
  rough = mix(rough, mix(0.55, 0.13, glassM * (1.0 - 0.7 * max(curtain * 0.5, blind))), inFrame);

  // At night roughly two windows in three are lit, each a slightly different warm white
  float lit = step(0.36, fract(rnd * 7.31 + rnd2 * 3.17));
  vec3 warm = mix(vec3(1.0, 0.78, 0.5), vec3(1.0, 0.95, 0.82), fract(rnd * 13.7));
  float glow = mix(0.55 * roomLight, 1.0, curtain) * (1.0 - 0.6 * blind) * (0.75 + 0.25 * gy);
  emis += warm * glow * glassM * inFrame * lit * (0.55 + 0.45 * rnd2);
}
`;

const FACADE_BODY = /* glsl */ `
vec3 S = vProcI.xyz;
float seed = vProcI.w;
vec3 an = abs(vProcN);
float W;
float u;
float faceId;
if (an.x > 0.5) {
  W = S.z;
  u = -vProcL.z * sign(vProcN.x);
  faceId = vProcN.x > 0.0 ? 1.0 : 3.0;
} else {
  W = S.x;
  u = vProcL.x * sign(vProcN.z);
  faceId = vProcN.z > 0.0 ? 0.0 : 2.0;
}
u += W * 0.5;
float H = S.y;
float v = vProcL.y + H * 0.5;
vec2 uv2 = vec2(u, v);
float fp = pFoot(uv2);
float aa = fp * 0.7;

float bSeed = pHash(vec2(seed * 517.0, 3.3));
float bSeed2 = pHash(vec2(seed * 271.0, 8.1));

vec3 col;
float rough = 1.0;
float h = 0.0;
vec3 emis = vec3(0.0);

// ---- wall finish ----------------------------------------------------------
#if ARCH == 2
  // Horizontal lapped timber boards
  float bh = 0.155;
  float board = floor(v / bh);
  float bf = fract(v / bh);
  float fBd = pFade(fp, bh);
  float br = mix(0.5, pHash(vec2(board, seed * 77.0)), fBd);
  col = uWall * (0.8 + 0.4 * br) * (0.9 + 0.2 * bSeed);
  float grain = pNoise(vec2(u * 2.2 + br * 30.0, v * 150.0));
  col *= 1.0 + (grain - 0.5) * 0.3 * pFade(fp, 0.012);
  float knot = smoothstep(0.09, 0.02, pVoronoi(vec2(u * 0.9 + br * 9.0, board * 1.7)).x);
  col *= 1.0 - 0.45 * knot * fBd;
  col *= mix(1.0, 0.55 + 0.45 * smoothstep(0.0, 0.16, bf), fBd);
  h += bf * (1.0 - smoothstep(0.9, 1.0, bf)) * 0.012 * fBd;
  // Corner boards
  float cornerB = 1.0 - pBand(u, 0.13, W - 0.13, aa);
  col = mix(col, uTrim * 0.55, cornerB);
  float plinthH = 0.4;
  float topBand = 0.0;
  rough = 0.95;
#else
  // Rendered masonry: per-house shade, trowel blotches, fine stucco grain
  col = uWall * (0.9 + 0.2 * bSeed);
  col = mix(col, col * vec3(1.05, 1.0, 0.9), bSeed2 * 0.6);
  float renderMottle = pFbm(uv2 * 0.6 + seed * 30.0 + faceId * 7.0);
  col *= 0.87 + 0.26 * renderMottle;
  col *= 1.0 + (pNoise(uv2 * 170.0) - 0.5) * 0.14 * pFade(fp, 0.012);
  h += (pNoise(uv2 * 90.0) - 0.5) * 0.0015 * pFade(fp, 0.02);
  #if ARCH == 0
    float plinthH = 0.7;
    float topBand = 0.34;
  #else
    float plinthH = 0.55;
    float topBand = 0.3;
  #endif
#endif

// ---- storeys & bays from the wall's real size -------------------------------
float bodyH = H - plinthH - topBand;
// Real Polish residential storeys are ~2.95 m floor-to-floor (prevents cramped 3-row grids)
float nFl = clamp(floor((bodyH + 0.3) / 2.95), 1.0, 3.0);
float flH = bodyH / nFl;
float fl = clamp(floor((v - plinthH) / flH), 0.0, nFl - 1.0);
float vf = v - plinthH - fl * flH;

// Keep solid masonry corner piers on both sides before placing window bays
float cornerM = clamp(W * 0.11, 0.75, 1.45);
float innerW = max(0.2, W - 2.0 * cornerM);
float otherW = an.x > 0.5 ? S.x : S.z;
bool isSideFace = W < otherW - 0.5 || (abs(W - otherW) <= 0.5 && (faceId == 1.0 || faceId == 3.0));
float rawBays = max(1.0, floor(innerW / BAY_W + 0.45));
// Short gable/end walls have at most 1–2 calm symmetrical bays (never a dense wall-to-wall grid)
float nB = isSideFace ? min(rawBays, W > 11.5 ? 2.0 : 1.0) : min(rawBays, 5.0);
float bw = innerW / nB;
float uIn = u - cornerM;
bool inMargin = uIn < 0.0 || uIn > innerW;
float bay = clamp(floor(uIn / bw), 0.0, nB - 1.0);
float ub = uIn - (bay + 0.5) * bw;

vec2 wid = vec2(bay + faceId * 13.0, fl + seed * 191.0);
float wr = pHash(wid);
float wr2 = pHash(wid + 41.7);

vec2 wb = vec2(min(WIN_HW, bw * 0.5 - 0.4), min(0.74, flH * 0.5 - 0.48));
float vc = min(flH * 0.5 + 0.08, 1.65);
vec2 wp = vec2(ub, vf - vc);

// Entrance door centered (or near-center) on the front ground floor
float doorBay = floor(nB * 0.5);
bool isDoor = !inMargin && faceId < 0.5 && fl < 0.5 && abs(bay - doorBay) < 0.5;
// Only narrow gable/end walls (< 8.5 m) may be completely blank; wider walls always get calm bays
float sideStyle = pHash(vec2(seed * 71.0, faceId * 17.0));
bool sideBlank = isSideFace && (W < 4.5 || (W < 8.5 && sideStyle < 0.35));
bool hasWin = !inMargin && !isDoor && !sideBlank && wb.x > 0.25 && wb.y > 0.28;
#if OPENINGS == 0
  isDoor = false;
  hasWin = false;
#endif

#if ARCH != 2
  // Weathering: soot under the eaves, splash-back above the plinth, run-off below each sill
  col *= 0.84 + 0.16 * smoothstep(0.0, 0.45, H - topBand - v);
  float splash = (1.0 - smoothstep(0.0, 0.34 + 0.58 * renderMottle, v - plinthH)) * (0.45 + 0.55 * pNoise(vec2(u * 3.0, 1.0)));
  col *= 1.0 - vec3(0.21, 0.26, 0.32) * splash;
  float runoff = smoothstep(0.5, 0.9, pFbm(vec2(u * 3.1 + seed * 50.0, v * 0.3)));
  col *= 1.0 - 0.07 * runoff * smoothstep(plinthH, H, v);
  if (hasWin) {
    float below = -wb.y - 0.07 - wp.y;
    float under = pBand(wp.x, -wb.x - 0.06, wb.x + 0.06, 0.05) * step(0.0, below);
    float drips = pFill(abs(abs(wp.x) - wb.x) - 0.065, aa + 0.045);
    col *= 1.0 - under * (0.13 + 0.26 * drips) * exp(-max(0.0, below) / 0.62) * (0.5 + 0.5 * runoff);
  }
  // Soft contact shade in the wall corners
  col *= 0.9 + 0.1 * smoothstep(0.0, 0.3, min(u, W - u));
#endif

#if ARCH == 0
  // Cast-concrete floor band between storeys
  float seamY = abs(vf - 0.0) ;
  col *= 1.0 - 0.22 * (1.0 - smoothstep(0.03, 0.05 + aa, seamY)) * step(0.5, fl);
#endif

#if OPENINGS == 1 && ARCH != 2
  // Recessed timber entrance bay and a matching board-clad upper storey
  // on a share of the masonry houses. The lower edge follows the slab.
  float entry = faceId < 0.5 ? pFill(abs(uIn - (doorBay + 0.5) * bw) - 1.17, aa) : 0.0;
  float upper = step(1.5, nFl) * step(0.45, bSeed2) * pFill(plinthH + flH - v, aa);
  float panels = max(entry, upper);
  if (panels > 0.0) {
    float slatX = u / 0.155;
    float strip = floor(slatX);
    float grain = pNoise(vec2(u * 52.0, v * 1.6));
    float tone = pHash(vec2(strip, seed));
    vec3 timber = mix(${C('#61402c')}, ${C('#b58151')}, 0.25 + 0.54 * tone + 0.21 * grain);
    float groove = 1.0 - smoothstep(0.012, 0.07 + fp, abs(fract(slatX) - 0.5));
    timber *= 1.0 - 0.55 * groove;
    col = mix(col, mix(${C('#936544')}, timber, pFade(fp, 0.24)), panels);
    h += 0.005 * panels * (1.0 - groove) * pFade(fp, 0.24);
  }
  float drip = pBand(v, plinthH + flH - 0.075, plinthH + flH + 0.015, aa) * step(1.5, nFl);
  col = mix(col, ${C('#534940')}, drip * 0.86);
  col *= 1.0 - 0.19 * pBand(v, plinthH + flH - 0.2, plinthH + flH - 0.075, aa + 0.05) * step(1.5, nFl);
#endif

// ---- openings ---------------------------------------------------------------
if (hasWin) {
  #if ARCH == 1
    // Painted render surround
    float casing = pBox(wp, wb + 0.12);
    float surround = pFill(casing, aa);
    col *= 1.0 - 0.30 * pFill(casing - 0.055, aa + 0.035);
    col = mix(col, uTrim * (0.76 + 0.24 * smoothstep(-wb.y, wb.y, wp.y)), surround);
    h += 0.019 * surround * pFade(fp, 0.42);
  #endif
  #if SHUTTERS == 1
    float sw = min(0.315, wb.x * 0.46);
    // Decide shutters per house (not randomly per window on the same wall)
    if (bw > 2.0 * (wb.x + 2.0 * sw) + 0.5 && bSeed > 0.32) {
      vec2 sp = vec2(abs(wp.x) - wb.x - sw - 0.04, wp.y);
      float sm = pFill(pBox(sp, vec2(sw, wb.y)), aa);
      float shade = pBox(sp + vec2(0.0, 0.065), vec2(sw + 0.045, wb.y + 0.02));
      col *= 1.0 - 0.36 * pFill(shade, aa + 0.045);
      h += 0.02 * sm * pFade(fp, 0.38);
      float slat = 0.72 + 0.28 * smoothstep(0.2, 0.5, abs(fract(wp.y / 0.065) - 0.5));
      slat = mix(0.86, slat, pFade(fp, 0.065));
      float rail = pFill(pBox(sp, vec2(sw - 0.054, wb.y - 0.06)), aa)
        * (1.0 - pFill(abs(sp.y) - 0.036, aa));
      float hinge = pBand(abs(sp.y), wb.y - 0.17, wb.y - 0.12, aa) * pFill(sp.x + sw - 0.27, aa);
      vec3 shutter = uAccent * mix(1.62, slat, rail);
      col = mix(col, mix(shutter, ${C('#252622')}, hinge), sm);
      rough = mix(rough, 0.7, sm);
    }
  #endif

  // Project the eye ray onto a frame 14 cm behind the wall. Clip the
  // projected window and its night glow to the opening at the wall plane.
  vec3 eye = normalize(cameraPosition - vProcW);
  vec3 right = cross(vec3(0.0, 1.0, 0.0), vProcWN);
  vec2 slope = vec2(dot(right, eye), eye.y) / max(0.29, dot(eye, vProcWN));
  vec2 inset = wp - 0.14 * slope;
  float reveal = pFill(pBox(wp, wb), aa);
  float insetD = pBox(inset, wb);
  vec3 lining = uTrim * mix(0.26, 0.68, smoothstep(0.0, 0.15, insetD));
  lining *= 0.56 + 0.44 * smoothstep(0.0, 0.18, wb.y - wp.y);
  vec3 pane = lining;
  float paneRough = rough;
  vec3 lamp = vec3(0.0);
  pWindow(inset, wb, PANES, aa, wr, wr2, WIN_FRAME, slope, pane, paneRough, lamp);
  float opening = pBox(wp, wb);
  col *= 0.55 + 0.45 * smoothstep(0.0, 0.075 + aa, abs(opening));
  col = mix(col, pane, reveal);
  rough = mix(rough, paneRough, reveal);
  emis += lamp * reveal;
  h -= reveal * 0.018 * pFade(fp, 0.45);

  // Sill with its own cast shadow
  vec2 sp2 = vec2(wp.x, wp.y + wb.y + 0.04);
  float sill = pFill(pBox(sp2, vec2(wb.x + 0.09, 0.035)), aa);
  col *= 1.0 - 0.3 * pFill(pBox(sp2 + vec2(0.0, 0.07), vec2(wb.x + 0.08, 0.04)), aa + 0.015) * (1.0 - sill);
  col = mix(col, ${C('#cfcbc2')}, sill);
  col *= 1.0 - 0.28 * pFill(pBox(sp2 + vec2(0.0, 0.13), vec2(wb.x + 0.05, 0.05)), aa + 0.05);
  h += 0.022 * sill * pFade(fp, 0.25);

  #if FLOWERS == 1
    // Window boxes per house on front/back lower floors only
    if (!isSideFace && fl < 1.5 && bSeed2 > 0.51) {
      // Window box of geraniums
      vec2 fb = vec2(wp.x, wp.y + wb.y - 0.02);
      float boxM = pFill(pBox(fb + vec2(0.0, 0.07), vec2(wb.x - 0.05, 0.075)), aa);
      col = mix(col, ${C('#553722')}, boxM);
      float fF = pFade(fp, 0.06);
      vec3 fv = pVoronoi(vec2(wp.x * 16.0 + wr * 9.0, fb.y * 16.0));
      float bush = pBand(fb.y, -0.02, 0.16 + 0.1 * pNoise(vec2(wp.x * 9.0, wr * 5.0)), aa + 0.01)
        * pBand(wp.x, -wb.x + 0.02, wb.x - 0.02, aa + 0.01);
      vec3 leaf = mix(${C('#1f4d26')}, ${C('#3f7d39')}, fv.z);
      vec3 petal = mix(${C('#d02f2f')}, ${C('#f06aa8')}, step(0.5, fract(wr * 5.0)));
      leaf = mix(leaf, petal, step(0.45, fv.z) * (1.0 - smoothstep(0.25, 0.46, fv.x)) * fF + 0.18 * (1.0 - fF));
      col = mix(col, leaf, bush);
      emis *= 1.0 - bush;
      rough = mix(rough, 1.0, bush);
    }
  #endif
} else if (isDoor) {
  vec2 dhs = vec2(0.5, min(1.05, flH * 0.5 - 0.1));
  vec2 dp = vec2(ub, vf - dhs.y);
  float dAll = pBox(dp, dhs);
  col = mix(col, uTrim * 0.92, pFill(dAll - 0.08, aa) * step(0.0, vf));
  float dm = pFill(dAll, aa);
  // Framed-and-panelled timber leaf
  vec3 wood = DOOR_COL * (0.82 + 0.36 * pNoise(vec2(dp.x * 9.0, dp.y * 1.2 + seed * 9.0)));
  wood *= 1.0 + (pNoise(vec2(dp.x * 140.0, dp.y * 6.0)) - 0.5) * 0.25 * pFade(fp, 0.012);
  vec2 pp = vec2(dp.x, dp.y + dhs.y * 0.42);
  float panel = pBox(pp, vec2(dhs.x - 0.13, dhs.y * 0.42));
  wood *= 1.0 - 0.4 * pBand(panel, -0.018, 0.012, aa);
  col = mix(col, wood, dm);
  rough = mix(rough, 0.62, dm);
  // Glazed upper light
  vec2 gp = vec2(dp.x, dp.y - dhs.y * 0.5);
  pWindow(gp, vec2(dhs.x - 0.15, dhs.y * 0.32), 2.0, aa, wr, 0.5, DOOR_COL * 0.7, vec2(0.0), col, rough, emis);
  // Brass lever handle
  float handle = pFill(pBox(dp - vec2(dhs.x - 0.1, -0.05), vec2(0.045, 0.014)), aa);
  col = mix(col, ${C('#c8a13a')}, handle);
  rough = mix(rough, 0.3, handle);
}

// ---- eaves band --------------------------------------------------------------
#if ARCH == 0
  // Parapet coping of the flat roof
  float coping = step(H - topBand, v);
  col = mix(col, ${C('#77746e')} * (0.85 + 0.3 * pNoise(uv2 * vec2(3.0, 40.0))), coping);
  col *= 1.0 - 0.3 * pBand(v, H - topBand - 0.09, H - topBand, aa + 0.02);
#elif ARCH == 1
  // Timber frieze boards under the eaves
  float frieze = step(H - topBand, v);
  float fz = 0.78 + 0.3 * pNoise(vec2(u * 1.3, v * 60.0));
  fz *= 1.0 - 0.3 * (1.0 - smoothstep(0.004, 0.012 + aa, abs(v - (H - topBand * 0.5))));
  col = mix(col, ${C('#63432a')} * fz, frieze);
  col *= 1.0 - 0.32 * pBand(v, H - topBand - 0.11, H - topBand, aa + 0.02);
  emis *= 1.0 - frieze;
#endif

// ---- plinth -------------------------------------------------------------------
float inPlinth = pFill(v - plinthH, aa);
if (inPlinth > 0.0) {
  // Coursed stone: random-length blocks, every other course offset
  // Fit full courses between the ground line and the cap.
  float ch = plinthH / max(1.0, floor(plinthH / PLINTH_COURSE + 0.5));
  float course = floor(v / ch);
  float fPl = pFade(fp, ch);
  float sx = u / (ch * 2.3) + 0.5 * mod(course, 2.0) + pHash(vec2(course, seed * 9.0));
  vec2 sid = vec2(floor(sx), course);
  float sr = mix(0.5, pHash(sid + seed * 57.0), fPl);
  vec3 stone = mix(PLINTH_A, PLINTH_B, sr);
  stone *= 1.0 + (pNoise(uv2 * 26.0 + sr * 40.0) - 0.5) * 0.36 * pFade(fp, 0.054);
  float bevel = fract(v / ch);
  stone *= mix(1.0, 0.77 + 0.36 * smoothstep(0.06, 0.27, bevel) + 0.19 * smoothstep(0.7, 0.96, bevel), fPl);
  float jd = min((0.5 - abs(fract(sx) - 0.5)) * ch * 2.3, (0.5 - abs(fract(v / ch) - 0.5)) * ch);
  float mortar = 1.0 - smoothstep(0.006, 0.012 + fp, jd);
  stone = mix(stone, ${C('#45433f')}, mix(0.18, mortar * 0.85, fPl));
  // Rising damp and moss low down
  stone = mix(stone, ${C('#3f4a33')}, (1.0 - smoothstep(0.0, 0.25, v)) * 0.4 * pNoise(vec2(u * 2.0, 5.0)));
  // Door steps
  if (isDoor) {
    float stepM = pBand(ub, -0.75, 0.75, aa);
    vec3 stepC = ${C('#9a968e')} * (0.8 + 0.2 * step(0.5, fract(v / (plinthH * 0.5))));
    stone = mix(stone, stepC * (0.9 + 0.2 * pNoise(uv2 * 30.0)), stepM);
  }
  // Drip ledge capping the plinth
  float ledge = pBand(v, plinthH - 0.06, plinthH, aa);
  stone = mix(stone, ${C('#8d8a82')}, ledge);
  col = mix(col, stone, inPlinth);
  rough = mix(rough, 1.05, inPlinth);
  h = mix(h, smoothstep(0.0, 0.02, jd) * 0.006 * fPl, inPlinth);
  emis *= 1.0 - inPlinth;
}
col *= 1.0 - 0.22 * pBand(v, plinthH, plinthH + 0.05, aa + 0.01);
#if OPENINGS == 1
  // A zinc downpipe at each end of the long elevations. Its fixing
  // collars, cylindrical shading and contact shadow fade at distance.
  float endDist = min(u, W - u);
  if (!isSideFace && endDist < 0.72) {
    float px = endDist - 0.32;
    float pipe = pFill(abs(px) - 0.064, aa) * pFade(fp, 0.6);
    float collar = pFill(abs(fract(v / 1.8) - 0.5) - 0.018, aa / 1.8);
    float shine = 1.0 - smoothstep(0.0, 0.055 + aa, abs(px + 0.017));
    col *= 1.0 - 0.43 * pFill(abs(px - 0.055) - 0.1, aa + 0.048) * pFade(fp, 0.8);
    vec3 zinc = mix(${C('#343435')}, ${C('#939696')}, shine) * (1.0 - 0.46 * collar);
    col = mix(col, zinc, pipe);
    rough = mix(rough, 0.42, pipe);
    h += 0.055 * pipe * (0.5 + 0.5 * shine);
  }
#endif
// Grounding shade where the wall meets the lawn
col *= 0.55 + 0.45 * smoothstep(0.0, 0.6, v);
// The underside of the roof overhang shields the top of the wall.
col *= 0.49 + 0.51 * smoothstep(0.03, 0.46, H - v);

// Top and bottom faces are never seen as elevations
float isCap = step(0.5, an.y);
pCol = mix(col, uWall * 0.6, isCap);
pRough = mix(rough, 1.0, isCap);
pH = h * (1.0 - isCap);
pEmis = emis * (1.0 - isCap);
`;

// A vertical receiver sees a strip of sky hidden by the overhang and a
// strip of nearby ground below it. The cosine-weighted fraction for a strip
// of depth d at separation h is proportional to 1 - h / hypot(h, d).
// Apply this only to the diffuse fill. Keep the existing narrow contact
// bands, direct lights, specular highlights and window emission separate.
const FACADE_INDIRECT = /* glsl */ `
if (deck.bounce > 0.0 && abs(vProcN.y) < 0.5) {
  float height = vProcI.y;
  float above = max(0.0, vProcL.y + height * 0.5);
  float below = max(0.0, height - above);
  #if ARCH == 0
    float lip = 0.14; // flat parapet
  #else
    float span = abs(vProcN.x) > 0.5 ? vProcI.x : vProcI.z;
    float lip = clamp(0.065 * span, 0.33, 1.1);
  #endif
  float shelter = 1.0 - below * inversesqrt(below * below + lip * lip);
  vec3 openFill = reflectedLight.indirectDiffuse;
  reflectedLight.indirectDiffuse *= 1.0 - deck.bounce * shelter * vec3(0.56, 0.64, 0.72);

  #if NUM_DIR_LIGHTS > 0
    float strip = 1.0 - above * inversesqrt(above * above + 12.25);
    float litYard = smoothstep(-0.35, 0.2, dot(vProcWN, deck.sun));
    float sun = max(0.0, deck.sun.y) * vvTransmission * litYard;
    vec3 incoming = openFill * smoothstep(0.0, 0.35, deck.sun.y) * 0.47
      + BRDF_Lambert(material.diffuseColor) * directionalLights[0].color * sun;
    vec3 ground = mix(vec3(0.145, 0.157, 0.055), vec3(0.44, 0.49, 0.55), deck.snow);
    float weight = strip * smoothstep(0.05, 0.75, above) * smoothstep(0.18, 0.55, roughnessFactor);
    reflectedLight.indirectDiffuse += incoming * ground * weight * deck.bounce;
  #endif
}
`;

export interface FacadeOptions {
  arch: FacadeArch;
  wall: string;
  trim?: string;
  accent?: string;
  shutters?: boolean;
  /** false = bare wall finish only, for buildings that model their own windows and doors. */
  openings?: boolean;
  /** Size in metres when the wall mesh is a real-size box rather than a scaled unit instance. */
  dims?: THREE.Vector3;
}

export function createFacadeMaterial(opts: FacadeOptions): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    emissive: 0xffe4a0,
    emissiveIntensity: 0.04,
    roughness: 0.84,
    metalness: 0.02,
  });
  const arch = opts.arch === 'kostka' ? 0 : opts.arch === 'beskidzki' ? 1 : 2;
  const shutters = opts.shutters ? 1 : 0;
  const openings = opts.openings === false ? 0 : 1;
  const defines: Record<string, number | string> = {
    ARCH: arch,
    OPENINGS: openings,
    SHUTTERS: shutters,
    FLOWERS: arch === 0 ? 0 : 1,
    BAY_W: arch === 0 ? '4.2' : arch === 1 ? '3.9' : '3.8',
    WIN_HW: arch === 0 ? '0.92' : arch === 1 ? '0.74' : '0.64',
    PANES: arch === 0 ? '3.0' : '2.0',
    WIN_FRAME: arch === 2 ? C('#f1ebde') : C('#f2f2ef'),
    DOOR_COL: arch === 0 ? C('#6d5236') : arch === 1 ? C('#5c3820') : C('#4f321c'),
    PLINTH_COURSE: arch === 0 ? '0.23' : '0.19',
    PLINTH_A: arch === 0 ? C('#4d4c4a') : arch === 1 ? C('#665f56') : C('#4f4b46'),
    PLINTH_B: arch === 0 ? C('#75726d') : arch === 1 ? C('#94897a') : C('#6e6860'),
  };
  return proceduralize(mat, {
    key: `facade-${arch}-${shutters}-${openings}`,
    pars: FACADE_PARS,
    body: FACADE_BODY,
    indirect: FACADE_INDIRECT,
    defines,
    emissive: true,
    dims: opts.dims,
    uniforms: {
      uWall: { value: new THREE.Color(opts.wall) },
      uTrim: { value: new THREE.Color(opts.trim ?? '#f3f1ea') },
      uAccent: { value: new THREE.Color(opts.accent ?? '#5c3b24') },
    },
  });
}

/**
 * Gable triangles (szczyty): vertical weatherboards under a barge board, with an attic window
 * where the triangle is wide enough for one. Geometry: apex at y = 1, base z = -0.5..0.5.
 */
const GABLE_BODY = /* glsl */ `
vec3 S = vProcI.xyz;
float seed = vProcI.w;
float side = sign(vProcN.x);
float u = vProcL.z;
float v = vProcL.y;
float H = S.y;
vec2 uv2 = vec2(u, v);
float fp = pFoot(uv2);
float aa = fp * 0.7;

// Board-and-batten gables. Narrow boards form a pair under each cover strip.
float bwd = 0.18;
float board = floor(u / bwd);
float across = max(fwidth(u), 0.00001);
float fBd = pFade(across, bwd);
float br = mix(0.5, pHash(vec2(board, seed * 63.0 + side)), fBd);
vec3 col = uWall * (0.78 + 0.62 * br) * (0.88 + 0.32 * pHash(vec2(seed * 517.0, 3.3)));
float grain = pNoise(vec2(u * 29.0, v * 1.8 + br * 20.0));
col *= 1.0 + (grain - 0.5) * 0.36 * pFade(across, 0.065);
float seam = (0.5 - abs(fract(u / bwd) - 0.5)) * bwd;
col *= 1.0 - 0.5 * (1.0 - smoothstep(0.004, 0.01 + fp, seam)) * fBd;
float h = smoothstep(0.0, 0.012, seam) * 0.006 * fBd;
float battenX = (fract(u / (2.0 * bwd) + 0.5) - 0.5) * (2.0 * bwd);
float battenFade = pFade(across, 2.0 * bwd);
float coverStrip = pLine(abs(battenX), 0.032, across) * battenFade;
float shade = pLine(abs(battenX - 0.046), 0.022, across) * battenFade;
col = mix(col * (1.0 - 0.46 * shade), uWall * (1.26 + 0.16 * br), coverStrip);
h += 0.021 * coverStrip;
float rough = 1.0;
vec3 emis = vec3(0.0);

// Distance in from the sloping roof edge: barge board, then the overhang's shadow
float halfBase = S.z * 0.5;
float dEdge = (halfBase * (1.0 - v / H) - abs(u)) * H / length(vec2(H, halfBase));
col *= 0.58 + 0.42 * smoothstep(0.1, 0.7, dEdge);
col = mix(col, uTrim * 0.62, pFill(dEdge - 0.15, aa));
// Horizontal sill beam and the shadow below the attic window.
col = mix(col, uWall * 0.56, pFill(v - 0.15, aa));
col *= 1.0 + 0.28 * pBand(v, 0.15, 0.19, aa);

// Attic window
#ifdef USE_COLOR
  bool balcony = vColor.r > 0.5;
#else
  bool balcony = false;
#endif
vec2 wb = balcony ? vec2(0.64, 0.98) : vec2(0.42, 0.5);
float wy = balcony ? 1.035 : 1.0;
if (balcony || halfBase * (1.0 - (wy + wb.y) / H) > wb.x + 0.5) {
  vec2 wp = vec2(u, v - wy);
  float wr = pHash(vec2(seed * 311.0, side * 3.0 + 5.0));
  float frame = pBox(wp, wb + 0.09);
  col *= 1.0 - 0.46 * pFill(pBox(wp + vec2(0.0, 0.08), wb + 0.13), aa + 0.04);
  float casing = pFill(frame, aa);
  col = mix(col, uTrim, casing);
  h = mix(h, 0.034 * pFade(fp, 0.5), casing);
  pWindow(wp, wb, 2.0, aa, wr, pHash(vec2(wr, 9.1)), ${C('#f2f2ef')}, col, rough, emis);
}

pCol = col;
pRough = rough;
pH = h;
pEmis = emis;
`;

export function createGableMaterial(wall: string, trim = '#f3f1ea'): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    emissive: 0xffe4a0,
    emissiveIntensity: 0.04,
    roughness: 0.84,
  });
  return proceduralize(mat, {
    key: 'gable',
    vertexColorIsMask: true,
    pars: FACADE_PARS,
    body: GABLE_BODY,
    emissive: true,
    uniforms: {
      uWall: { value: new THREE.Color(wall) },
      uTrim: { value: new THREE.Color(trim) },
      uAccent: { value: new THREE.Color('#000000') },
    },
  });
}

/** Stretcher-bond brickwork on a scaled unit box (chimney stacks). */
const BRICK_BODY = /* glsl */ `
vec3 an = abs(vProcN);
vec2 m = an.y > 0.5 ? vProcL.xz : vec2(an.x > 0.5 ? vProcL.z : vProcL.x, vProcL.y);
float fp = pFoot(m);
vec2 bs = vec2(0.25, 0.075);
float fB = pFade(fp, bs.y);
vec2 q = m / bs;
q.x += 0.5 * mod(floor(q.y), 2.0);
float rnd = mix(0.5, pHash(floor(q) + vProcI.w * 37.0), fB);
vec2 dE = (0.5 - abs(fract(q) - 0.5)) * bs;
float dj = min(dE.x, dE.y);
vec3 col = mix(${C('#7a3d2e')}, ${C('#a45a41')}, rnd);
col = mix(col, ${C('#5a3a30')}, step(0.85, rnd) * fB);
col *= 0.85 + 0.3 * pNoise(m * 40.0);
float mortar = 1.0 - smoothstep(0.005, 0.01 + fp, dj);
col = mix(col, ${C('#a39c90')}, mix(0.2, mortar * 0.9, fB));
// Soot towards the pot, concrete cap on top
col *= 1.0 - 0.45 * smoothstep(0.25, 0.7, vProcL.y / vProcI.y + 0.5 - 0.5 * an.y);
col = mix(col, ${C('#6f6b64')}, step(0.5, an.y));
pCol = col;
pH = smoothstep(0.0, 0.01, dj) * 0.004 * fB * (1.0 - step(0.5, an.y));
`;

export function createBrickMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  return proceduralize(mat, { key: 'brick', body: BRICK_BODY });
}

/**
 * Coursed stone foundation / podmurówka on a scaled unit box.
 * Courses align to the top edge so stepped hillside basements blend seamlessly under house walls.
 */
const FOUNDATION_BODY = /* glsl */ `
vec3 S = vProcI.xyz;
float seed = vProcI.w;
vec3 an = abs(vProcN);
float u = an.x > 0.5 ? -vProcL.z * sign(vProcN.x) : vProcL.x * sign(vProcN.z);
float vTop = S.y * 0.5 - vProcL.y;
vec2 uv2 = vec2(u, vTop);
float fp = pFoot(uv2);
float aa = fp * 0.7;

float ch = 0.21;
float course = floor(vTop / ch);
float fPl = pFade(fp, ch);
float sx = u / (ch * 2.3) + 0.5 * mod(course, 2.0) + pHash(vec2(course, seed * 9.0));
vec2 sid = vec2(floor(sx), course);
float sr = mix(0.5, pHash(sid + seed * 57.0), fPl);
vec3 stone = mix(${C('#524f4a')}, ${C('#948978')}, sr);
stone *= 1.0 + (pNoise(uv2 * 26.0 + sr * 40.0) - 0.5) * 0.36 * pFade(fp, 0.054);
float bevel = 1.0 - fract(vTop / ch);
stone *= mix(1.0, 0.77 + 0.36 * smoothstep(0.06, 0.27, bevel) + 0.19 * smoothstep(0.7, 0.96, bevel), fPl);
float jd = min((0.5 - abs(fract(sx) - 0.5)) * ch * 2.3, (0.5 - abs(fract(vTop / ch) - 0.5)) * ch);
float mortar = 1.0 - smoothstep(0.006, 0.012 + fp, jd);
stone = mix(stone, ${C('#45433f')}, mix(0.18, mortar * 0.85, fPl));
// Subtle dampness & moss further down the hillside wall
stone = mix(stone, ${C('#3f4a33')}, smoothstep(0.5, 2.2, vTop) * 0.32 * pNoise(vec2(u * 1.6, vTop * 0.9 + 5.0)));
// Concrete coping cap along the top edge and on the horizontal stepped ledge
float capBand = pBand(vTop, 0.0, 0.07, aa);
stone = mix(stone, ${C('#8d8a82')}, capBand);
stone *= 1.0 - 0.22 * pBand(vTop, 0.07, 0.14, aa + 0.01);

float isCap = step(0.5, an.y);
vec3 capCol = ${C('#848078')} * (0.9 + 0.2 * pNoise(vProcL.xz * 14.0));
pCol = mix(stone, capCol, isCap);
pRough = mix(1.0, 0.92, isCap);
pH = smoothstep(0.0, 0.02, jd) * 0.006 * fPl * (1.0 - isCap) * (1.0 - capBand);
`;

export function createFoundationMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.02 });
  return proceduralize(mat, { key: 'foundation', body: FOUNDATION_BODY });
}

// ---------------------------------------------------------------------------
// Terrain
// ---------------------------------------------------------------------------

/**
 * Meadow, strip fields, forest floor and shore sand, all generated in world metres. Which one
 * shows where still comes from the land-cover map (uLandcover: R = field, G = woodland).
 * Vertex colour is a mask: r = sand, g = lakebed, b = darkening on steep / high ground.
 */
export const TERRAIN_BODY = /* glsl */ `
vec2 w = vProcW.xz;
float fp = pFoot(w);
// Land cover is real data everywhere: OpenStreetMap at 12.5 m over the whole streamed terrain
// (basin-landcover.png), refined in the Zarzecze core by the finer LiDAR/orthophoto map (2.3 m).
// Same channels, same ground shading: only the data's resolution differs.
vec2 tuv = vec2(w.x / uTerrainSize + 0.5, 0.5 - w.y / uTerrainSize);
float coreDetail =
  smoothstep(0.0, 0.04, tuv.x) * smoothstep(1.0, 0.96, tuv.x) *
  smoothstep(0.0, 0.04, tuv.y) * smoothstep(1.0, 0.96, tuv.y);
vec2 ctuv = clamp(tuv, 0.002, 0.998);
vec3 coreLc = texture2D(uLandcover, ctuv).rgb;
vec3 coreTint = texture2D(uTint, ctuv).rgb * 2.0;
vec3 basinLc = texture2D(uBasinLandcover, clamp((w - uBasinRect.xy) / uBasinRect.zw, 0.0005, 0.9995)).rgb;
vec3 lc = mix(basinLc, coreLc, coreDetail);
// Meadow colour: measured from the orthophoto in the core; elsewhere the same range of greens
// varied by soil moisture (low noise) and exposure (height above the lake)
vec3 basinTint = vec3(0.94, 1.0, 0.93) + vec3(0.06, 0.03, 0.05) * (pFbm(w / 260.0 + 9.0) - 0.5) * 2.0;
basinTint *= 1.0 - 0.06 * smoothstep(120.0, 400.0, vProcW.y);
vec3 tint = mix(basinTint, coreTint, coreDetail);

float n1 = pFbm(w / 55.0);
float n2 = pFbm(w / 8.0 + 13.0);
float n3 = pFbm(w / 1.1 + 71.0);
float fFine = pFade(fp, 0.04);
float fMid = pFade(fp, 0.6);

// ---- meadow ----
vec3 grass = mix(${C('#354e28')}, ${C('#708944')}, smoothstep(0.27, 0.73, 0.48 * n1 + 0.52 * n2));
grass = mix(grass, ${C('#ac9a50')}, smoothstep(0.49, 0.78, pFbm(w / 23.0 + 40.0)) * 0.56);   // drier sward
grass = mix(grass, ${C('#2f5c33')}, smoothstep(0.58, 0.8, pFbm(w / 3.0 + 90.0)) * 0.35 * fMid);  // clover
// Tussocks: soft clumps a hand-span across
float tuft = (pFbm(w * 3.8 + 7.0) - 0.5) * fMid;
grass *= 1.0 + tuft * 1.12;
// Blades: short streaks lying three ways, so the sward has no grain direction
float blades = max(
  pNoise(vec2(w.x * 150.0, w.y * 26.0)),
  max(
    pNoise(vec2(dot(w, vec2(0.5, 0.866)) * 150.0, dot(w, vec2(-0.866, 0.5)) * 26.0) + 37.0),
    pNoise(vec2(dot(w, vec2(-0.5, 0.866)) * 150.0, dot(w, vec2(0.866, 0.5)) * 26.0) + 91.0)
  )
);
grass *= 1.0 + (blades - 0.72) * 0.38 * fFine;
grass = mix(grass, ${C('#5b4a33')}, smoothstep(0.3, 0.16, n3) * 0.4 * fMid);                 // bare earth
grass *= tint;

// ---- strip fields: each parcel has its own crop and ploughing direction ----
vec3 parcel = pVoronoi(w / 85.0 + 3.0);
float pa = floor(parcel.z * 5.0) * 0.62 + 0.3;
float crop = fract(parcel.z * 7.31);
float rows = dot(w, vec2(cos(pa), sin(pa)));
float rowW = 0.72;
float fRow = pFade(fp, rowW * 0.5);
float fur = 0.5 + 0.5 * cos(6.2832 * rows / rowW);
fur = mix(0.5, fur, fRow);
float clod = pNoise(w * 9.0);
vec3 field;
if (crop < 0.4) {
  field = mix(${C('#8a6c40')}, ${C('#d6bd7e')}, fur);                                       // stubble
  field *= 1.0 + (pNoise(vec2(rows * 60.0, dot(w, vec2(-sin(pa), cos(pa))) * 9.0)) - 0.5) * 0.4 * fFine;
} else if (crop < 0.7) {
  field = mix(${C('#3f3122')}, ${C('#77604a')}, fur) * (0.8 + 0.4 * clod);                   // ploughed
} else {
  vec3 soil = ${C('#5b4833')} * (0.85 + 0.3 * clod);
  float leafy = smoothstep(0.35, 0.7, fur + (pNoise(w * 5.0) - 0.5) * 0.5 * fRow);
  field = mix(soil, mix(${C('#3f7a30')}, ${C('#73a548')}, n3), mix(0.6, leafy, fRow));    // row crop
}
// Tractor tramlines and headland wear
float tram = abs(abs(fract(rows / 13.0) - 0.5) * 13.0 - 5.6);
field *= 1.0 - 0.22 * (1.0 - smoothstep(0.12, 0.3 + fp, tram));
field *= 0.82 + 0.36 * n2;
field = mix(field, ${C('#7d6a4a')}, (1.0 - smoothstep(0.0, 0.03, parcel.y)) * 0.5);
float furH = fur * 0.07 * fRow;

// ---- woodland floor ----
vec3 litter = pVoronoi(w * 15.0);
float fLit = pFade(fp, 0.07);
vec3 forest = mix(${C('#2a2a1c')}, ${C('#57452a')}, mix(0.45, litter.z, fLit));
forest = mix(forest, ${C('#6b5a34')}, step(0.82, litter.z) * fLit * 0.7);
forest *= 1.0 - 0.3 * smoothstep(0.1, 0.0, litter.y) * fLit;
forest = mix(forest, ${C('#3c5a2b')}, smoothstep(0.5, 0.72, n2) * 0.7);                     // moss
forest *= 0.75 + 0.5 * n3;
// Beyond the streamed forest's reach the floor is seen from above through the trees: a canopy of
// crowns (clumps a few metres across), the colour the distant relief continues with
float camDist = distance(vProcW, cameraPosition);
float canopyMix = smoothstep(uCanopyNear, uCanopyNear * 1.35, camDist);
vec3 canopy = mix(${C('#1d3a22')}, ${C('#3b6634')}, smoothstep(0.25, 0.8, pFbm(w / 5.5 + 31.0)));
canopy *= 0.78 + 0.34 * pFbm(w / 2.2 + 5.0);
canopy = mix(canopy, ${C('#294a2c')}, smoothstep(220.0, 520.0, vProcW.y) * 0.5);
forest = mix(forest, canopy, canopyMix);

// ---- shore sand ----
vec3 sand = ${C('#d4c197')} * (0.86 + 0.26 * pFbm(w / 2.4));
sand *= 1.0 + (pNoise(w * 260.0) - 0.5) * 0.3 * pFade(fp, 0.008);
float ripple = sin(w.y * 26.0 + 5.0 * pNoise(w * 0.9));
sand *= 1.0 + 0.05 * ripple * pFade(fp, 0.12);
sand = mix(sand, ${C('#8f8468')}, smoothstep(0.55, 0.75, pNoise(w * 6.0)) * 0.25);           // shingle
sand = mix(sand, sand * 0.6, smoothstep(0.0, 0.35, vColor.g));                               // wet at the waterline

// Ragged borders between cover types instead of a blurred gradient
float edge = n3 - 0.5;
float fieldM = smoothstep(0.42, 0.58, lc.r + edge * 0.3);
float forestM = smoothstep(0.35, 0.65, lc.g + edge * 0.4);
vec3 ground = mix(grass, field, fieldM);
ground = mix(ground, forest, forestM);

ground *= 1.0 - 0.3 * vColor.b;
ground = mix(ground, sand, vColor.r);
ground = mix(ground, vec3(0.045, 0.11, 0.13), vColor.g);
float cover = uSnow * (1.0 - vColor.g) * smoothstep(0.28, 0.85, vProcWN.y);
vec3 powder = vec3(0.76, 0.84, 0.93) * (0.78 + 0.30 * n3 - 0.18 * forestM - 0.16 * vColor.b);
pCol = mix(ground, powder, cover * (0.9 + 0.1 * n3));
// Ambient occlusion at the base of walls and trunks. Ease the window out
// before its centre moves, including when a camera looks across its corners.
vec2 localUV = (w - uContactWindow.xy) * uContactWindow.z;
float edgeDist = max(abs(localUV.x), abs(localUV.y));
if (uContactWindow.z > 0.0 && edgeDist < 0.5) {
  vec4 yard = texture2D(uContact, localUV + 0.5) * (1.0 - smoothstep(0.31, 0.5, edgeDist));
  float shade = yard.r;
  // Cut turf around homes, a dark soil border and the worn strip to the
  // road. Snow buries the wear, lakebed and sand retain their own materials.
  float turf = (1.0 - cover) * (1.0 - vColor.g) * (1.0 - vColor.r);
  vec3 lawn = mix(${C('#45672f')}, ${C('#85a555')}, 0.52 * n2 + 0.48 * n3);
  lawn *= 1.0 + 0.55 * tuft + 0.08 * cos(3.2 * rows) * fMid;
  vec3 soil = mix(${C('#503c29')}, ${C('#93754d')}, n3);
  vec3 track = mix(${C('#967751')}, ${C('#d0b183')}, 0.5 * n2 + 0.5 * n3);
  track *= 1.0 + 0.4 * (clod - 0.5) * pFade(fp, 0.2);
  pCol = mix(pCol, lawn, 0.75 * yard.b * turf);
  pCol = mix(pCol, soil, smoothstep(0.23, 0.75, yard.a + 0.36 * edge) * turf);
  pCol = mix(pCol, track, smoothstep(0.05, 0.82, yard.g * (1.0 + 0.36 * edge)) * turf);
  pCol *= 1.0 - vec3(1.0, 0.96, 0.86) * shade * (1.0 - vColor.g);
}

// Heights in metres. Only the lighting normal changes. Fade fine features
// before they shimmer and let snow fill furrows and cover the leaf litter.
float hummock = (n3 - 0.5) * fMid;
float meadowH = 0.044 * tuft + 0.055 * hummock + 0.003 * (blades - 0.72) * fFine;
float litterH = 0.055 * hummock + 0.009 * (litter.z - 0.5) * fLit;
float landH = mix(mix(meadowH, furH, fieldM), litterH, forestM);
landH = mix(landH, 0.004 * ripple * pFade(fp, 0.22), vColor.r);
pH = mix(landH, 0.024 * hummock, cover) * (1.0 - vColor.g);
`;

// ---------------------------------------------------------------------------
// Lake
// ---------------------------------------------------------------------------

/**
 * Wind ripples as a travelling height field (so the sun glints off them), with the surface
 * turning from deep water colour underfoot to reflected sky towards the horizon.
 */
const WATER_BODY = /* glsl */ `
vec2 w = vProcW.xz;
float fp = pFoot(w);
float t = uProcTime;
float swell = pNoise(w * 0.22 + vec2(t * 0.12, t * 0.07));
float r1 = pNoise(w * 0.9 + vec2(t * 0.42, t * 0.23));
float r2 = pNoise(w * 2.6 + vec2(-t * 0.5, t * 0.34));
float r3 = pNoise(w * 7.5 + vec2(t * 0.7, -t * 0.6));
// Gusts: patches of ruffled water drifting across calmer ones
float gust = smoothstep(0.3, 0.75, pFbm(w * 0.035 + vec2(t * 0.02, 0.0)));
float fR2 = pFade(fp, 0.38);
float fR3 = pFade(fp, 0.13);
pH = (swell * 0.1 + r1 * 0.05 * pFade(fp, 1.1) + (r2 * 0.018 * fR2 + r3 * 0.006 * fR3) * (0.35 + 0.65 * gust));

vec3 V = normalize(vViewPosition);
float ndv = clamp(abs(dot(V, normalize(vNormal))), 0.0, 1.0);
float fres = pow(1.0 - ndv, 3.0);
pCol = vec3(0.72 + 0.4 * swell + 0.12 * (r1 - 0.5)) * (0.9 + 0.2 * gust) * (1.0 - 0.6 * fres);
// Mirror of the sky at grazing angles, broken up by the ripples
pEmis = uProcSky * fres * (0.5 + 0.2 * (r1 - 0.5) * pFade(fp, 1.1) + 0.12 * (r2 - 0.5) * fR2);
// Break broad highlights into small facets close to the camera. Flatten
// them into the existing distant reflection as the pixel footprint grows.
pRough = 1.0 + 0.9 * gust + (r2 - 0.68) * 1.05 * fR2;
pCol *= mix(vec3(0.55, 0.94, 0.88), vec3(1.0), fres);
`;

export function createWaterMaterial(
  params: THREE.MeshStandardMaterialParameters,
  opts?: { lakeWaves?: boolean }
): THREE.MeshStandardMaterial {
  const uniforms = {
    uProcTime: { value: 0 },
    uProcSky: { value: new THREE.Color(0x7cc4f5) },
  };
  // Jezioro Żywieckie's long swell runs on the game clock (uWaveTime) and must match
  // lakeWaveAt() in lakeWater.ts exactly — boats and swimmers stand on the CPU formula,
  // the rendered surface on this GPU copy of it.
  const waveTime = { value: 0 };
  const mat = proceduralize(new THREE.MeshStandardMaterial(params), {
    key: opts?.lakeWaves ? 'water-lake' : 'water',
    pars: /* glsl */ `
      uniform float uProcTime;
      uniform vec3 uProcSky;`,
    body: WATER_BODY,
    uniforms: opts?.lakeWaves ? { ...uniforms, uWaveTime: waveTime } : uniforms,
    emissive: 'add',
    vertexPars: opts?.lakeWaves ? /* glsl */ `uniform float uWaveTime;` : undefined,
    vertex: opts?.lakeWaves
      ? /* glsl */ `
  transformed.y += sin(position.x * 0.045 + uWaveTime * 1.4) * 0.14
                 + cos(position.z * 0.038 + uWaveTime * 1.1) * 0.12;`
      : undefined,
  });
  mat.onBeforeRender = (_renderer, scene) => {
    uniforms.uProcTime.value = (performance.now() / 1000) % 3600;
    if (scene.background instanceof THREE.Color) uniforms.uProcSky.value.copy(scene.background);
  };
  mat.userData.lakeSurface = true;
  if (opts?.lakeWaves) mat.userData.waveTime = waveTime;
  return mat;
}
