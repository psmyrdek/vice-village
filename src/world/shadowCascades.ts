import * as THREE from 'three';

/**
 * The sun is two directional lights so that it can have two shadow maps: a sharp one 92 m wide
 * round the mover and a coarse one 370 m wide. Left to three, each light is shaded by its own map
 * alone, and the shadows change on two hard square edges that travel with the car: past 46 m
 * only the far light's 26 % of the sun was still in shadow, past 185 m nothing was. Driving,
 * shadows popped in at both.
 *
 * Here both lights are shaded by one shadow: the sharp map near by, blended into the coarse one
 * over the last metres of the sharp one, and the coarse one faded out before its own edge. The
 * strength is the same at every distance. A pixel outside the blend reads one map, not two.
 *
 * Installed once, before the first shader compiles (main.ts). With one of the two switched off
 * (feature switches) three's own code runs.
 */
export function installShadowCascades(): void {
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  const loop = 'DirectionalLight directionalLight;';
  const own = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ]';
  const at = chunk.indexOf(own);
  const end = chunk.indexOf('\n', at);
  if (at < 0 || !chunk.includes(loop)) {
    console.warn('shadowCascades: three.js light chunk changed, keeping its own shadows');
    return;
  }
  const read = (i: number): string =>
    `getShadow( directionalShadowMap[ ${i} ], directionalLightShadows[ ${i} ].shadowMapSize, directionalLightShadows[ ${i} ].shadowIntensity, directionalLightShadows[ ${i} ].shadowBias, directionalLightShadows[ ${i} ].shadowRadius, vDirectionalShadowCoord[ ${i} ] )`;
  // 0 in the middle of a map, 1 on its edge
  const edge = (i: number): string => `abs( vDirectionalShadowCoord[ ${i} ].xy / vDirectionalShadowCoord[ ${i} ].w * 2.0 - 1.0 )`;
  THREE.ShaderChunk.lights_fragment_begin = (
    chunk.slice(0, at) +
    `#if NUM_DIR_LIGHT_SHADOWS == 2
		directLight.color *= directLight.visible ? vvSunShadow : 1.0;
		#else
		${chunk.slice(at, end)}
		#endif` +
    chunk.slice(end)
  ).replace(
    loop,
    `${loop}
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS == 2
	float vvSunShadow = 1.0;
	if ( receiveShadow ) {
		vec2 vvNearEdge = ${edge(0)};
		vec2 vvFarEdge = ${edge(1)};
		float vvNear = 1.0 - smoothstep( 0.78, 0.97, max( vvNearEdge.x, vvNearEdge.y ) );
		float vvFar = 1.0 - smoothstep( 0.7, 0.97, max( vvFarEdge.x, vvFarEdge.y ) );
		if ( vvNear < 1.0 && vvFar > 0.0 ) vvSunShadow = mix( 1.0, ${read(1)}, vvFar );
		if ( vvNear > 0.0 ) vvSunShadow = mix( vvSunShadow, ${read(0)}, vvNear );
	}
	#endif`
  );
}
