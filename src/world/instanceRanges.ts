import * as THREE from 'three';
import { FEATURES } from '../debug/features';

// Only for opaque, static batches with world-space instance transforms (their
// parent may rise vertically). Instance IDs carry no meaning in these shaders.
const ranges = new WeakMap<THREE.InstancedMesh, InstanceRange>();
const clip = new THREE.Matrix4();
const view = new THREE.Frustum();
const transform = new THREE.Matrix4();
const sphere = new THREE.Sphere();
const bands = [90, 200, 400];

function swap(a: THREE.TypedArray, n: number, i: number, j: number): void {
  for (let k = 0; k < n; k++) {
    const tmp = a[i * n + k];
    a[i * n + k] = a[j * n + k];
    a[j * n + k] = tmp;
  }
}

class InstanceRange {
  private x = Infinity;
  private z = Infinity;
  private readonly total: number;
  private readonly bounds: Float32Array;

  constructor(private readonly mesh: THREE.InstancedMesh, private readonly fadeEnd: number) {
    this.total = mesh.count;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    // Cache local spheres once. Keep the hot loop free of matrix products
    // per instance, particularly when an entire street misses a cascade.
    this.bounds = new Float32Array(4 * this.total);
    for (let i = 0; i < this.total; i++) {
      mesh.getMatrixAt(i, transform);
      sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(transform);
      sphere.center.toArray(this.bounds, i * 4);
      this.bounds[i * 4 + 3] = sphere.radius + 0.02; // float rounding at map scale
    }
    mesh.onBeforeShadow = (_, __, ___, camera) => this.trim(camera, false);
    mesh.onBeforeRender = (_, __, camera) => this.trim(camera, true);
    mesh.onAfterShadow = mesh.onAfterRender = () => { mesh.count = this.total; };
  }

  // Put nearby instances first, once per stretch of road. Three uploads one
  // matrix/colour stream shared by every camera and both shadow maps. Nothing
  // is removed here. Stale ordering after a turn can only cost extra vertices.
  order(x: number, z: number): void {
    if (!FEATURES.instanceCull || (this.x - x) ** 2 + (this.z - z) ** 2 < 32 ** 2) return;
    this.x = x;
    this.z = z;
    const { instanceMatrix, instanceColor } = this.mesh;
    const m = instanceMatrix.array;
    let first = 0;
    let changed = false;
    for (const radius of bands) {
      for (let i = first; i < this.total; i++) {
        const dx = m[i * 16 + 12] - x;
        const dz = m[i * 16 + 14] - z;
        if (dx * dx + dz * dz > radius * radius) continue;
        if (first !== i) {
          swap(m, 16, first, i);
          swap(this.bounds, 4, first, i);
          if (instanceColor) swap(instanceColor.array, 3, first, i);
          changed = true;
        }
        first++;
      }
    }
    if (!changed) return;
    instanceMatrix.needsUpdate = true;
    if (instanceColor) instanceColor.needsUpdate = true;
  }

  // Draw only through the last possible hit for this exact camera. Camera LOD
  // never excludes an offscreen shadow caster. Bounds follow rising chunks.
  private trim(camera: THREE.Camera, colour: boolean): void {
    if (!FEATURES.instanceCull) return;
    const mesh = this.mesh;
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    view.setFromProjectionMatrix(clip.multiply(mesh.matrixWorld));
    const m = mesh.instanceMatrix.array;
    const eye = camera.matrixWorld.elements;
    let n = this.total;
    while (n > 0) {
      const i = n - 1;
      if (!colour || this.fadeEnd === Infinity ||
          (m[16 * i + 12] - eye[12]) ** 2 + (m[16 * i + 14] - eye[14]) ** 2 <= this.fadeEnd ** 2) {
        sphere.center.fromArray(this.bounds, i * 4);
        sphere.radius = this.bounds[i * 4 + 3];
        if (view.intersectsSphere(sphere)) break;
      }
      n--;
    }
    mesh.count = n;
  }
}

export function enableInstanceRanges(mesh: THREE.InstancedMesh, fadeEnd = Infinity): void {
  if (mesh.count >= 8) ranges.set(mesh, new InstanceRange(mesh, fadeEnd));
}

export function orderInstances(mesh: THREE.InstancedMesh, x: number, z: number): void {
  ranges.get(mesh)?.order(x, z);
}
