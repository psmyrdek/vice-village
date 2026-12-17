import { dustWithSnow } from './SnowCover';
import * as THREE from 'three';
import {
  BASIN_BRIDGES,
  BASIN_RIVERS,
  OsmBridge,
  ROAD_SURFACE_LIFT,
  ZARZECZE_BRIDGES,
  computeTerrainHeight,
  damChuteRailLine,
  damLineZ,
  FLY_GIRDER,
  flyoverSections,
  flyoverSupports,
  getBridgeDeckProfileY,
  getDamCrestY,
  getRailBridgeProfileY,
  getTerrainHeight,
  isPointInLake,
  offsetPolyline,
  riverWaterHalfWidth,
  riverWaterSurfaceY,
  getWaterFloorY,
  TERRAIN_SIZE,
  TERRAIN_SEGMENTS,
} from './mapData';
import {
  DAM_CREST_LINE,
  DAM_RAIL_OFFSET,
  chuteSignedDistance,
  damRipRapWeight,
  damUpstreamPavingWeight,
} from './tresnaDam';
import { LOWER_LAKE_LEVEL, signedLowerLakeDistance } from './przegibekCorridor';
import { SPILLWAY_BRIDGE } from './tresnaNmt';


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

function streamSection(x: number, z: number, nx: number, nz: number, halfWidth: number) {
  // A stream narrower than two terrain cells often has its low point pushed to
  // one side by the graded road shoulder. Follow the actual trough and leave
  // just a shallow flow above its bed. Stay inside the cleared riparian strip.
  let bed = getTerrainHeight(x, z);
  let offset = 0;
  for (let i = 1; i <= 4; i++) {
    for (const sign of [-1, 1]) {
      const d = sign * i * halfWidth / 4;
      const h = getTerrainHeight(x + nx * d, z + nz * d);
      if (h < bed) {
        offset = d;
        bed = h;
      }
    }
  }
  return { y: Math.max(getWaterFloorY(x, z, 0.28), bed + 0.45), offset: offset * 0.75 };
}

function buildRiverRibbons(pts: Array<[number, number]>, halfWidth: number, bankWidth: number) {
  const water = { positions: [] as number[], uvs: [] as number[], indices: [] as number[] };
  const bank = { positions: [] as number[], uvs: [] as number[], indices: [] as number[] };
  const stream = halfWidth < TERRAIN_SIZE / TERRAIN_SEGMENTS;
  const offsets = stream
    ? [-bankWidth, -halfWidth, -halfWidth * 0.6, 0, halfWidth * 0.6, halfWidth, bankWidth]
    : [-bankWidth, -bankWidth * 0.55, 0, bankWidth * 0.55, bankWidth];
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

    const { y: flowY, offset } = stream
      ? streamSection(x, z, nx, nz, halfWidth)
      : { y: riverWaterSurfaceY(x, z, nx, nz, halfWidth), offset: 0 };
    // Ease the tailwater into the lower lake instead of ending the
    // animated ribbon half a metre above the still surface at the outlet.
    const join = THREE.MathUtils.smoothstep(signedLowerLakeDistance(x, z), -10, 0);
    const y = THREE.MathUtils.lerp(flowY, LOWER_LAKE_LEVEL - 0.35, join);
    const cx = x + nx * offset;
    const cz = z + nz * offset;
    water.positions.push(cx - nx * halfWidth, y, cz - nz * halfWidth, cx + nx * halfWidth, y, cz + nz * halfWidth);
    water.uvs.push(0, acc * 0.08, 1, acc * 0.08);

    for (let k = 0; k < offsets.length; k++) {
      const d = offsets[k];
      const px = cx + nx * d;
      const pz = cz + nz * d;
      let py = getTerrainHeight(px, pz) + 0.09;
      // Close the exposed edge where the coarse ground falls away on the
      // downhill side. The outermost row returns to the terrain.
      if (stream && Math.abs(d) === halfWidth) py = Math.max(py, y + 0.04);
      bank.positions.push(px, py, pz);
      bank.uvs.push(k / (offsets.length - 1), acc * 0.12);
    }
  }

  function ribbon(data: typeof water, cols: number) {
    for (let i = 1; i < pts.length; i++) {
      for (let k = 0; k < cols - 1; k++) {
        const a = (i - 1) * cols + k;
        const b = a + cols;
        data.indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
    geo.setIndex(data.indices);
    geo.computeVertexNormals();
    return geo;
  }
  return { water: ribbon(water, 2), bank: ribbon(bank, offsets.length) };
}

const sharedConcreteMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.88 });
const sharedDarkConcreteMat = new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.92 });
const sharedAsphaltMat = new THREE.MeshStandardMaterial({ color: 0x2f343b, roughness: 0.85 });
sharedAsphaltMat.name = 'asphalt-bridge'; // weather also reaches streamed copies of this shared material
dustWithSnow(sharedAsphaltMat);
dustWithSnow(sharedConcreteMat);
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

