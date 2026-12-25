import * as THREE from 'three';
import { foliageMap } from './Foliage';

/**
 * One texture fetch for both clipped foliage and clusters of blossom.
 * The red channel is the existing leaf shading; blue carries flower heads.
 * The map belongs to the shared garden kit and leaves forest textures alone.
 */
export function gardenMaterial(): THREE.MeshStandardMaterial {
  const canopy = foliageMap();
  const { width, height, data } = canopy.image;
  const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  for (let i = 2; i < pixels.length; i += 4) pixels[i] = 0;
  let seed = 9841;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let head = 0; head < 112; head++) {
    const cx = width * random(), cy = height * random();
    const spread = 12 + random() * 15;
    for (let j = 0; j < 16; j++) {
      const angle = j * 2.4;
      const r = spread * Math.sqrt(j / 16);
      const x = Math.round(cx + Math.cos(angle) * r);
      const y = Math.round(cy + Math.sin(angle) * r);
      const radius = 4 + random() * 4;
      const tone = 0.62 + random() * 0.38;
      for (let v = -8; v <= 8; v++) {
        for (let u = -8; u <= 8; u++) {
          const d2 = (u * u + v * v) / (radius * radius);
          if (d2 > 1) continue;
          const at = (((y + v + height) % height) * width + (x + u + width) % width) * 4;
          pixels[at + 2] = 255 * tone * (d2 < 0.09 ? 0.31 : 1 - d2 * 0.25);
        }
      }
    }
  }
  const map = new THREE.DataTexture(pixels, width, height);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  map.name = 'garden-florets';
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, map, alphaTest: 0.48, roughness: 0.95 });
  // Leaf colours are green-dominant. All flowering varieties have more red
  // than green. In winter, snow cover suppresses the blossoms as well.
  mat.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec4 vPetal;\n' + shader.vertexShader.replace(
      '#include <color_vertex>',
      `#include <color_vertex>
      vPetal = vec4(0.0);
      #ifdef USE_INSTANCING_COLOR
        if (instanceColor.r > instanceColor.g) {
          vColor.rgb = color.rgb * vec3(0.12, 0.31, 0.055);
          vPetal = vec4(instanceColor, smoothstep(0.14, 0.68, position.y));
        }
      #endif`
    );
    shader.fragmentShader = 'varying vec4 vPetal;\n' + shader.fragmentShader.replace(
      '#include <map_fragment>', `vec4 garden = texture2D(map, vMapUv);
      diffuseColor.a *= garden.a;`
    ).replace('#include <color_fragment>',
      `diffuseColor.rgb *= mix(vColor.rgb * vec3(garden.r, garden.g, garden.r),
        vPetal.rgb, garden.b * vPetal.a * (1.0 - uSnow));`
    );
  };
  return mat;
}
