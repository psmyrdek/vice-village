import type * as THREE from 'three';

// Shared by scenery already in view and materials created later by streaming.
export const snowCover = { value: 0 };

/** Upward faces catch snow, `share` of their colour under full cover. Keep the underlying texture, lighting and alpha cutouts. */
export function dustWithSnow(mat: THREE.MeshStandardMaterial, share = 0.84): void {
  const compile = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => `${key}:snow${share}`;
  mat.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.uniforms.uSnow = snowCover;
    shader.vertexShader = 'varying float vCatch;\n' + shader.vertexShader.replace(
      '#include <defaultnormal_vertex>',
      `#include <defaultnormal_vertex>
      vCatch = smoothstep(0.06, 0.78, inverseTransformDirection(transformedNormal, viewMatrix).y);`
    );
    shader.fragmentShader = 'uniform float uSnow; varying float vCatch;\n' + shader.fragmentShader.replace(
      '#include <alphamap_fragment>',
      `#include <alphamap_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.73, 0.82, 0.93), ${share.toFixed(2)} * uSnow * vCatch);`
    );
  };
}