/** A section of a swept deck; `rx`, `rz` its own vector across where the deck bends (mitred). */
interface DeckSection {
  x: number;
  z: number;
  y: number;
  rx?: number;
  rz?: number;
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
  sweep(secs: ReadonlyArray<DeckSection>, o0: number, o1: number, y0: number, y1: number): void {
    const { rx, rz, ux, uz } = this;
    const at = (s: DeckSection, o: number, dy: number) =>
      this.v(s.x + (s.rx ?? rx) * o, s.y + dy, s.z + (s.rz ?? rz) * o);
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
        if (prev) this.quad(prev[0], prev[1], cur[1], cur[0], (s.rx ?? rx) * fr, fy, (s.rz ?? rz) * fr);
        prev = cur;
      }
    }
    for (const [s, dir] of [
      [secs[0], -1],
      [secs[secs.length - 1], 1],
    ] as const) {
      const [ex, ez] = s.rx !== undefined ? [-s.rz!, s.rx] : [ux, uz];
      this.quad(at(s, o0, y0), at(s, o1, y0), at(s, o1, y1), at(s, o0, y1), ex * dir, 0, ez * dir);
    }
  }

  /** Upright box centred at (x, z), from y0 to y1, `w` across the deck and `d` along it (`across`: its own right vector on a bend). */
  box(x: number, z: number, y0: number, y1: number, w: number, d: number, across?: { rx: number; rz: number }): void {
    const rx = across ? across.rx : this.rx;
    const rz = across ? across.rz : this.rz;
    const ux = across ? -rz : this.ux;
    const uz = across ? rx : this.uz;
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
 * A flyover (mapData.ts, FLYOVER_DECKS): slab, box girder, kerbs and railings swept along the way
 * round its bends, abutments where it lands, piers between them.
 */
function buildFlyover(g: THREE.Group, id: string): void {
  const f = flyoverSections(id, DECK_STEP);
  if (!f) return;
  const { secs, hw } = f;
  const first = secs[0];
  const slab = new DeckGeometry(first.rx, first.rz, -first.rz, first.rx);
  const asphalt = new DeckGeometry(first.rx, first.rz, -first.rz, first.rx);
  const dark = new DeckGeometry(first.rx, first.rz, -first.rz, first.rx);
  const steel = new DeckGeometry(first.rx, first.rz, -first.rz, first.rx);
  const top = -DECK_SKIN;
  asphalt.sweep(secs, -hw, hw, top - 0.04, top);
  slab.sweep(secs, -(hw + 0.55), hw + 0.55, top - 0.34, top - 0.04);
  // The girder under it, set in from the edges
  slab.sweep(secs, -hw * 0.62, hw * 0.62, top - FLY_GIRDER, top - 0.34);
  for (const { side, secs: run } of f.rails) {
    const kerb = side * (hw + 0.3);
    dark.sweep(run, kerb - 0.225, kerb + 0.225, top - 0.04, 0.27);
    const rail = side * (hw + 0.42);
    steel.sweep(run, rail - 0.05, rail + 0.05, 1.0, 1.1);
    steel.sweep(run, rail - 0.04, rail + 0.04, 0.61, 0.69);
    let next = run[0].s + 0.15;
    for (const c of run) {
      if (c.s < next) continue;
      next = c.s + 2;
      steel.box(c.x + c.rx * rail, c.z + c.rz * rail, c.y + 0.17, c.y + 1.07, 0.1, 0.1, c);
    }
  }
  // Abutments where it lands, and piers of two columns under a crossbeam (solid: BRIDGE_BARRIERS)
  for (const p of flyoverSupports(id)) {
    const under = p.y + top - FLY_GIRDER;
    if (p.abutment) {
      const low = Math.min(...[-1, 0, 1].flatMap((o) => [-3, 3].map((u) => computeTerrainHeight(p.x + p.rx * o * hw - p.rz * u, p.z + p.rz * o * hw + p.rx * u))));
      dark.box(p.x, p.z, low - 1.5, p.y + top - 0.34, 2 * hw + 1.1, 1.6, p);
      continue;
    }
    dark.box(p.x, p.z, under - 0.6, under, hw * 1.5, 1.3, p);
    for (const o of [-1, 1]) {
      const x = p.x + p.rx * o * hw * 0.5;
      const z = p.z + p.rz * o * hw * 0.5;
      dark.box(x, z, computeTerrainHeight(x, z) - 1.5, under - 0.6, 0.95, 0.95, p);
    }
  }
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
  if (bridge.fly) {
    buildFlyover(g, bridge.id);
    return g;
  }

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

/** Canvas texture of `n` random stones on `base` (rip-rap, paving joints are drawn separately). */
function createStoneTexture(base: string, cols: string[], n: number, rMin: number, rMax: number, seed0: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  let seed = seed0;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < n; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const rx = rMin + rand() * (rMax - rMin);
    const ry = rx * (0.55 + rand() * 0.4);
    const a = rand() * Math.PI;
    // Drawn on every wrap so the tile repeats without seams
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.ellipse(x + ox + 1, y + oy + 1.5, rx, ry, a, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = cols[i % cols.length];
        ctx.beginPath();
        ctx.ellipse(x + ox, y + oy, rx, ry, a, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Weathered concrete slabs with joints every `S / 4` texels. */
function createSlabTexture(base: string, joint: string, seed0: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);
  let seed = seed0;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  // Stains and wear
  for (let i = 0; i < 260; i++) {
    ctx.fillStyle = `rgba(${rand() < 0.5 ? '40,40,36' : '255,255,248'},${0.03 + rand() * 0.05})`;
    ctx.beginPath();
    ctx.arc(rand() * S, rand() * S, 3 + rand() * 22, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = joint;
  ctx.lineWidth = 2;
  for (let k = 0; k <= 4; k++) {
    const v = (k * S) / 4;
    ctx.beginPath();
    ctx.moveTo(v, 0);
    ctx.lineTo(v, S);
    ctx.moveTo(0, v);
    ctx.lineTo(S, v);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Cell of the terrain lattice the streamed high-LOD tiles use (WorldStreamer: 800 m / 160). */
const DRAPE_CELL = 5;

/**
 * A surface laid on the terrain over [minX, maxX] x [minZ, maxZ]: vertices on the terrain
 * mesh's own 5 m lattice (same heights, same diagonal as THREE.PlaneGeometry), lifted `lift`,
 * so it lies parallel to the ground instead of cutting through its facets. `weight` (0..1) is
 * the vertex alpha: cells with no weight are left out, edges fade over one cell. `uvScale`
 * metres per texture repeat, in world x / z.
 */
function buildTerrainDrape(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  weight: (x: number, z: number) => number,
  mat: THREE.Material,
  lift: number,
  uvScale: number
): THREE.Mesh | null {
  const x0 = Math.floor(minX / DRAPE_CELL) * DRAPE_CELL;
  const z0 = Math.floor(minZ / DRAPE_CELL) * DRAPE_CELL;
  const nx = Math.ceil((maxX - x0) / DRAPE_CELL);
  const nz = Math.ceil((maxZ - z0) / DRAPE_CELL);
  const W = new Float32Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) W[j * (nx + 1) + i] = Math.max(0, Math.min(1, weight(x0 + i * DRAPE_CELL, z0 + j * DRAPE_CELL)));
  }
  const vIndex = new Int32Array((nx + 1) * (nz + 1)).fill(-1);
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const vert = (i: number, j: number): number => {
    const k = j * (nx + 1) + i;
    if (vIndex[k] >= 0) return vIndex[k];
    const x = x0 + i * DRAPE_CELL;
    const z = z0 + j * DRAPE_CELL;
    vIndex[k] = pos.length / 3;
    pos.push(x, getTerrainHeight(x, z) + lift, z);
    col.push(1, 1, 1, W[k]);
    uv.push(x / uvScale, z / uvScale);
    return vIndex[k];
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      if (W[a] + W[a + 1] + W[a + nx + 1] + W[a + nx + 2] < 0.02) continue;
      // A (i, j), B (i, j + 1), C (i + 1, j + 1), D (i + 1, j): split along B-D like the terrain
      const A = vert(i, j);
      const B = vert(i, j + 1);
      const C = vert(i + 1, j + 1);
      const D = vert(i + 1, j);
      idx.push(A, B, D, B, C, D);
    }
  }
  if (idx.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function drapeMaterial(map: THREE.Texture, color: number, roughness: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map,
    color,
    roughness,
    vertexColors: true, // alpha only (see buildTerrainDrape)
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

/**
 * Boxes swept along a polyline at `off` across it (left of travel positive), from y0 to y1 above
 * `yAt` at each vertex, mitred at the bends; plus `posts` (spacing, size, height) standing on it.
 */
class LineSweep {
  readonly pos: number[] = [];
  readonly idx: number[] = [];

  private quad(a: number[], b: number[], c: number[], d: number[]): void {
    const i = this.pos.length / 3;
    this.pos.push(...a, ...b, ...c, ...d);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  sweep(line: Array<[number, number]>, ys: number[], halfW: number, y0: number, y1: number): void {
    const inner = offsetPolyline(line, -halfW);
    const outer = offsetPolyline(line, halfW);
    const p = (q: [number, number], y: number) => [q[0], y, q[1]];
    for (let k = 0; k < line.length - 1; k++) {
      const [ia, ib, oa, ob] = [inner[k], inner[k + 1], outer[k], outer[k + 1]];
      const [ya, yb] = [ys[k], ys[k + 1]];
      this.quad(p(oa, ya + y1), p(ob, yb + y1), p(ib, yb + y1), p(ia, ya + y1)); // top
      this.quad(p(oa, ya + y0), p(oa, ya + y1), p(ia, ya + y1), p(ia, ya + y0)); // start cap (hidden mostly)
      this.quad(p(ib, yb + y0), p(ib, yb + y1), p(ob, yb + y1), p(ob, yb + y0)); // end cap
      this.quad(p(ia, ya + y0), p(ia, ya + y1), p(ib, yb + y1), p(ib, yb + y0)); // right side
      this.quad(p(ob, yb + y0), p(ob, yb + y1), p(oa, ya + y1), p(oa, ya + y0)); // left side
    }
  }

  posts(line: Array<[number, number]>, yAt: (x: number, z: number) => number, spacing: number, size: number, h: number): void {
    for (let k = 0; k < line.length - 1; k++) {
      const [ax, az] = line[k];
      const [bx, bz] = line[k + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const n = Math.max(1, Math.round(len / spacing));
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        const y = yAt(x, z);
        const r = size / 2;
        const c = (sx: number, sz: number, yy: number) => [x + sx * r, yy, z + sz * r];
        this.quad(c(-1, -1, y + h), c(-1, 1, y + h), c(1, 1, y + h), c(1, -1, y + h));
        this.quad(c(-1, -1, y), c(-1, -1, y + h), c(1, -1, y + h), c(1, -1, y));
        this.quad(c(1, 1, y), c(1, 1, y + h), c(-1, 1, y + h), c(-1, 1, y));
        this.quad(c(-1, 1, y), c(-1, 1, y + h), c(-1, -1, y + h), c(-1, -1, y));
        this.quad(c(1, -1, y), c(1, -1, y + h), c(1, 1, y + h), c(1, 1, y));
      }
    }
  }

  mesh(mat: THREE.Material, castShadow: boolean): THREE.Mesh {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setIndex(this.idx);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    return m;
  }
}

/** Splits a polyline into pieces at most `step` m long (so swept rails follow the ground). */
function densify(line: Array<[number, number]>, step: number): Array<[number, number]> {
  const out: Array<[number, number]> = [line[0]];
  for (let k = 1; k < line.length; k++) {
    const [ax, az] = line[k - 1];
    const [bx, bz] = line[k];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let i = 1; i <= n; i++) out.push([ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n]);
  }
  return out;
}

/**
 * Builds Zapora w Tresnej (Tresna Dam) on the northern edge of Jezioro Żywieckie. The dam's body
 * is the ground itself: the GUGiK LiDAR terrain (tresnaNmt.ts) holds the earth dam, its berm and
 * the spillway chute, and the upstream face is the plane in tresnaDam.ts. This adds what that
 * ground is made of and what stands on it (all registered where movers meet them, see
 * BRIDGE_BARRIERS): the concrete paving of the upstream face, the rip-rap of the downstream face,
 * the concrete chute, the crest's parapet and railing, the chute's railing along ul. Spacerowa
 * and the spillway's gates under the road bridge.
 */
function buildTresnaDam(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'zapora-w-tresnej';
  const crestY = getDamCrestY();
  if (DAM_CREST_LINE.length < 2 || crestY <= 0) return g;

  // Surfaces laid on the ground
  const paving = buildTerrainDrape(
    2150, 2460, -3145, -3010,
    damUpstreamPavingWeight,
    drapeMaterial(createSlabTexture('#a9a79f', 'rgba(70,70,66,0.55)', 4711), 0xffffff, 0.9),
    0.05,
    16
  );
  const ripRap = buildTerrainDrape(
    2150, 2470, -3240, -3090,
    damRipRapWeight,
    drapeMaterial(
      createStoneTexture('#4c4842', ['#5e5850', '#6f6a60', '#3f3b36', '#7a7469', '#55504a'], 420, 6, 13, 2207),
      0xffffff,
      0.97
    ),
    0.05,
    7
  );
  const chute = buildTerrainDrape(
    2340, 2500, -3230, -2980,
    (x, z) => {
      const d = chuteSignedDistance(x, z);
      return d > 2 ? 1 : d < -4 ? 0 : (d + 4) / 6;
    },
    drapeMaterial(createSlabTexture('#9d9a92', 'rgba(60,60,56,0.5)', 1907), 0xffffff, 0.85),
    0.06,
    12
  );
  for (const m of [paving, ripRap, chute]) if (m) g.add(m);

  // Crest: concrete parapet on the reservoir side, steel railing on the valley side.
  // Heights follow the smooth crest centreline so the parapet and railings stay razor-level
  // alongside the road even across curves, with their bases extending below the verge.
  const crestLine = densify(DAM_CREST_LINE, 6);
  const parapet = new LineSweep();
  const steel = new LineSweep();
  const lakeLine = offsetPolyline(crestLine, DAM_RAIL_OFFSET);
  const valleyLine = offsetPolyline(crestLine, -DAM_RAIL_OFFSET);
  const yOn = (line: Array<[number, number]>) => line.map(([x, z]) => getTerrainHeight(x, z));
  const crestHeights = yOn(crestLine);
  const crestHeightAt = (x: number, z: number) => {
    let best = Infinity;
    let y = crestY;
    for (let i = 0; i < crestLine.length; i++) {
      const d = (x - crestLine[i][0]) ** 2 + (z - crestLine[i][1]) ** 2;
      if (d < best) {
        best = d;
        y = crestHeights[i];
      }
    }
    return y;
  };
  parapet.sweep(lakeLine, crestHeights, 0.18, -0.6, 0.75);
  steel.sweep(lakeLine, crestHeights, 0.05, 1.0, 1.08);
  steel.posts(lakeLine, crestHeightAt, 2.4, 0.08, 1.04);
  parapet.sweep(valleyLine, crestHeights, 0.15, -0.6, 0.22);
  steel.sweep(valleyLine, crestHeights, 0.05, 1.0, 1.08);
  steel.sweep(valleyLine, crestHeights, 0.04, 0.55, 0.61);
  steel.posts(valleyLine, crestHeightAt, 2.4, 0.08, 1.04);

  // Railing on the chute's east wall, on the ul. Spacerowa bench
  const rail = densify(damChuteRailLine(), 4);
  const railY = yOn(rail);
  parapet.sweep(rail, railY, 0.15, -0.4, 0.25);
  steel.sweep(rail, railY, 0.05, 1.0, 1.08);
  steel.sweep(rail, railY, 0.04, 0.55, 0.61);
  steel.posts(rail, getTerrainHeight, 2.4, 0.08, 1.04);

  // Spillway gates under the road bridge: a steel panel in each bay between the bridge's piers,
  // holding the reservoir (0 m) above the chute floor, a little downstream of the deck's axis
  const spill = BASIN_BRIDGES.find((b) => b.id === SPILLWAY_BRIDGE.id);
  const gates = new LineSweep();
  if (spill && spill.points.length >= 2) {
    const p0 = spill.points[0];
    const p1 = spill.points[spill.points.length - 1];
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const piers = Math.max(2, Math.floor(len / 22) + 1); // as forEachBridgePier
    // Downstream (chute) side of the axis: the side the chute polygon lies on
    const ux = (p1[0] - p0[0]) / len;
    const uz = (p1[1] - p0[1]) / len;
    const mx = (p0[0] + p1[0]) / 2;
    const mz = (p0[1] + p1[1]) / 2;
    const side = chuteSignedDistance(mx + uz * 8, mz - ux * 8) > chuteSignedDistance(mx - uz * 8, mz + ux * 8) ? 1 : -1;
    const off = side * 2.2;
    for (let k = 0; k < piers - 1; k++) {
      const ta = k / (piers - 1) + 1.6 / len;
      const tb = (k + 1) / (piers - 1) - 1.6 / len;
      const a: [number, number] = [p0[0] + (p1[0] - p0[0]) * ta + uz * off, p0[1] + (p1[1] - p0[1]) * ta - ux * off];
      const b: [number, number] = [p0[0] + (p1[0] - p0[0]) * tb + uz * off, p0[1] + (p1[1] - p0[1]) * tb - ux * off];
      // Down to the lowest ground along the bay and just downstream of it (the chute's floor)
      let sill = -1;
      for (let q = 0; q <= 8; q++) {
        const x = a[0] + ((b[0] - a[0]) * q) / 8;
        const z = a[1] + ((b[1] - a[1]) * q) / 8;
        sill = Math.min(sill, computeTerrainHeight(x, z), computeTerrainHeight(x + uz * side * 4, z - ux * side * 4));
      }
      sill -= 0.5;
      gates.sweep([a, b], [0, 0], 0.25, sill, 1.4);
      // Ribs on the downstream skin
      for (let r = 1; r < 6; r++) {
        const t = r / 6;
        const rx = a[0] + (b[0] - a[0]) * t + uz * side * 0.3;
        const rz = a[1] + (b[1] - a[1]) * t - ux * side * 0.3;
        gates.sweep([[rx - ux * 0.15, rz - uz * 0.15], [rx + ux * 0.15, rz + uz * 0.15]], [0, 0], 0.18, sill, 1.4);
      }
    }
  }

  // Double sided: the swept boxes are thin and seen from every side
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0xa3a199, roughness: 0.9, side: THREE.DoubleSide });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.65, roughness: 0.38, side: THREE.DoubleSide });
  const gateMat = new THREE.MeshStandardMaterial({ color: 0x3e5560, roughness: 0.55, metalness: 0.55, side: THREE.DoubleSide });
  g.add(parapet.mesh(concreteMat, true));
  g.add(steel.mesh(steelMat, false));
  if (gates.pos.length) g.add(gates.mesh(gateMat, true));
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
    // Over the dam, and where the river runs inside a lake (its water is the lake's)
    if (isOnDam(p[0], p[1]) || isPointInLake(p[0], p[1])) {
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
      const { water, bank } = buildRiverRibbons(sampled, riverWaterHalfWidth(river), river.width * 0.72);
      const bedMesh = new THREE.Mesh(bank, bankMat);
      bedMesh.receiveShadow = true;
      group.add(bedMesh);

      // Animated flowing water surface cleanly visible above the riverbed
      const waterMesh = new THREE.Mesh(water, riverMat);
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
