import * as THREE from 'three';

/**
 * Textures reach the GPU the first time something draws them, so a texture that exists but
 * has not been seen yet (a building's windows behind the camera at load, a sign on the far
 * side of the map, the grass window rebuilt after a jump) is uploaded in the middle of a
 * frame the player sees. This module uploads them where nobody looks instead: the whole scene
 * at load (main.ts prepareFirstFrame()), every streamed chunk in its own job before it goes
 * live (WorldStreamer, RailroadBuilder), the grass window in its job (Vegetation), and the
 * whole scene again at the end of a jump's hold, behind the veil (main.ts updateRelocation()).
 *
 * `setTextureUploader()` gets `renderer.initTexture`; until then (node scripts, tests) nothing
 * is uploaded. Each texture is uploaded once; one whose image has not arrived yet (version 0,
 * an image still loading) is left for a later sweep.
 */

let uploader: ((tex: THREE.Texture) => void) | null = null;
let onGpu: (tex: THREE.Texture) => boolean = () => false;
let warmed = new WeakSet<THREE.Texture>();

/** CPU images survive context loss, but the next warm sweep needs to check them again. */
export function invalidateTextureUploads(): void {
  warmed = new WeakSet<THREE.Texture>();
}

/** What the sweeps did (for the debug API). */
export const textureWarmStats = {
  sweeps: 0,
  uploaded: 0,
  /** Estimated GPU size of what was uploaded here (RGBA8 or float pixels, with the mip chain). */
  uploadedMB: 0,
  sweepMs: 0,
  /** The first sweep (at load) and the last one. */
  firstSweep: null as null | { uploaded: number; mb: number; ms: number; objects: number },
  lastSweep: { uploaded: 0, mb: 0, ms: 0, objects: 0 },
};

const sizeMB = (tex: THREE.Texture): number => {
  const img = (Array.isArray(tex.image) ? tex.image[0] : tex.image) as { width?: number; height?: number } | null;
  const px = (img?.width ?? 0) * (img?.height ?? 0) * ((tex as THREE.CubeTexture).isCubeTexture ? 6 : 1);
  const bpp = tex.type === THREE.FloatType ? (tex.format === THREE.RedFormat ? 4 : 16) : tex.type === THREE.HalfFloatType ? 8 : 4;
  const mips = tex.generateMipmaps && tex.minFilter !== THREE.LinearFilter && tex.minFilter !== THREE.NearestFilter ? 4 / 3 : 1;
  return (px * bpp * mips) / 1048576;
};

/** `upload`: renderer.initTexture; `isOnGpu`: whether a draw already uploaded this version of it. */
export function setTextureUploader(upload: ((tex: THREE.Texture) => void) | null, isOnGpu: (tex: THREE.Texture) => boolean = () => false): void {
  uploader = upload;
  onGpu = isOnGpu;
}

/** Uploads `tex` now unless it is already on the GPU (or has nothing to upload yet). True if it uploaded. */
export function warmTexture(tex: THREE.Texture | null | undefined): boolean {
  if (!uploader || !tex || warmed.has(tex)) return false;
  // Render targets allocate themselves when bound; videos update every frame anyway
  if ((tex as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture || (tex as THREE.VideoTexture).isVideoTexture) return false;
  if (tex.version === 0) return false; // no data yet (an image still loading)
  const image = tex.image as { complete?: boolean } | Array<unknown> | null;
  if (!image || (image as { complete?: boolean }).complete === false) return false;
  warmed.add(tex);
  if (onGpu(tex)) return false; // a draw got there first
  uploader(tex);
  textureWarmStats.uploaded++;
  textureWarmStats.uploadedMB += sizeMB(tex);
  return true;
}

/**
 * For a large drawn texture that never changes and has no clones: once it is on the GPU its canvas
 * gives its memory back (on a phone the canvas counts as much as the texture).
 */
export function freeCanvasOnceUploaded(tex: THREE.CanvasTexture): void {
  tex.onUpdate = () => {
    const canvas = tex.image as HTMLCanvasElement;
    canvas.width = canvas.height = 0;
    tex.onUpdate = () => undefined;
  };
}

const noteValue = (value: unknown, out: Set<THREE.Texture>): void => {
  if (!value || typeof value !== 'object') return;
  if ((value as THREE.Texture).isTexture) out.add(value as THREE.Texture);
  else if (Array.isArray(value)) for (const v of value) if (v && (v as THREE.Texture).isTexture) out.add(v as THREE.Texture);
};

/** Every texture `root` (hidden parts included) draws with: material slots and shader uniforms. */
export function collectTextures(root: THREE.Object3D, out = new Set<THREE.Texture>()): Set<THREE.Texture> {
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    const m = (obj as THREE.Mesh).material;
    if (!m) return;
    if (Array.isArray(m)) for (const x of m) mats.add(x);
    else mats.add(m);
  });
  for (const mat of mats) {
    for (const key in mat) noteValue((mat as unknown as Record<string, unknown>)[key], out);
    const uniforms = (mat as THREE.ShaderMaterial).uniforms;
    if (uniforms) for (const key in uniforms) noteValue(uniforms[key]?.value, out);
  }
  return out;
}

/** Uploads every texture under `root` that is not on the GPU yet. Returns how many it uploaded. */
export function warmTextures(root: THREE.Object3D): number {
  if (!uploader) return 0;
  let n = 0;
  for (const tex of collectTextures(root)) if (warmTexture(tex)) n++;
  return n;
}

/** warmTextures() over the whole scene (and its background / environment), timed for the stats. */
export function warmScene(scene: THREE.Scene): number {
  if (!uploader) return 0;
  const t0 = performance.now();
  const mb0 = textureWarmStats.uploadedMB;
  let objects = 0;
  scene.traverse(() => objects++);
  let n = warmTextures(scene);
  for (const t of [scene.background, scene.environment]) if (t && (t as THREE.Texture).isTexture && warmTexture(t as THREE.Texture)) n++;
  const ms = performance.now() - t0;
  textureWarmStats.sweeps++;
  textureWarmStats.sweepMs += ms;
  textureWarmStats.lastSweep = { uploaded: n, mb: Math.round((textureWarmStats.uploadedMB - mb0) * 100) / 100, ms: Math.round(ms * 10) / 10, objects };
  textureWarmStats.firstSweep ??= textureWarmStats.lastSweep;
  return n;
}
