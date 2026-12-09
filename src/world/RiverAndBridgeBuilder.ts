import * as THREE from 'three';
import { batchStaticBoxes } from './StaticBoxBatch';
import {
  BASIN_RIVERS,
  DAM_POLYGON,
  OsmBridge,
  ROAD_SURFACE_LIFT,
  PRZEGIBEK_ROUTE,
  ZARZECZE_BRIDGES,
  computeTerrainHeight,
  damLineZ,
  getDamCrestY,
  getTerrainHeight,
  getWaterFloorY,
} from './mapData';

export interface RiverBridgeResult {
  group: THREE.Group;
  update: (elapsedTime: number) => void;
}

function createRiverWaterTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#1e7b9e';
  ctx.fillRect(0, 0, S, S);
  let seed = 9191;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 420; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const len = 14 + rand() * 34;
    ctx.strokeStyle = rand() > 0.4 ? 'rgba(186,230,253,0.28)' : 'rgba(12,74,110,0.3)';
    ctx.lineWidth = 1.5 + rand() * 2.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 4, y + len);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createPebbleBankTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#7c786e';
  ctx.fillRect(0, 0, S, S);
  let seed = 3137;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const cols = ['#5d5952', '#949085', '#a8a296', '#69655d', '#827d73'];
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = cols[Math.floor(rand() * cols.length)];
    ctx.beginPath();
    ctx.ellipse(rand() * S, rand() * S, 1.5 + rand() * 3, 1 + rand() * 2, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function resample(pts: Array<[number, number]>, step: number): Array<[number, number]> {
  if (pts.length < 2) return pts;
  const out: Array<[number, number]> = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[i + 1];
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

function buildRiverWaterRibbon(
  pts: Array<[number, number]>,
  halfWidth: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let acc = 0;

  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    if (i > 0) acc += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const nx = -dz;
    const nz = dx;

    // Place water surface cleanly inside the carved channel, guaranteed above the riverbed mesh
    const lx = x - nx * halfWidth;
    const lz = z - nz * halfWidth;
    const rx = x + nx * halfWidth;
    const rz = z + nz * halfWidth;
    const centerBed = getTerrainHeight(x, z);
    const leftBed = getTerrainHeight(lx, lz);
    const rightBed = getTerrainHeight(rx, rz);
    const y = Math.max(getWaterFloorY(x, z, 0.28), centerBed + 1.25, Math.min(leftBed, rightBed) + 0.35);

    positions.push(lx, y, lz);
    positions.push(rx, y, rz);
    uvs.push(0, acc * 0.08);
    uvs.push(1, acc * 0.08);

    if (i > 0) {
      const a = (i - 1) * 2;
      const b = i * 2;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a draped pebble bank strip hugging the carved terrain along both sides of the river. */
function buildRiverBankRibbon(
  pts: Array<[number, number]>,
  halfWidth: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const offsets = [-halfWidth, -halfWidth * 0.55, 0, halfWidth * 0.55, halfWidth];
  const uVals = [0, 0.25, 0.5, 0.75, 1];
  let acc = 0;

  for (let i = 0; i < pts.length; i++) {
    const [x, z] = pts[i];
    if (i > 0) acc += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const nx = -dz;
    const nz = dx;

    for (let k = 0; k < 5; k++) {
      const px = x + nx * offsets[k];
      const pz = z + nz * offsets[k];
      const py = getTerrainHeight(px, pz) + 0.09;
      positions.push(px, py, pz);
      uvs.push(uVals[k], acc * 0.12);
    }

    if (i > 0) {
      const a = (i - 1) * 5;
      const b = i * 5;
      for (let k = 0; k < 4; k++) {
        indices.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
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

const sharedConcreteMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.88 });
const sharedDarkConcreteMat = new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.92 });
const sharedAsphaltMat = new THREE.MeshStandardMaterial({ color: 0x2f343b, roughness: 0.85 });
const sharedSteelMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.65, roughness: 0.38 });
const sharedRailTrussMat = new THREE.MeshStandardMaterial({ color: 0x3b4d5e, metalness: 0.6, roughness: 0.42 });

/**
 * Builds a 3D road or railroad bridge spanning between bridge.points[0] and bridge.points[last].
 */
export function buildBridgeMesh(bridge: OsmBridge): THREE.Group {
  const g = new THREE.Group();
  if (bridge.points.length < 2) return g;

  const p0 = bridge.points[0];
  const p1 = bridge.points[bridge.points.length - 1];
  const dx = p1[0] - p0[0];
  const dz = p1[1] - p0[1];
  const len = Math.hypot(dx, dz);
  if (len < 6) return g;

  const ux = dx / len;
  const uz = dz / len;
  const yaw = Math.atan2(ux, uz);

  const y0 = getTerrainHeight(p0[0], p0[1]) + (bridge.kind === 'road' ? ROAD_SURFACE_LIFT.main : 0.2);
  const y1 = getTerrainHeight(p1[0], p1[1]) + (bridge.kind === 'road' ? ROAD_SURFACE_LIFT.main : 0.2);
  const hw = bridge.width / 2;

  const segs = Math.max(6, Math.ceil(len / 6));
  const archH = bridge.kind === 'road' ? 0.35 : 0.2;
  const deckYAt = (t: number) => {
    const s = Math.sin(t * Math.PI);
    return y0 + (y1 - y0) * t + archH * s * s;
  };

  // Build arched deck segments (exact match with getBridgeDeckHeight in mapData.ts)
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const tm = (t0 + t1) * 0.5;
    const segLen = len / segs + 0.15;

    const ya = deckYAt(t0);
    const yb = deckYAt(t1);
    const ym = (ya + yb) * 0.5;
    const pitch = Math.atan2(ya - yb, len / segs);

    const sx = p0[0] + dx * tm;
    const sz = p0[1] + dz * tm;

    const segGroup = new THREE.Group();
    segGroup.position.set(sx, ym, sz);
    segGroup.rotation.order = 'YXZ';
    segGroup.rotation.y = yaw;
    segGroup.rotation.x = pitch;

    // Concrete structural slab (top flush at local y = -0.02 so roadTop sits flush at y = 0)
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(bridge.width + 1.1, 0.52, segLen),
      sharedConcreteMat
    );
    slab.position.y = -0.28;
    slab.receiveShadow = true;
    slab.castShadow = true;
    segGroup.add(slab);

    if (bridge.kind === 'road') {
      // Asphalt driving surface (top exactly at local y = 0 = getBridgeDeckHeight)
      const roadTop = new THREE.Mesh(
        new THREE.BoxGeometry(bridge.width, 0.04, segLen),
        sharedAsphaltMat
      );
      roadTop.position.y = -0.02;
      roadTop.receiveShadow = true;
      segGroup.add(roadTop);

      // Side curbs & steel guardrails
      for (const side of [-1, 1]) {
        const curb = new THREE.Mesh(
          new THREE.BoxGeometry(0.45, 0.26, segLen),
          sharedDarkConcreteMat
        );
        curb.position.set(side * (hw + 0.3), 0.14, 0);
        segGroup.add(curb);

        const topRail = new THREE.Mesh(
          new THREE.BoxGeometry(0.1, 0.1, segLen),
          sharedSteelMat
        );
        topRail.position.set(side * (hw + 0.42), 1.05, 0);
        segGroup.add(topRail);

        const midRail = new THREE.Mesh(
          new THREE.BoxGeometry(0.08, 0.08, segLen),
          sharedSteelMat
        );
        midRail.position.set(side * (hw + 0.42), 0.65, 0);
        segGroup.add(midRail);

        const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.9, 0.1), sharedSteelMat);
        post.position.set(side * (hw + 0.42), 0.62, 0);
        segGroup.add(post);
      }
    } else {
      // Railroad bridge: steel truss side girders & diagonal bracing
      for (const side of [-1, 1]) {
        const bottomChord = new THREE.Mesh(
          new THREE.BoxGeometry(0.28, 0.32, segLen),
          sharedRailTrussMat
        );
        bottomChord.position.set(side * (hw + 0.25), 0.16, 0);
        segGroup.add(bottomChord);

        const topChord = new THREE.Mesh(
          new THREE.BoxGeometry(0.26, 0.26, segLen),
          sharedRailTrussMat
        );
        topChord.position.set(side * (hw + 0.25), 2.35, 0);
        segGroup.add(topChord);

        const vertical = new THREE.Mesh(
          new THREE.BoxGeometry(0.22, 2.3, 0.22),
          sharedRailTrussMat
        );
        vertical.position.set(side * (hw + 0.25), 1.25, 0);
        vertical.castShadow = true;
        segGroup.add(vertical);

        const diag = new THREE.Mesh(
          new THREE.BoxGeometry(0.16, 0.16, Math.hypot(segLen, 2.2)),
          sharedRailTrussMat
        );
        diag.position.set(side * (hw + 0.25), 1.25, 0);
        diag.rotation.x = (i % 2 === 0 ? 1 : -1) * Math.atan2(2.2, segLen);
        segGroup.add(diag);
      }
    }

    g.add(segGroup);
  }

  // Concrete piers & abutments reaching down into the riverbed
  const pierCount = Math.max(2, Math.floor(len / 22) + 1);
  for (let p = 0; p < pierCount; p++) {
    const t = p / (pierCount - 1);
    const px = p0[0] + dx * t;
    const pz = p0[1] + dz * t;
    const deckY = deckYAt(t);
    const bedY = computeTerrainHeight(px, pz) - 1.5;
    const h = Math.max(1.5, deckY - 0.4 - bedY);

    const pier = new THREE.Mesh(
      new THREE.BoxGeometry(bridge.width + 0.4, h, p === 0 || p === pierCount - 1 ? 2.4 : 1.4),
      sharedDarkConcreteMat
    );
    pier.position.set(px, bedY + h * 0.5, pz);
    pier.rotation.y = yaw;
    pier.castShadow = true;
    pier.receiveShadow = true;
    g.add(pier);
  }

  batchStaticBoxes(g);
  return g;
}

