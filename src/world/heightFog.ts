import * as THREE from 'three';

/**
 * Valley haze instead of a flat wall of fog.
 *
 * three's linear fog depends on distance alone, so on a clear day everything 620 m away was
 * fully fog-coloured whatever it was: the valley floor ahead and the forested wall of
 * Międzybrodzie rising 200 m above the road alike. The Beskidy skyline was then painted on a
 * ring behind that wall, from one viewpoint in Zarzecze, which put Skrzyczne where the
 * Przegibek range should be.
 *
 * Here the haze is thickest at the viewer's own height and thins above and below it, like the
 * hazy layer that fills a Beskid valley (density falling off exponentially with height, scale
 * FOG_RISE_H). A ray climbing `rise` metres over `d` metres crosses as much haze as a level ray
 * of `d · (1 − e^−x) / x`, x = |rise| / H. Ground at eye level fogs exactly as before; slopes and
 * ridges above the eye stay visible, distant ones only through a faint aerial perspective
 * (`fogFar · AIR_REACH` metres for 63 %).
 *
 * H follows the weather through `fogFar` (no new uniform, so every material gets it, including
 * the ones three builds itself): the clear-day 620 m gives the thin valley layer; in rain or
 * fog (`fogFar` ≤ 200 m) H grows so large that the haze is uniform again and hides the hills.
 *
 * Installed once, before the first shader compiles (main.ts). DistantRelief uses the same
 * chunk, so the real terrain and the far relief behind it haze the same way.
 */
const FOG_RISE_H = 18;
const AIR_REACH = 15;

export function installHeightFog(): void {
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying float vFogRise;
#endif
`;
  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	// World height above the camera: the view-space offset along world up
	vFogRise = dot( mvPosition.xyz, viewMatrix[ 1 ].xyz );
#endif
`;
  C.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying float vFogRise;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`;
  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
	#else
		float vvClear = clamp( ( fogFar - 200.0 ) / 420.0, 0.0, 1.0 );
		float vvRiseX = abs( vFogRise ) * vvClear / ${FOG_RISE_H.toFixed(1)};
		float vvThin = vvRiseX < 1e-3 ? 1.0 : ( 1.0 - exp( - vvRiseX ) ) / vvRiseX;
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth * vvThin );
		float vvAir = 1.0 - exp( - vFogDepth / ( fogFar * ${AIR_REACH.toFixed(1)} ) );
		fogFactor = 1.0 - ( 1.0 - fogFactor ) * ( 1.0 - vvAir );
	#endif
    // The local aerosol layer scatters more light along the sun direction.
    // Keep near objects clear and fade back to the common horizon colour
    // before terrain hands over to distant relief. Lamps do not feed the sun.
    #if defined(STANDARD) && NUM_DIR_LIGHTS > 0 && !defined(FOG_EXP2)
      float depth = max(0.0, vFogDepth - 5.0);
      float mu = clamp(dot(-geometryViewDir, directionalLights[0].direction), -1.0, 1.0);
      float phaseBase = max(0.09, 1.49 - 1.4 * mu);
      float mie = 0.51 * inversesqrt(phaseBase) / phaseBase;
      float sunHeight = smoothstep(-0.02, 0.18, deck.sun.y);
      float localHaze = depth / (depth + 235.0) * (1.0 - fogFactor) * vvClear * sunHeight;
      vec3 sunAir = directionalLights[0].color * (0.017 + 0.022 * mie);
      vec3 skyAir = vec3(0.032, 0.076, 0.14);
      gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - 0.32 * localHaze)
        + localHaze * (skyAir + sunAir);
    #endif
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;
}

/**
 * The same fog factor on the CPU (for anything that must agree with the shader: the skyline
 * veil, whether a far landmark shows). `depth` is view depth, `rise` world height above the eye.
 */
export function heightFogFactor(near: number, far: number, depth: number, rise: number): number {
  const clear = THREE.MathUtils.clamp((far - 200) / 420, 0, 1);
  const x = (Math.abs(rise) * clear) / FOG_RISE_H;
  const thin = x < 1e-3 ? 1 : (1 - Math.exp(-x)) / x;
  const f = THREE.MathUtils.smoothstep(depth * thin, near, far);
  const air = 1 - Math.exp(-depth / (far * AIR_REACH));
  return 1 - (1 - f) * (1 - air);
}
