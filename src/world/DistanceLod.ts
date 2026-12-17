import * as THREE from 'three';
import { QUALITY } from '../quality';

/**
 * Unified Distance-LOD & Screen-Door Dither System for the entire map.
 *
 * One coherent optimization + visual-smoothness layer shared by every scenery system (core trees,
 * streamed forest, bushes, reeds, MTB trail forest, street furniture):
 *  - 100% opaque pipeline (full depth-write, early-Z, MSAA, shadows and height fog — zero
 *    transparent alpha-blend sorting or fill-rate penalty on mobile).
 *  - Interleaved Gradient Noise (IGN) screen-door dissolve across smooth distance bands.
 *  - Complementary LOD layers (e.g. TreeLod near/far) sample the exact same screen-space noise,
 *    so one layer dissolves out on the exact pixels the next dissolves in.
 *  - Instanced meshes collapse vertices to vec3(0) in the vertex shader once past their fade-out
 *    distance (zero fragment cost).
 */

const MOBILE = QUALITY.name === 'mobile';

/** Centralized distance-LOD budgets for every scenery class across desktop & mobile tiers. */
export const LOD_DISTANCES = {
  treeNear: MOBILE ? 170 : 260,
  treeNearBlend: MOBILE ? 24 : 32,
  treeThinStart: MOBILE ? 280 : 400,
  treeThinEnd: MOBILE ? 440 : 600,
  treeFar: MOBILE ? 680 : 950,
  treeFarFade: MOBILE ? 120 : 160,
  bush: { start: MOBILE ? 150 : 220, end: MOBILE ? 230 : 330 },
  reed: { start: MOBILE ? 130 : 190, end: MOBILE ? 200 : 280 },
  furniture: { start: MOBILE ? 260 : 380, end: MOBILE ? 380 : 540 },
} as const;

/** Screen-space Interleaved Gradient Noise in [0, 1). Smooth under MSAA and camera motion. */
export const DITHER_GLSL = /* glsl */ `
float vvDither( vec2 fc ) {
  return fract( 52.9829189 * fract( dot( fc, vec2( 0.06711056, 0.00583715 ) ) ) );
}
`;

export interface DistanceFadeOptions {
  /** Distance (m) from camera XZ where fade-out begins. */
  start: number;
  /** Distance (m) from camera XZ where the object is completely gone. */
  end: number;
  /** Unique shader cache suffix. */
  key: string;
  /**
   * true (default): instanced mesh — measures instance origin distance and collapses vertices
   * to vec3(0) once past `end` (zero fragment cost).
   * false: non-instanced merged mesh — measures per-vertex world XZ distance.
   */
  instanced?: boolean;
}

/**
 * Patches a MeshStandardMaterial with smooth screen-door IGN distance fade-out.
 * Safely chains onto any existing `onBeforeCompile` / `customProgramCacheKey` (e.g. snow cover
 * or wind sway).
 */
export function applyDistanceFade(mat: THREE.MeshStandardMaterial, opts: DistanceFadeOptions): void {
  const { start, end, key, instanced = true } = opts;
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey();
  const uStart = { value: start };
  const uEnd = { value: end };
  mat.customProgramCacheKey = () => `${prevKey}:df-${key}`;
  mat.onBeforeCompile = function (shader, renderer) {
    prevCompile.call(this, shader, renderer);
    shader.uniforms.uDfStart = uStart;
    shader.uniforms.uDfEnd = uEnd;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
uniform float uDfStart;
uniform float uDfEnd;
varying float vDfFade;`
      )
      .replace(
        '#include <begin_vertex>',
        instanced
          ? /* glsl */ `#include <begin_vertex>
vDfFade = 0.0;
#ifdef USE_INSTANCING
{
  vec3 vvObj = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  float vvD = distance( vvObj.xz, cameraPosition.xz );
  if ( vvD >= uDfEnd ) {
    transformed = vec3( 0.0 );
    vDfFade = 1.0;
  } else if ( vvD > uDfStart ) {
    vDfFade = smoothstep( uDfStart, uDfEnd, vvD );
  }
}
#endif`
          : /* glsl */ `#include <begin_vertex>
{
  vec3 vvObj = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
  vDfFade = smoothstep( uDfStart, uDfEnd, distance( vvObj.xz, cameraPosition.xz ) );
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying float vDfFade;
${DITHER_GLSL}`
      )
      .replace(
        '#include <alphatest_fragment>',
        /* glsl */ `if ( vDfFade > 0.001 && vvDither( gl_FragCoord.xy ) < vDfFade ) discard;
#include <alphatest_fragment>`
      );
  };
}
