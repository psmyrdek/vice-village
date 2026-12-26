import * as THREE from 'three';
import { FEATURES } from '../debug/features';

const clip = new THREE.Matrix4();
const view = new THREE.Frustum();
const transform = new THREE.Matrix4();
const sphere = new THREE.Sphere();

// One binding per camera, reused until the mesh leaves the streamer. Only
// static, opaque batches with no shader dependence on gl_InstanceID opt in.
class Stream {
  readonly isInstancedMesh = true;
  readonly instanceMatrix: THREE.InstancedBufferAttribute;
  readonly instanceColor: THREE.InstancedBufferAttribute | null;
  readonly indices: Uint32Array;
  count = 0;

  constructor(mesh: THREE.InstancedMesh, public cameraId: number) {
    this.indices = new Uint32Array(mesh.count);
    this.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(mesh.count * 16), 16);
    this.instanceColor = mesh.instanceColor ? new THREE.InstancedBufferAttribute(new Float32Array(mesh.count * 3), 3) : null;
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.instanceColor?.setUsage(THREE.DynamicDrawUsage);
  }

  pack(target: THREE.InstancedBufferAttribute, source: THREE.InstancedBufferAttribute): void {
    const size = target.itemSize;
    for (let i = 0; i < this.count; i++) {
      const offset = this.indices[i] * size;
      for (let k = 0; k < size; k++) target.array[i * size + k] = source.array[offset + k];
    }
    target.needsUpdate = true;
  }
}

class InstanceRange {
  readonly streams: Stream[] = [];
  private readonly bounds: Float32Array;
  private readonly hits: Uint32Array;

  constructor(private readonly mesh: THREE.InstancedMesh, private readonly fadeEnd: number, widen: number) {
    this.hits = new Uint32Array(mesh.count);
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    this.bounds = new Float32Array(4 * mesh.count);
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, transform);
      sphere.copy(mesh.geometry.boundingSphere!);
      // Far crowns widen around the local origin in the vertex shader.
      sphere.radius += (widen - 1) * (sphere.radius + Math.hypot(sphere.center.x, sphere.center.z));
      sphere.applyMatrix4(transform);
      sphere.center.toArray(this.bounds, i * 4);
      this.bounds[i * 4 + 3] = sphere.radius + 0.02;
    }
  }

  select(camera: THREE.Camera, colour: boolean): Stream | THREE.InstancedMesh | typeof empty {
    const mesh = this.mesh;
    if (!FEATURES.instanceCull) return mesh;
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    view.setFromProjectionMatrix(clip.multiply(mesh.matrixWorld));
    const m = mesh.instanceMatrix.array;
    const eye = camera.matrixWorld.elements;
    let n = 0;
    for (let i = 0; i < mesh.count; i++) {
      // Parents only move vertically. Never apply camera LOD to a sun cascade.
      if (colour && this.fadeEnd !== Infinity &&
          (m[16 * i + 12] - eye[12]) ** 2 + (m[16 * i + 14] - eye[14]) ** 2 > this.fadeEnd ** 2) continue;
      sphere.center.fromArray(this.bounds, i * 4);
      sphere.radius = this.bounds[i * 4 + 3];
      if (view.intersectsSphere(sphere)) this.hits[n++] = i;
    }
    if (n === mesh.count) return mesh;
    if (!n) return empty;

    // Bound storage even if auxiliary cameras are created and discarded.
    let stream: Stream | undefined;
    for (const s of this.streams) if (s.cameraId === camera.id) stream = s;
    if (!stream) {
      if (this.streams.length < 3) {
        stream = new Stream(mesh, camera.id);
        this.streams.push(stream);
      } else {
        stream = this.streams[0];
        stream.cameraId = camera.id;
      }
    }
    let changed = stream.count !== n;
    for (let i = 0; i < n; i++) {
      if (stream.indices[i] !== this.hits[i]) changed = true;
      stream.indices[i] = this.hits[i];
    }
    if (changed) {
      stream.count = n;
      stream.pack(stream.instanceMatrix, mesh.instanceMatrix);
      if (stream.instanceColor) stream.pack(stream.instanceColor, mesh.instanceColor!);
    }
    return stream;
  }
}

const empty = { isInstancedMesh: true, count: 0 } as const;

export function enableInstanceRanges(mesh: THREE.InstancedMesh, fadeEnd = Infinity, widen = 1): void {
  if (mesh.count >= 8) Object.assign(mesh, { vvInstances: new InstanceRange(mesh, fadeEnd, widen) });
}
