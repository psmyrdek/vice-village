import { shadeUniforms } from './GroundShade';
import { snowCover } from './SnowCover';
import { assetUrl } from '../assetUrl';
import * as THREE from 'three';
import { QUALITY } from '../quality';
import { TERRAIN_SIZE } from './mapData';
import { TERRAIN_BODY, proceduralize } from './ProceduralSurfaces';
import { BASIN_LC_RECT, basinLandcoverTexture, loadBasinLandcover } from './basinLandcover';

/** Distance (m) from the camera beyond which a forest floor shows as canopy (ForestStreamer reach). */
export const CANOPY_NEAR = QUALITY.name === 'mobile' ? 500 : 700;

/**
 * Ground for the terrain mesh (core, streamed tiles, embankment): meadow, strip fields, forest floor and sand are generated per
 * pixel in world metres (see ProceduralSurfaces.ts), so the ground never tiles and stays sharp
 * under the wheels. Where each one goes comes from zarzecze-landcover.png (R = field,
 * G = woodland), a land-cover map derived from the GUGiK orthophoto, so fields and woods lie
 * where they really are without showing the photo itself; everywhere else basin-landcover.png
 * (OpenStreetMap, scripts/bake-relief.mjs) does the same at 12.5 m.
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
    ...shadeUniforms,
    uSnow: snowCover,
    // Placeholders until the maps load: all meadow, neutral tint
    uLandcover: { value: solidTexture(0, 0, 0) as THREE.Texture },
    uTint: { value: solidTexture(128, 128, 128) as THREE.Texture },
    uTerrainSize: { value: TERRAIN_SIZE },
    uBasinLandcover: { value: basinLandcoverTexture },
    uBasinRect: {
      value: new THREE.Vector4(
        BASIN_LC_RECT.minX,
        BASIN_LC_RECT.minZ,
        BASIN_LC_RECT.maxX - BASIN_LC_RECT.minX,
        BASIN_LC_RECT.maxZ - BASIN_LC_RECT.minZ
      ),
    },
    uCanopyNear: { value: CANOPY_NEAR },
  };
  void loadBasinLandcover();

  const loader = new THREE.TextureLoader();
  loader.load(assetUrl('textures/zarzecze-landcover.png'), (tex) => {
    tex.colorSpace = THREE.NoColorSpace; // data, not colour
    uniforms.uLandcover.value = tex;
  });
  loader.load(assetUrl('textures/zarzecze-tint.png'), (tex) => {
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
      uniform sampler2D uContact;
      uniform vec3 uContactWindow;
      uniform float uSnow;
      uniform sampler2D uLandcover;
      uniform sampler2D uTint;
      uniform float uTerrainSize;
      uniform sampler2D uBasinLandcover;
      uniform vec4 uBasinRect;
      uniform float uCanopyNear;`,
    body: TERRAIN_BODY,
    uniforms,
    vertexColorIsMask: true,
  });
}
