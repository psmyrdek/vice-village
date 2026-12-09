import * as THREE from 'three';

/**
 * The Skyline export combines cabin windows and both door-mirror panes into its
 * glass-1 mesh. Copy only complete mirror triangles, in the normalized car's local
 * space, so the working reflection fits the original housing exactly.
 * Call before the loaded scene is parented to the moving body (or pass the equivalent
 * source-to-body transform). UVs cover each slanted pane's own width and height;
 * the interior applies its aspect-correct rear-camera crop and horizontal flip.
 */
export function extractSkylineDoorMirrorGeometry(
  source: THREE.BufferGeometry,
  sourceToBody: THREE.Matrix4,
  side: -1 | 1
): THREE.BufferGeometry | null {
  const position = source.attributes.position;
  if (!position) return null;
  const index = source.index;
  const points: THREE.Vector3[] = [];
  const isMirrorPoint = (point: THREE.Vector3) =>
    point.x * side > 0.8 && point.x * side < 1.02 &&
    point.y > 0.89 && point.y < 1.06 && point.z > -0.5 && point.z < -0.32;
  const count = index?.count ?? position.count;
  for (let i = 0; i + 2 < count; i += 3) {
    const triangle = [0, 1, 2].map((corner) =>
      new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + corner) : i + corner)
        .applyMatrix4(sourceToBody));
    if (triangle.every(isMirrorPoint)) points.push(...triangle);
  }
  if (!points.length) return null;

  const horizontal = new THREE.Vector3(Math.cos(0.57), 0, side * Math.sin(0.57));
  const facing = new THREE.Vector3(-side * Math.sin(0.57), 0, Math.cos(0.57));
  let minU = Infinity, maxU = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const point of points) {
    const u = point.dot(horizontal);
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  if (maxU <= minU || maxY <= minY) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  for (const point of points) {
    uvs.push((point.dot(horizontal) - minU) / (maxU - minU), (point.y - minY) / (maxY - minY));
    // Sit just ahead of the source pane, without floating outside the housing.
    point.addScaledVector(facing, 0.0004);
    positions.push(point.x, point.y, point.z);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
