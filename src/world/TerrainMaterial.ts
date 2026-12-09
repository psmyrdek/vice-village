import * as THREE from 'three';
import { TERRAIN_SIZE } from './mapData';
import { TERRAIN_BODY, proceduralize } from './ProceduralSurfaces';

/**
 * Ground for the terrain mesh: meadow, strip fields, forest floor and sand are generated per
 * pixel in world metres (see ProceduralSurfaces.ts), so the ground never tiles and stays sharp
 * under the wheels. Where each one goes comes from zarzecze-landcover.png (R = field,
 * G = woodland), a land-cover map derived from the GUGiK orthophoto, so fields and woods lie
 * where they really are without showing the photo itself.
 *
 * The mesh's vertex colour is used as a mask, not a colour:
 *   r = sand (shore strip), g = lakebed, b = darkening for steep / high ground.
 */

function solidTexture(r: number, g: number, b: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

export function createTerrainMaterial(): THREE.MeshStandardMaterial {
  const uniforms = {
    // Placeholders until the maps load: all meadow, neutral tint
    uLandcover: { value: solidTexture(0, 0, 0) as THREE.Texture },
    uTint: { value: solidTexture(128, 128, 128) as THREE.Texture },
    uTerrainSize: { value: TERRAIN_SIZE },
  };

  const loader = new THREE.TextureLoader();
  loader.load('textures/zarzecze-landcover.png', (tex) => {
    tex.colorSpace = THREE.NoColorSpace; // data, not colour
    uniforms.uLandcover.value = tex;
  });
  loader.load('textures/zarzecze-tint.png', (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    uniforms.uTint.value = tex;
  });

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, // used as a mask, see header
    roughness: 0.95,
    metalness: 0.0,
  });

  return proceduralize(mat, {
    key: 'terrain',
    pars: /* glsl */ `
      uniform sampler2D uLandcover;
      uniform sampler2D uTint;
      uniform float uTerrainSize;`,
    body: TERRAIN_BODY,
    uniforms,
    vertexColorIsMask: true,
  });
}
