import * as THREE from 'three';
import {
  BASIN_RIVERS,
  DAM_POLYGON,
  OsmBridge,
  ROAD_SURFACE_LIFT,
  PRZEGIBEK_ROUTE,
  ZARZECZE_BRIDGES,
  computeTerrainHeight,
  damLineZ,
  getBridgeDeckProfileY,
  getDamCrestY,
  getRailBridgeProfileY,
  getTerrainHeight,
  riverWaterHalfWidth,
  riverWaterSurfaceY,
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
    // (the same height the bridges over it clear, see riverWaterSurfaceY)
    const lx = x - nx * halfWidth;
    const lz = z - nz * halfWidth;
    const rx = x + nx * halfWidth;
    const rz = z + nz * halfWidth;
    const y = riverWaterSurfaceY(x, z, nx, nz, halfWidth);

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

/** Rail deck top above the track bed (getRailBedHeight): the ballast (+0.16 m) lies on the slab. */
const RAIL_DECK_LIFT = 0.1;
/**
 * A road deck's own asphalt lies this far under the driving surface (getBridgeDeckHeight): the
 * road ribbon (RoadBuilder in the core, WorldStreamer outside it) lies on top of it, carrying the
 * lane markings, so the two never share a plane.
 */
const DECK_SKIN = 0.05;
/** Road deck cross sections at most this far apart, so the deck never strays from the profile. */
const DECK_STEP = 1.5;

/** Concrete piers & abutments of a bridge, reaching down into the riverbed. */
function forEachBridgePier(
  p0: [number, number],
  dx: number,
  dz: number,
  len: number,
  deckYAt: (t: number) => number,
  fn: (px: number, pz: number, bedY: number, h: number, thick: number) => void
): void {
  const pierCount = Math.max(2, Math.floor(len / 22) + 1);
  for (let p = 0; p < pierCount; p++) {
    const t = p / (pierCount - 1);
    const px = p0[0] + dx * t;
    const pz = p0[1] + dz * t;
    const bedY = computeTerrainHeight(px, pz) - 1.5;
    const h = Math.max(1.5, deckYAt(t) - 0.4 - bedY);
    fn(px, pz, bedY, h, p === 0 || p === pierCount - 1 ? 2.4 : 1.4);
  }
}

/**
 * Indexed geometry of boxes in a bridge's frame (r = right across the deck, up, u = along it):
 * swept boxes follow the deck profile section by section with shared vertices, so slab, kerbs
 * and rails run unbroken from end to end.
 */
class DeckGeometry {
  private readonly pos: number[] = [];
  private readonly idx: number[] = [];
  constructor(
    private readonly rx: number,
    private readonly rz: number,
    private readonly ux: number,
    private readonly uz: number
  ) {}

  private v(x: number, y: number, z: number): number {
    this.pos.push(x, y, z);
    return this.pos.length / 3 - 1;
  }

  /** Quad a-b-c-d (in loop order) facing (nx, ny, nz). */
  private quad(a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number): void {
    const p = this.pos;
    const e1x = p[b * 3] - p[a * 3];
    const e1y = p[b * 3 + 1] - p[a * 3 + 1];
    const e1z = p[b * 3 + 2] - p[a * 3 + 2];
    const e2x = p[c * 3] - p[a * 3];
    const e2y = p[c * 3 + 1] - p[a * 3 + 1];
    const e2z = p[c * 3 + 2] - p[a * 3 + 2];
    const dot = (e1y * e2z - e1z * e2y) * nx + (e1z * e2x - e1x * e2z) * ny + (e1x * e2y - e1y * e2x) * nz;
    if (dot >= 0) this.idx.push(a, b, c, a, c, d);
    else this.idx.push(a, c, b, a, d, c);
  }

  /**
   * Box swept along `secs` (centre x, z and deck Y): across [o0, o1] from the axis, from y0 to
   * y1 above the deck at each section.
   */
  sweep(secs: Array<{ x: number; z: number; y: number }>, o0: number, o1: number, y0: number, y1: number): void {
    const { rx, rz, ux, uz } = this;
    const at = (s: { x: number; z: number; y: number }, o: number, dy: number) =>
      this.v(s.x + rx * o, s.y + dy, s.z + rz * o);
    // Faces: [corner A, corner B, outward normal across (r) and up]
    const faces: Array<[[number, number], [number, number], number, number]> = [
      [[o0, y1], [o1, y1], 0, 1],
      [[o0, y0], [o1, y0], 0, -1],
      [[o0, y0], [o0, y1], -1, 0],
      [[o1, y0], [o1, y1], 1, 0],
    ];
    for (const [[ao, ay], [bo, by], fr, fy] of faces) {
      let prev: [number, number] | null = null;
      for (const s of secs) {
        const cur: [number, number] = [at(s, ao, ay), at(s, bo, by)];
        if (prev) this.quad(prev[0], prev[1], cur[1], cur[0], rx * fr, fy, rz * fr);
        prev = cur;
      }
    }
    for (const [s, dir] of [
      [secs[0], -1],
      [secs[secs.length - 1], 1],
    ] as const) {
      this.quad(at(s, o0, y0), at(s, o1, y0), at(s, o1, y1), at(s, o0, y1), ux * dir, 0, uz * dir);
    }
  }

  /** Upright box centred at (x, z), from y0 to y1, `w` across the deck and `d` along it. */
  box(x: number, z: number, y0: number, y1: number, w: number, d: number): void {
    const { rx, rz, ux, uz } = this;
    const c = (i: number, j: number, y: number) =>
      this.v(x + rx * (w / 2) * i + ux * (d / 2) * j, y, z + rz * (w / 2) * i + uz * (d / 2) * j);
    for (const [y, ny] of [
      [y0, -1],
      [y1, 1],
    ]) {
      this.quad(c(-1, -1, y), c(1, -1, y), c(1, 1, y), c(-1, 1, y), 0, ny, 0);
    }
    for (const i of [-1, 1]) {
      this.quad(c(i, -1, y0), c(i, 1, y0), c(i, 1, y1), c(i, -1, y1), rx * i, 0, rz * i);
      this.quad(c(-1, i, y0), c(1, i, y0), c(1, i, y1), c(-1, i, y1), ux * i, 0, uz * i);
    }
  }

  get isEmpty(): boolean {
    return this.idx.length === 0;
  }

  toGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setIndex(this.idx);
    geo.computeVertexNormals();
    return geo;
  }
}

