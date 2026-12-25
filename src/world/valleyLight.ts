import * as THREE from 'three';
import { lightOrigin, localLightMap } from './localIrradiance';
import { snowCover } from './SnowCover';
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
  lightMap: localLightMap,
  origin: lightOrigin,
  bounce: 0,
  snow: 0,
  porch: 0,
};

export const cloudPars = /* glsl */ `
struct ValleyClouds {
  sampler2D map;
  vec2 drift;
  vec3 sun;
  float threshold;
  float strength;
  sampler2D lightMap;
  vec3 origin;
  float bounce;
  float snow;
  float porch;
};
uniform ValleyClouds deck;
const float cloudBase = 1550.0;
const float cloudScale = 1.0 / 5200.0;
`;

export function updateValleyLight(cover: number, clear: number): void {
  cloudField.bounce = FEATURES.bounce ? 1 : 0;
  cloudField.snow = snowCover.value;
  cloudField.porch = FEATURES.bounce && FEATURES.buildings
    ? 1 - THREE.MathUtils.smoothstep(cloudField.sun.y, -0.07, 0.13) : 0;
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
  C.lights_fragment_end += /* glsl */ `
    #if defined(STANDARD) && NUM_DIR_LIGHTS > 0
      // Adjust diffuse fill and add the porch contribution. Sun, headlights,
      // lit windows and the sky reflection in glass keep their own sources.
      if (deck.bounce > 0.0 && deck.origin.z > 0.0) {
        vec3 pointW = cameraPosition + geometryPosition * mat3(viewMatrix);
        vec2 st = (pointW.xz - deck.origin.xy) * deck.origin.z;
        float border = max(abs(st.x), abs(st.y));
        if (border < 0.5) {
          vec2 uv = st + 0.5;
          float fade = 1.0 - smoothstep(0.31, 0.5, border);
          vec3 nW = geometryNormal * mat3(viewMatrix);
          if (deck.porch > 0.0) {
            // One nearby porch per two-metre cell, packed below the daylight map.
            ivec2 cell = ivec2(uv * 64.0);
            ivec2 address = ivec2(cell.x + (cell.y % 2) * 64, 128 + cell.y / 2);
            vec4 source = texelFetch(deck.lightMap, address, 0);
            if (source.w > 0.0) {
              float angle = source.w - 4.0;
              vec2 outward = vec2(sin(angle), cos(angle));
              vec2 fromDoor = uv * 128.0 - source.xy;
              vec2 toward = outward * 0.6 - fromDoor;
              vec3 delta = vec3(toward.x, source.z - pointW.y, toward.y);
              float d2 = dot(delta, delta);
              float invD = inversesqrt(d2 + 0.06);
              float cone = smoothstep(0.18, 0.79, delta.y * invD);
              float front = smoothstep(-0.15, 0.0, dot(fromDoor, outward));
              float weight = front * cone * max(0.0, dot(nW, delta) * invD)
                * (1.0 - smoothstep(8.0, 25.0, d2)) / (0.8 + d2);
              reflectedLight.directDiffuse += BRDF_Lambert(material.diffuseColor)
                * vec3(24.0, 12.6, 4.8) * weight * fade * deck.porch;
            }
          }
          vec4 field = textureLod(deck.lightMap, uv * vec2(1.0, 0.8), 0.0);
          if (field.r > 0.008) {
            vec3 mean = field.gba / field.r;
            float inside = smoothstep(0.0, 3.2, mean.z - pointW.y);
            float falloff = inside * fade;
            float wall = min(1.0, length(mean.xy));
            // An outward-facing facade does not occlude itself. A horizontal
            // receiver sees about half the solid angle of a facing wall.
            float facing = clamp(0.55 - dot(nW.xz, mean.xy), 0.0, 1.0);
            float amount = falloff * field.r / (0.72 + field.r);
            float blocked = amount * mix(0.88, facing, wall);
            reflectedLight.indirectDiffuse *= 1.0 - blocked * vec3(0.94, 0.87, 0.78);
            float day = smoothstep(0.0, 0.28, deck.sun.y);
            float lit = max(0.0, dot(mean.xy, deck.sun.xz));
            vec3 plaster = vec3(0.74, 0.53, 0.34) * lit * facing;
            vec3 leaves = mix(vec3(0.052, 0.092, 0.019), vec3(0.14), deck.snow)
              * (1.0 - wall) * max(0.0, deck.sun.y);
            reflectedLight.indirectDiffuse += BRDF_Lambert(material.diffuseColor)
              * directionalLights[0].color * (plaster + leaves) * amount * day * vvTransmission;
          }
        }
      }
    #endif
  `;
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
