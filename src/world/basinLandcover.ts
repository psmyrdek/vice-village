import { assetUrl } from '../assetUrl';
import * as THREE from 'three';
import { terrainData } from './terrainData';

/**
 * Land cover over the whole streamed terrain (public/textures/basin-landcover.png, written by
 * scripts/bake-relief.mjs from OpenStreetMap at 12.5 m): R = field, G = woodland, B = built-up,
 * the same channels as the core's LiDAR/orthophoto map (zarzecze-landcover.png). The terrain
 * shader samples the texture; forests, grass, bushes and the distant relief read the CPU copy.
 *
 * The map spans the relief lattice (reliefElevation.json), row 0 = north.
 */
const R = terrainData().relief;
export const BASIN_LC_RECT = {
  minX: R.minX,
  minZ: R.minZ,
  maxX: R.minX + (R.cols - 1) * R.cell,
  maxZ: R.minZ + (R.rows - 1) * R.cell,
};

export const BASIN_LANDCOVER_URL = assetUrl('textures/basin-landcover.png');

let pixels: Uint8ClampedArray | null = null;
let width = 0;
let height = 0;
const waiters: Array<() => void> = [];

/** The texture the terrain shader samples (all meadow until the image has loaded). */
export const basinLandcoverTexture: THREE.Texture = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
})();

let loadStarted = false;
/** Starts the download once; resolves when the CPU copy and the texture are ready. */
export function loadBasinLandcover(): Promise<void> {
  if (pixels) return Promise.resolve();
  const p = new Promise<void>((resolve) => waiters.push(resolve));
  if (loadStarted) return p;
  loadStarted = true;
  new THREE.ImageLoader().load(BASIN_LANDCOVER_URL, (img) => {
    width = img.width;
    height = img.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    pixels = ctx.getImageData(0, 0, width, height).data;
    const tex = basinLandcoverTexture as THREE.DataTexture;
    tex.image = { data: new Uint8Array(pixels.buffer.slice(0)), width, height } as unknown as typeof tex.image;
    tex.flipY = false;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    for (const w of waiters.splice(0)) w();
  });
  return p;
}

export function basinLandcoverReady(): boolean {
  return pixels !== null;
}

const out = { field: 0, wood: 0, built: 0 };
/**
 * Bilinear land cover at (x, z), 0..1 each. Outside the map (or before it has loaded): meadow.
 * Returns a shared object: copy what you keep.
 */
export function sampleBasinLandcover(x: number, z: number): { field: number; wood: number; built: number } {
  out.field = 0;
  out.wood = 0;
  out.built = 0;
  if (!pixels) return out;
  const gx = ((x - BASIN_LC_RECT.minX) / (BASIN_LC_RECT.maxX - BASIN_LC_RECT.minX)) * width - 0.5;
  const gz = ((z - BASIN_LC_RECT.minZ) / (BASIN_LC_RECT.maxZ - BASIN_LC_RECT.minZ)) * height - 0.5;
  if (gx < 0 || gz < 0 || gx > width - 1 || gz > height - 1) return out;
  const c = Math.min(width - 2, gx | 0);
  const r = Math.min(height - 2, gz | 0);
  const tx = gx - c;
  const tz = gz - r;
  const i = (r * width + c) * 4;
  const j = i + width * 4;
  const px = pixels;
  const lerp = (k: number) =>
    ((px[i + k] * (1 - tx) + px[i + 4 + k] * tx) * (1 - tz) + (px[j + k] * (1 - tx) + px[j + 4 + k] * tx) * tz) / 255;
  out.field = lerp(0);
  out.wood = lerp(1);
  out.built = lerp(2);
  return out;
}