/**
 * Road bridge deck: slab, asphalt, kerbs, railings and piers, swept along the deck profile every
 * DECK_STEP m (one mesh per material). The asphalt sits DECK_SKIN under the profile, under the
 * road ribbon that carries the driving surface (see DECK_SKIN).
 */
function buildRoadDeck(
  g: THREE.Group,
  p0: [number, number],
  ux: number,
  uz: number,
  len: number,
  hw: number,
  deckYAt: (t: number) => number
): void {
  // Right across the deck (local +X of the old per-segment groups; BRIDGE_BARRIERS use the same)
  const rx = uz;
  const rz = -ux;
  const n = Math.max(8, Math.ceil(len / DECK_STEP));
  const secs: Array<{ x: number; z: number; y: number }> = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    secs.push({ x: p0[0] + ux * len * t, z: p0[1] + uz * len * t, y: deckYAt(t) });
  }

  const slab = new DeckGeometry(rx, rz, ux, uz);
  const asphalt = new DeckGeometry(rx, rz, ux, uz);
  const dark = new DeckGeometry(rx, rz, ux, uz);
  const steel = new DeckGeometry(rx, rz, ux, uz);
  const top = -DECK_SKIN;
  asphalt.sweep(secs, -hw, hw, top - 0.04, top);
  slab.sweep(secs, -(hw + 0.55), hw + 0.55, top - 0.56, top - 0.04);
  for (const side of [-1, 1]) {
    const kerb = side * (hw + 0.3);
    dark.sweep(secs, kerb - 0.225, kerb + 0.225, top - 0.04, 0.27);
    const rail = side * (hw + 0.42);
    steel.sweep(secs, rail - 0.05, rail + 0.05, 1.0, 1.1);
    steel.sweep(secs, rail - 0.04, rail + 0.04, 0.61, 0.69);
    // Posts about every 2 m, standing on the kerb
    const posts = Math.max(2, Math.round(len / 2) + 1);
    for (let k = 0; k < posts; k++) {
      const t = (0.15 + (len - 0.3) * (k / (posts - 1))) / len;
      const y = deckYAt(t);
      steel.box(p0[0] + ux * len * t + rx * rail, p0[1] + uz * len * t + rz * rail, y + 0.17, y + 1.07, 0.1, 0.1);
    }
  }
  const dx = ux * len;
  const dz = uz * len;
  forEachBridgePier(p0, dx, dz, len, deckYAt, (px, pz, bedY, h, thick) => {
    dark.box(px, pz, bedY, bedY + h, 2 * hw + 0.4, thick);
  });

  const add = (geo: DeckGeometry, mat: THREE.Material, cast: boolean) => {
    if (geo.isEmpty) return;
    const mesh = new THREE.Mesh(geo.toGeometry(), mat);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    g.add(mesh);
  };
  add(slab, sharedConcreteMat, true);
  add(asphalt, sharedAsphaltMat, false);
  add(dark, sharedDarkConcreteMat, true);
  add(steel, sharedSteelMat, false);
}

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
    // Road decks follow getBridgeDeckHeight exactly (river bridges rise to clear the water);
    // rail decks carry the track bed of getRailBedHeight
    const profile =
      bridge.kind === 'road' ? getBridgeDeckProfileY(bridge.id, t) : getRailBridgeProfileY(bridge.id, t);
    if (profile !== null) return bridge.kind === 'road' ? profile : profile + RAIL_DECK_LIFT;
    const s = Math.sin(t * Math.PI);
    return y0 + (y1 - y0) * t + archH * s * s;
  };

  if (bridge.kind === 'road') {
    buildRoadDeck(g, p0, ux, uz, len, hw, deckYAt);
    return g;
  }

  // Rail bridge: deck segments with steel truss sides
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

    // Concrete structural slab (top at local y = -0.02, just under the ballast)
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(bridge.width + 1.1, 0.52, segLen),
      sharedConcreteMat
    );
    slab.position.y = -0.28;
    slab.receiveShadow = true;
    slab.castShadow = true;
    segGroup.add(slab);

    // Steel truss side girders & diagonal bracing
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

    g.add(segGroup);
  }

  // Concrete piers & abutments reaching down into the riverbed
  forEachBridgePier(p0, dx, dz, len, deckYAt, (px, pz, bedY, h, thick) => {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(bridge.width + 0.4, h, thick), sharedDarkConcreteMat);
    pier.position.set(px, bedY + h * 0.5, pz);
    pier.rotation.y = yaw;
    pier.castShadow = true;
    pier.receiveShadow = true;
    g.add(pier);
  });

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
      const waterMesh = new THREE.Mesh(buildRiverWaterRibbon(sampled, riverWaterHalfWidth(river)), riverMat);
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
