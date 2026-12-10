import * as THREE from 'three';
import {
  ColliderBox,
  LANDMARKS,
  LEVEL_CROSSINGS,
  OSM_RAILWAYS,
  ROADS,
  getRailBedHeight,
  getTerrainHeight,
  getTerrainNormal,
  pointToSegmentDistance,
} from './mapData';

export interface RailroadBuildResult {
  group: THREE.Group;
  colliders: ColliderBox[];
}

const RAIL_HALF_GAUGE = 0.72; // Standard Polish 1.435 m gauge
const BALLAST_HALF_W = 2.35;
const BALLAST_TOP_W = 1.65;
const BALLAST_H = 0.16;
const SLEEPER_SPACING = 0.85;
const SAMPLE_STEP = 3.0;

function createBallastTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#5c5852';
  ctx.fillRect(0, 0, S, S);
  let seed = 7731;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const tones = ['#46423d', '#6e6a63', '#7f7a72', '#3c3935', '#8a857c', '#54504a'];
  for (let i = 0; i < 4500; i++) {
    ctx.fillStyle = tones[Math.floor(rand() * tones.length)];
    const x = rand() * S;
    const y = rand() * S;
    const w = 1.5 + rand() * 3.5;
    const h = 1.5 + rand() * 3.5;
    ctx.fillRect(x, y, w, h);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createStationSignTexture(title: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0c3b7a';
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 112);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 32px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, 256, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Resamples a polyline at roughly uniform intervals so ballast & rails hug terrain smoothly. */
function resamplePolyline(points: Array<[number, number]>, step: number): Array<[number, number]> {
  if (points.length < 2) return points;
  const out: Array<[number, number]> = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const [x1, z1] = points[i];
    const [x2, z2] = points[i + 1];
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 0.2) continue;
    const segs = Math.max(1, Math.ceil(len / step));
    for (let s = 1; s <= segs; s++) {
      const t = s / segs;
      out.push([x1 + (x2 - x1) * t, z1 + (z2 - z1) * t]);
    }
  }
  return out;
}

/** Builds a sloped trapezoid gravel ballast ribbon along a resampled polyline. */
function buildBallastGeometry(pts: Array<[number, number]>): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // 4 profile points per cross-section: left toe, left shoulder, right shoulder, right toe
  const offsets = [-BALLAST_HALF_W, -BALLAST_TOP_W, BALLAST_TOP_W, BALLAST_HALF_W];
  const lifts = [-0.04, BALLAST_H, BALLAST_H, -0.04];
  const uCoords = [0, 0.2, 0.8, 1];

  let accDist = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    if (i > 0) accDist += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);

    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const nx = -dz;
    const nz = dx;

    for (let k = 0; k < 4; k++) {
      const px = x + nx * offsets[k];
      const pz = z + nz * offsets[k];
      // Shoulders on the track bed (a bridge deck or its approach); the toes reach down to the
      // ground on an approach embankment, but no lower than the deck slab over a river
      const bed = getRailBedHeight(px, pz);
      const py = (lifts[k] > 0 ? bed : Math.max(getTerrainHeight(px, pz), bed - 0.45)) + lifts[k];
      positions.push(px, py, pz);
      uvs.push(uCoords[k], accDist * 0.25);
    }

    if (i > 0) {
      const rowA = (i - 1) * 4;
      const rowB = i * 4;
      for (let k = 0; k < 3; k++) {
        indices.push(rowA + k, rowA + k + 1, rowB + k);
        indices.push(rowA + k + 1, rowB + k + 1, rowB + k);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a continuous thin steel rail ribbon at lateral offset `latOffset` from centerline. */
function buildRailGeometry(pts: Array<[number, number]>, latOffset: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const halfW = 0.045;
  const railBase = BALLAST_H + 0.055;
  const railTop = BALLAST_H + 0.145;

  // 4 profile vertices: outer-bottom, outer-top, inner-top, inner-bottom
  const pOff = [-halfW, -halfW, halfW, halfW];
  const pLift = [railBase, railTop, railTop, railBase];

  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const nx = -dz;
    const nz = dx;

    const cx = x + nx * latOffset;
    const cz = z + nz * latOffset;
    const baseY = getRailBedHeight(cx, cz);

    for (let k = 0; k < 4; k++) {
      positions.push(cx + nx * pOff[k], baseY + pLift[k], cz + nz * pOff[k]);
    }

    if (i > 0) {
      const a = (i - 1) * 4;
      const b = i * 4;
      for (let k = 0; k < 3; k++) {
        indices.push(a + k, a + k + 1, b + k);
        indices.push(a + k + 1, b + k + 1, b + k);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a Polish St. Andrew's cross railway crossing sign (G-3). */
function createStAndrewsCrossSign(): THREE.Group {
  const g = new THREE.Group();
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.5, roughness: 0.45 });
  const redMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 3.1, 6), poleMat);
  pole.position.y = 1.45;
  pole.castShadow = true;
  g.add(pole);

  // Two crossed arms (white base + red ends)
  for (const ang of [Math.PI / 5, -Math.PI / 5]) {
    const arm = new THREE.Group();
    arm.position.set(0, 2.55, 0.08);
    arm.rotation.z = ang;

    const mid = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.16, 0.04), whiteMat);
    arm.add(mid);
    for (const sx of [-0.46, 0.46]) {
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.165, 0.045), redMat);
      tip.position.x = sx;
      arm.add(tip);
    }
    g.add(arm);
  }

  // Red-and-white striped warning collar on the pole
  for (let i = 0; i < 4; i++) {
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.066, 0.066, 0.24, 6),
      i % 2 === 0 ? redMat : whiteMat
    );
    band.position.y = 0.65 + i * 0.24;
    g.add(band);
  }

  return g;
}