/**
 * Builds Zapora w Tresnej (Tresna Dam) on the northern edge of Jezioro Żywieckie: a concrete body
 * under the crest road (DW 948), reaching down to the Soła valley below the dam. Its top sits just
 * under the level crest road bed (see przegibekCorridor.ts), so the road runs on top of it.
 */
function buildTresnaDam(): THREE.Group {
  const g = new THREE.Group();
  if (DAM_POLYGON.length < 3 || PRZEGIBEK_ROUTE.length < 2) return g;

  // Crest = route vertices on the dam body: past the spillway bridge, up to the west abutment
  const crest = PRZEGIBEK_ROUTE.filter(([x, z]) => x >= 2150 && x <= 2442 && z <= -3040 && z >= -3125);
  const topY = getDamCrestY() - 0.25;
  const bottomY = -48;
  const bodyWidth = 15;
  for (let i = 0; i < crest.length - 1; i++) {
    const [x0, z0] = crest[i];
    const [x1, z1] = crest[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.5) continue;
    const body = new THREE.Mesh(new THREE.BoxGeometry(bodyWidth, topY - bottomY, len + 1.2), sharedConcreteMat);
    body.position.set((x0 + x1) / 2, (topY + bottomY) / 2, (z0 + z1) / 2);
    body.rotation.y = Math.atan2(x1 - x0, z1 - z0);
    body.receiveShadow = true;
    body.castShadow = true;
    g.add(body);
  }

  // Spillway piers on the downstream face
  for (let k = 1; k <= 5; k++) {
    const p = crest[Math.floor((k * (crest.length - 1)) / 6)];
    if (!p) continue;
    const pierH = topY - bottomY - 3;
    const pier = new THREE.Mesh(new THREE.BoxGeometry(3.2, pierH, 6), sharedDarkConcreteMat);
    pier.position.set(p[0], bottomY + pierH / 2, p[1] - 9.5);
    pier.castShadow = true;
    g.add(pier);
  }

  batchStaticBoxes(g);
  return g;
}

