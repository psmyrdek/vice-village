import * as THREE from 'three';
import { assetUrl } from '../assetUrl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

export interface GlbLoadOptions {
  /** Uniformly scale the model so its height (or longest dimension if fitLongest) equals this (m). */
  targetHeight?: number;
  targetLength?: number;
  /** Rotate model around Y (radians) after centering. */
  rotationY?: number;
  /** Enable castShadow & receiveShadow on all meshes (default true). */
  shadows?: boolean;
  /** Override envMapIntensity on PBR materials (defaults to scene.environment IBL). */
  envMapIntensity?: number;
}

let sharedLoader: GLTFLoader | null = null;
const assetCache = new Map<string, Promise<THREE.Group>>();

function getLoader(): GLTFLoader {
  if (sharedLoader) return sharedLoader;
  // Draco appends the JS/WASM filename before its manager resolves the URL.
  const draco = new DRACOLoader(new THREE.LoadingManager().setURLModifier(file => assetUrl('draco/' + file)));
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  sharedLoader = loader;
  return loader;
}

/**
 * Loads, caches, and normalizes a `.glb` hero asset (Draco-enabled, ground-aligned at y = 0,
 * centered on X/Z, shadows enabled, and automatically inheriting `scene.environment` IBL).
 * Returns a fresh clone so the same GLB can be instanced at multiple locations cleanly.
 */
export async function loadHeroGlb(
  url: string,
  options: GlbLoadOptions = {}
): Promise<THREE.Group> {
  let pending = assetCache.get(url);
  if (!pending) {
    pending = new Promise<THREE.Group>((resolve, reject) => {
      getLoader().load(
        url,
        (gltf) => {
          const base = gltf.scene;
          const box = new THREE.Box3().setFromObject(base);
          const center = box.getCenter(new THREE.Vector3());
          // Center X/Z and sit flush on y = 0
          base.position.set(-center.x, -box.min.y, -center.z);
          const wrapper = new THREE.Group();
          wrapper.add(base);
          resolve(wrapper);
        },
        undefined,
        reject
      );
    });
    assetCache.set(url, pending);
  }

  const template = await pending;
  const instance = template.clone(true);

  const box = new THREE.Box3().setFromObject(instance);
  const size = box.getSize(new THREE.Vector3());

  if (options.targetHeight && size.y > 1e-4) {
    instance.scale.setScalar(options.targetHeight / size.y);
  } else if (options.targetLength) {
    const horiz = Math.max(size.x, size.z);
    if (horiz > 1e-4) {
      instance.scale.setScalar(options.targetLength / horiz);
    }
  }

  if (options.rotationY) {
    instance.rotation.y = options.rotationY;
  }

  const shadows = options.shadows ?? true;
  instance.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = shadows;
    obj.receiveShadow = shadows;
    if (options.envMapIntensity !== undefined) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = options.envMapIntensity;
        }
      }
    }
  });

  return instance;
}
