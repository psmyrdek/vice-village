import * as THREE from 'three';
import { assetUrl } from '../assetUrl';
import { FEATURES } from '../debug/features';

// A single deck above the basin in world metres. Keep the sky and the direct
// light projection on the same field, including after a jump or camera change.
export const cloudField = {
  map: null as THREE.Texture | null,
  drift: new THREE.Vector2(),
  sun: new THREE.Vector3(),
  threshold: 0.53,
  strength: 0,
};

export const cloudPars = /* glsl */ `
struct ValleyClouds {
  sampler2D map;
  vec2 drift;
  vec3 sun;
  float threshold;
  float strength;
};
uniform ValleyClouds deck;
const float cloudBase = 1550.0;
const float cloudScale = 1.0 / 5200.0;
`;

export function updateValleyLight(cover: number, clear: number): void {
  cloudField.threshold = 0.62 - cover * 0.52;
  cloudField.strength = FEATURES.clouds && FEATURES.cloudLight
    ? clear * THREE.MathUtils.smoothstep(cloudField.sun.y, 0.04, 0.28) : 0;
}

/** Install before the first compile. Shared struct uniforms survive three's
 * per-material uniform cloning. Only the solar lobes are attenuated, so lit
 * windows, lamps, bounced light and the rider's headlight stay independent. */
export function installValleyLight(): void {
  const map = new THREE.TextureLoader().load(assetUrl('textures/cloud-field.png'));
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.flipY = false;
  cloudField.map = map;
  for (const lib of [THREE.ShaderLib.standard, THREE.ShaderLib.physical]) {
    lib.uniforms.deck = { value: cloudField };
  }
  const C = THREE.ShaderChunk;
  C.lights_pars_begin += '\n#ifdef STANDARD\n' + cloudPars + '\n#endif\n';
  C.lights_fragment_begin = C.lights_fragment_begin.replace('DirectionalLight directionalLight;', /* glsl */ `
    DirectionalLight directionalLight;
    #ifdef STANDARD
      float vvTransmission = 1.0;
      if (deck.strength > 0.001) {
        vec3 wp = cameraPosition + geometryPosition * mat3(viewMatrix);
        vec2 uv = (wp.xz + deck.sun.xz * (cloudBase - wp.y) / max(0.08, deck.sun.y)) * cloudScale + deck.drift;
        float column = textureLod(deck.map, uv, 1.1).r;
        vvTransmission -= 0.73 * deck.strength * smoothstep(deck.threshold - 0.044, deck.threshold + 0.096, column);
      }
    #endif
  `).replace('getDirectionalLightInfo( directionalLight, directLight );', /* glsl */ `
    getDirectionalLightInfo( directionalLight, directLight );
    #ifdef STANDARD
      directLight.color *= vvTransmission;
    #endif
  `);
}