/** True for river points on Zapora w Tresnej, where the crest road crosses the outflow. */
function isOnDam(x: number, z: number): boolean {
  // Wide enough to cover the dam's embankments either side of the crest road
  return x > 2140 && x < 2475 && Math.abs(z - damLineZ(x)) < 42;
}

/** Splits a river polyline into runs that do not cross the dam. */
function splitAtDam(pts: Array<[number, number]>): Array<Array<[number, number]>> {
  const runs: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  for (const p of pts) {
    if (isOnDam(p[0], p[1])) {
      if (cur.length >= 2) runs.push(cur);
      cur = [];
    } else cur.push(p);
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

/**
 * Builds Żylica, Kalonka, Soła rivers, Zarzecze bridges (ul. Beskidzka bridge, railroad bridge,
 * ul. Żywiecka bridge), and Zapora w Tresnej.
 */
export function buildRiversAndCoreBridges(): RiverBridgeResult {
  const group = new THREE.Group();

  const riverTex = createRiverWaterTexture();
  const riverMat = new THREE.MeshStandardMaterial({
    map: riverTex,
    color: 0x2699c2,
    roughness: 0.18,
    metalness: 0.35,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });

  const bankMat = new THREE.MeshStandardMaterial({
    map: createPebbleBankTexture(),
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  for (const river of BASIN_RIVERS) {
    if (river.points.length < 2) continue;
    for (const sampled of splitAtDam(resample(river.points, 5))) {
      // Draped pebble riverbed & bank strips hugging the carved channel
      const bedMesh = new THREE.Mesh(buildRiverBankRibbon(sampled, river.width * 0.72), bankMat);
      bedMesh.receiveShadow = true;
      group.add(bedMesh);

      // Animated flowing water surface cleanly visible above the riverbed
      const waterMesh = new THREE.Mesh(buildRiverWaterRibbon(sampled, river.width * 0.52), riverMat);
      waterMesh.receiveShadow = true;
      group.add(waterMesh);
    }
  }

  // Core Zarzecze bridges (ul. Beskidzka, Most kolejowy, ul. Żywiecka)
  for (const br of ZARZECZE_BRIDGES) {
    group.add(buildBridgeMesh(br));
  }

  // Tresna Dam
  group.add(buildTresnaDam());

  return {
    group,
    update(elapsedTime: number) {
      riverTex.offset.y = -(elapsedTime * 0.22) % 1;
    },
  };
}