/** Builds the PKP Pietrzykowice Żywieckie railway halt platform and passenger shelter. */
function buildRailwayHalt(
  hx: number,
  hz: number,
  railDirX: number,
  railDirZ: number,
  colliders: ColliderBox[]
): THREE.Group {
  const g = new THREE.Group();
  const nx = -railDirZ;
  const nz = railDirX;
  // Place platform 3.4 m to the Zarzecze (NE) side of the track
  const px = hx + nx * 3.4;
  const pz = hz + nz * 3.4;
  const py = getTerrainHeight(px, pz);

  const yaw = Math.atan2(railDirX, railDirZ);
  g.position.set(px, py, pz);
  g.rotation.y = yaw;

  const concreteMat = new THREE.MeshStandardMaterial({ color: 0xb0b7bf, roughness: 0.9 });
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.7 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.35 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x93c5fd,
    roughness: 0.2,
    metalness: 0.1,
    transparent: true,
    opacity: 0.55,
  });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.4 });

  // Concrete platform slab (42 m long, 3.2 m wide)
  const slab = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.75, 42), concreteMat);
  slab.position.set(0, 0.22, 0);
  slab.receiveShadow = true;
  slab.castShadow = true;
  g.add(slab);

  // Yellow safety line along trackside edge
  const safety = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 41.4), edgeMat);
  safety.position.set(-1.35, 0.605, 0);
  g.add(safety);

  // Passenger shelter
  const shelter = new THREE.Group();
  shelter.position.set(0.35, 0.6, 0);
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.3, 6.4), glassMat);
  backWall.position.set(0.75, 1.15, 0);
  shelter.add(backWall);

  for (const sz of [-3.2, 3.2]) {
    const sideWall = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.3, 0.08), glassMat);
    sideWall.position.set(0, 1.15, sz);
    shelter.add(sideWall);
  }
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.14, 6.8), roofMat);
  roof.position.set(-0.05, 2.35, 0);
  roof.castShadow = true;
  shelter.add(roof);

  for (const sz of [-3.15, 0, 3.15]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.35, 0.1), frameMat);
    post.position.set(0.75, 1.17, sz);
    shelter.add(post);
  }
  const bench = new THREE.Mesh(
    new THREE.BoxGeometry(0.45, 0.08, 4.4),
    new THREE.MeshStandardMaterial({ color: 0x854d0e, roughness: 0.85 })
  );
  bench.position.set(0.4, 0.48, 0);
  shelter.add(bench);
  g.add(shelter);

  // Classic blue PKP station nameboard
  const signTex = createStationSignTexture('PIETRZYKOWICE ŻYWIECKIE');
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.4 });
  const signBoard = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.72, 3.4), signMat);
  signBoard.position.set(0.95, 2.75, 10.5);
  g.add(signBoard);
  for (const sz of [9.1, 11.9]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), frameMat);
    p.position.set(0.95, 1.45, sz);
    g.add(p);
  }

  // Approximate collider for the shelter so cars don't clip through it
  colliders.push({
    minX: px - 2.2,
    maxX: px + 2.2,
    minZ: pz - 2.2,
    maxZ: pz + 2.2,
    label: 'PKP Pietrzykowice Żywieckie',
  });

  return g;
}

/**
 * Builds the 3D railway line #139 along real OSM coordinates:
 * gravel ballast, instanced sleepers, twin steel rails, level crossing signs, and railway halt.
 */
export function buildRailroadNetwork(): RailroadBuildResult {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];

  if (OSM_RAILWAYS.length === 0) {
    return { group, colliders };
  }

  const ballastMat = new THREE.MeshStandardMaterial({
    map: createBallastTexture(),
    roughness: 0.96,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const railMat = new THREE.MeshStandardMaterial({
    color: 0x6b7280,
    metalness: 0.75,
    roughness: 0.32,
  });

  const sleeperTransforms: Array<{
    x: number;
    y: number;
    z: number;
    yaw: number;
    nx: number;
    ny: number;
    nz: number;
  }> = [];

  for (const rail of OSM_RAILWAYS) {
    if (rail.points.length < 2) continue;
    const sampled = resamplePolyline(rail.points, SAMPLE_STEP);

    // Ballast bed
    const ballastMesh = new THREE.Mesh(buildBallastGeometry(sampled), ballastMat);
    ballastMesh.receiveShadow = true;
    group.add(ballastMesh);

    // Left and right steel rails
    for (const off of [-RAIL_HALF_GAUGE, RAIL_HALF_GAUGE]) {
      const railMesh = new THREE.Mesh(buildRailGeometry(sampled, off), railMat);
      railMesh.castShadow = false;
      railMesh.receiveShadow = true;
      group.add(railMesh);
    }

    // Collect sleeper placements along the polyline
    for (let i = 0; i < sampled.length - 1; i++) {
      const [x1, z1] = sampled[i];
      const [x2, z2] = sampled[i + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.2) continue;
      const yaw = Math.atan2(dx, dz);
      const steps = Math.max(1, Math.floor(len / SLEEPER_SPACING));
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const sx = x1 + dx * t;
        const sz = z1 + dz * t;
        const bed = getRailBedHeight(sx, sz);
        const sy = bed + BALLAST_H + 0.03;
        // Level on a bridge's track bed, along the ground elsewhere
        const n = Math.abs(bed - getTerrainHeight(sx, sz)) > 0.01 ? { nx: 0, ny: 1, nz: 0 } : getTerrainNormal(sx, sz);
        sleeperTransforms.push({ x: sx, y: sy, z: sz, yaw, nx: n.nx, ny: n.ny, nz: n.nz });
      }
    }
  }

  // Instanced wooden/concrete railway sleepers
  if (sleeperTransforms.length > 0) {
    const sleeperGeo = new THREE.BoxGeometry(2.35, 0.09, 0.24);
    const sleeperMat = new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.92 });
    const inst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperTransforms.length);
    inst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const up = new THREE.Vector3(0, 1, 0);
    const norm = new THREE.Vector3();
    const tiltQ = new THREE.Quaternion();
    const yawQ = new THREE.Quaternion();

    sleeperTransforms.forEach((st, idx) => {
      norm.set(st.nx, st.ny, st.nz);
      tiltQ.setFromUnitVectors(up, norm);
      yawQ.setFromAxisAngle(up, st.yaw);
      dummy.position.set(st.x, st.y, st.z);
      dummy.quaternion.copy(tiltQ).multiply(yawQ);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  // Level crossings: St. Andrew's crosses (G-3) placed beside the road on both approaches
  for (const lc of LEVEL_CROSSINGS) {
    // Find nearest road segment to orient the crossing signs along the road
    let bestDirX = 1;
    let bestDirZ = 0;
    let bestRoadW = 8.5;
    let bestDist = Infinity;
    for (const r of ROADS) {
      const d = pointToSegmentDistance(lc.x, lc.z, r.x1, r.z1, r.x2, r.z2);
      if (d < bestDist) {
        bestDist = d;
        const dx = r.x2 - r.x1;
        const dz = r.z2 - r.z1;
        const l = Math.hypot(dx, dz) || 1;
        bestDirX = dx / l;
        bestDirZ = dz / l;
        bestRoadW = r.width;
      }
    }

    const rnx = -bestDirZ;
    const rnz = bestDirX;
    const roadOff = bestRoadW / 2 + 1.8;
    const railOff = 5.5;

    for (const side of [-1, 1]) {
      const sx = lc.x + bestDirX * railOff * side + rnx * roadOff * side;
      const sz = lc.z + bestDirZ * railOff * side + rnz * roadOff * side;
      const sign = createStAndrewsCrossSign();
      sign.position.set(sx, getTerrainHeight(sx, sz), sz);
      sign.rotation.y = Math.atan2(bestDirX * side, bestDirZ * side);
      group.add(sign);
    }
  }

  // Railway halt platform at PKP Pietrzykowice Żywieckie (if present in landmarks)
  const haltLm = LANDMARKS.find((lm) => lm.name.includes('Pietrzykowice'));
  if (haltLm) {
    let dirX = 0.7;
    let dirZ = 0.7;
    let bestD = Infinity;
    for (const rail of OSM_RAILWAYS) {
      for (let i = 0; i < rail.points.length - 1; i++) {
        const [x1, z1] = rail.points[i];
        const [x2, z2] = rail.points[i + 1];
        const d = pointToSegmentDistance(haltLm.x, haltLm.z, x1, z1, x2, z2);
        if (d < bestD) {
          bestD = d;
          const dx = x2 - x1;
          const dz = z2 - z1;
          const l = Math.hypot(dx, dz) || 1;
          dirX = dx / l;
          dirZ = dz / l;
        }
      }
    }
    group.add(buildRailwayHalt(haltLm.x, haltLm.z, dirX, dirZ, colliders));
  }

  return { group, colliders };
}
