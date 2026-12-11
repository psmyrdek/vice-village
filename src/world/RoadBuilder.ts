import * as THREE from 'three';
import {
  ColliderBox,
  DINO_OSP_PLAZA,
  OSM_POLYLINES,
  OsmRoadPolyline,
  ROAD_SURFACE_LIFT,
  ROADS,
  getBridgeDeckHeight,
  getRoadSurfaceHeight,
  getTerrainHeight,
  getTerrainNormal,
  isPointInPlaza,
  pointToSegmentDistance,
  registerRaisedStrip,
} from './mapData';
import { createAsphaltMaterial, createPaverMaterial, makeMasonry } from './ProceduralSurfaces';

/**
 * ul. Beskidzka arrives from OSM as several ways in no fixed order, and the way through the
 * village centre may gain vertices when the data is refreshed. This returns that way (the one
 * with a vertex at the origin) and the index of its centre vertex.
 */
export function findBeskidzkaThroughCentre(
  polylines: OsmRoadPolyline[]
): { poly: OsmRoadPolyline; centreIdx: number } | undefined {
  for (const poly of polylines) {
    if (!poly.name.includes('Beskidzka')) continue;
    const centreIdx = poly.points.findIndex(([x, z]) => Math.hypot(x, z) < 5);
    if (centreIdx >= 0) return { poly, centreIdx };
  }
  return undefined;
}

/**
 * The same way trimmed to start one vertex before the centre, so points[1] is always the
 * centre junction: roadside furniture below is laid out by vertex index from there.
 */
function beskidzkaFromCentre(polylines: OsmRoadPolyline[]): OsmRoadPolyline | undefined {
  const hit = findBeskidzkaThroughCentre(polylines);
  if (!hit || hit.centreIdx < 1) return polylines.find((p) => p.name.includes('Beskidzka'));
  return { ...hit.poly, points: hit.poly.points.slice(hit.centreIdx - 1) };
}

export interface SpeedBump {
  x: number;
  z: number;
  radius: number;
}

export interface RoadBuildResult {
  group: THREE.Group;
  colliders: ColliderBox[];
  speedBumps: SpeedBump[];
}

// Deterministic PRNG for procedural textures and placement
function makeRand(seedInit: number): () => number {
  let seed = seedInit;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/**
 * Polish speed bump (próg zwalniający) alternating yellow & black segments texture.
 */
function createSpeedBumpTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 512;
  const ctx = c.getContext('2d')!;

  const segs = 12;
  const sh = c.height / segs;
  for (let i = 0; i < segs; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#facc15' : '#18181b';
    ctx.fillRect(0, i * sh, c.width, sh);
  }

  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  for (let x = 6; x < c.width; x += 12) {
    ctx.fillRect(x, 0, 3, c.height);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Polish roadside delineator post U-1a texture: white post, angled black band, red/white reflector.
 */
function createDelineatorTexture(reflectorColor: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, 64, 256);

  ctx.fillStyle = '#111827';
  ctx.beginPath();
  ctx.moveTo(0, 48);
  ctx.lineTo(64, 72);
  ctx.lineTo(64, 132);
  ctx.lineTo(0, 108);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = reflectorColor;
  ctx.fillRect(18, 72, 28, 36);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Authentic Polish road sign CanvasTextures: B-33 (50), D-6 (crosswalk), D-1 (priority), D-15 (bus stop).
 */
function createRoadSignTexture(type: 'B33' | 'D6' | 'D1' | 'D15'): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;

  if (type === 'B33') {
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * 0.47, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * 0.35, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = '900 108px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('50', S / 2, S / 2 + 6);
  } else if (type === 'D6') {
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, S - 16, S - 16);

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(S / 2, 34);
    ctx.lineTo(S - 28, S - 28);
    ctx.lineTo(28, S - 28);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    for (let x = 66; x <= 174; x += 26) {
      ctx.fillRect(x, 198, 16, 18);
    }

    ctx.beginPath();
    ctx.arc(132, 108, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 11;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(130, 124);
    ctx.lineTo(124, 162);
    ctx.lineTo(106, 192);
    ctx.moveTo(124, 162);
    ctx.lineTo(148, 192);
    ctx.moveTo(128, 134);
    ctx.lineTo(104, 152);
    ctx.moveTo(128, 134);
    ctx.lineTo(154, 148);
    ctx.stroke();
  } else if (type === 'D1') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 8;
    ctx.strokeRect(10, 10, S - 20, S - 20);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(36, 36, S - 72, S - 72);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 5;
    ctx.strokeRect(36, 36, S - 72, S - 72);
  } else if (type === 'D15') {
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, S - 16, S - 16);

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(34, 42, S - 68, S - 84);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(54, 82, 148, 72);
    ctx.fillStyle = '#f8fafc';
    for (let x = 64; x <= 162; x += 32) {
      ctx.fillRect(x, 92, 24, 28);
    }
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(88, 158, 15, 0, Math.PI * 2);
    ctx.arc(168, 158, 15, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createBusShelterHeaderTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#1e3a5f';
  ctx.fillRect(0, 0, 512, 96);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 82, 512, 14);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '900 36px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ZARZECZE CENTRUM', 256, 44);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createTimetableTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 320;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 320);

  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, 256, 48);
  ctx.fillStyle = '#facc15';
  ctx.font = '800 22px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ROZKŁAD JAZDY', 128, 31);

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.font = '700 16px monospace';
  const rows = [
    'LINIA 14  ŻYWIEC',
    '06:15  07:05  08:20',
    '10:10  12:30  14:45',
    '16:20  18:10  20:05',
    '',
    'LINIA 16  BIELSKO-B.',
    '06:40  08:00  11:15',
    '13:50  15:30  17:45',
  ];
  rows.forEach((line, idx) => {
    ctx.fillText(line, 16, 80 + idx * 28);
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

type StripUvFn = (s: number, off: number) => [number, number];

/**
 * Accumulates world-space triangles into one indexed BufferGeometry.
 * Each triangle's winding is checked with a cross product against a hint direction,
 * so faces always point where intended (up for surfaces, outward for walls).
 */
class GeoAccumulator {
  private pos: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];

  get isEmpty(): boolean {
    return this.idx.length === 0;
  }

  vertex(x: number, y: number, z: number, u: number, v: number): number {
    this.pos.push(x, y, z);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number, hx: number, hy: number, hz: number): void {
    const p = this.pos;
    const e1x = p[b * 3] - p[a * 3];
    const e1y = p[b * 3 + 1] - p[a * 3 + 1];
    const e1z = p[b * 3 + 2] - p[a * 3 + 2];
    const e2x = p[c * 3] - p[a * 3];
    const e2y = p[c * 3 + 1] - p[a * 3 + 1];
    const e2z = p[c * 3 + 2] - p[a * 3 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * hx + ny * hy + nz * hz < 0) this.idx.push(a, c, b);
    else this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number, hx: number, hy: number, hz: number): void {
    this.tri(a, b, c, hx, hy, hz);
    this.tri(a, c, d, hx, hy, hz);
  }

  /**
   * Terrain-draped strip from (x0, z0) along unit (ux, uz) for `len` metres, spanning lateral
   * offsets offA..offB along the right normal (uz, -ux). Vertex y = terrain + lift.
   */
  addStrip(
    x0: number,
    z0: number,
    ux: number,
    uz: number,
    len: number,
    offA: number,
    offB: number,
    cols: number,
    lift: number,
    uvFn: StripUvFn,
    maxStep = 2.5
  ): void {
    const nx = uz;
    const nz = -ux;
    const rows = Math.max(1, Math.ceil(len / maxStep));
    const base = this.pos.length / 3;
    for (let r = 0; r <= rows; r++) {
      const s = (len * r) / rows;
      for (let c = 0; c < cols; c++) {
        const off = offA + ((offB - offA) * c) / (cols - 1);
        const x = x0 + ux * s + nx * off;
        const z = z0 + uz * s + nz * off;
        const [u, v] = uvFn(s, off);
        this.vertex(x, getTerrainHeight(x, z) + lift, z, u, v);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const i = base + r * cols + c;
        this.quad(i, i + 1, i + 1 + cols, i + cols, 0, 1, 0);
      }
    }
  }

  /**
   * Draped prism following a ribbon of cross-sections (a = inner edge, b = outer edge, s = metres
   * along the road): top at terrain + topH, bottom sunk `sink` below terrain, with both side
   * walls and end caps. Consecutive sections share vertices, so the ribbon is seamless on bends.
   */
  addRibbonPrism(
    secs: Array<{ ax: number; az: number; bx: number; bz: number; s: number }>,
    width: number,
    topH: number,
    sink: number,
    uvScale: number
  ): void {
    if (secs.length < 2) return;
    const wallV = (topH + sink) / uvScale;
    const uB = width / uvScale;

    // Top
    let prevTop: [number, number] | null = null;
    for (const c of secs) {
      const v = c.s / uvScale;
      const cur: [number, number] = [
        this.vertex(c.ax, getTerrainHeight(c.ax, c.az) + topH, c.az, 0, v),
        this.vertex(c.bx, getTerrainHeight(c.bx, c.bz) + topH, c.bz, uB, v),
      ];
      if (prevTop) this.quad(prevTop[0], prevTop[1], cur[1], cur[0], 0, 1, 0);
      prevTop = cur;
    }

    const edge = (x: number, z: number, u: number): [number, number] => {
      const g = getTerrainHeight(x, z);
      return [this.vertex(x, g + topH, z, u, wallV), this.vertex(x, g - sink, z, u, 0)];
    };

    // Side walls, facing away from the opposite edge
    for (const inner of [true, false]) {
      let prev: [number, number] | null = null;
      for (const c of secs) {
        const cur = inner ? edge(c.ax, c.az, c.s / uvScale) : edge(c.bx, c.bz, c.s / uvScale);
        const hx = inner ? c.ax - c.bx : c.bx - c.ax;
        const hz = inner ? c.az - c.bz : c.bz - c.az;
        if (prev) this.quad(prev[0], cur[0], cur[1], prev[1], hx, 0, hz);
        prev = cur;
      }
    }

    // End caps
    const n = secs.length;
    for (const [c, o] of [
      [secs[0], secs[1]],
      [secs[n - 1], secs[n - 2]],
    ]) {
      const [aTop, aBot] = edge(c.ax, c.az, 0);
      const [bTop, bBot] = edge(c.bx, c.bz, uB);
      this.quad(aTop, bTop, bBot, aBot, c.ax + c.bx - o.ax - o.bx, 0, c.az + c.bz - o.az - o.bz);
    }
  }

  toGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setIndex(this.idx);
    geo.computeVertexNormals();
    return geo;
  }
}

/**
 * Main builder for Zarzecze's real OpenStreetMap road network, sidewalks, markings, and Polish roadside furniture.
 */
/** A painted zebra crossing: centre, unit direction along the road, road width. Filled by buildRoadNetwork(). */
export interface PedestrianCrossing {
  x: number;
  z: number;
  ux: number;
  uz: number;
  roadWidth: number;
}
export const PEDESTRIAN_CROSSINGS: PedestrianCrossing[] = [];

/** A seat on a bench people can sit on: top of the seat (world), and the heading a sitter faces. */
export interface BenchSeat {
  x: number;
  y: number;
  z: number;
  heading: number;
}
/** Seats of the Zarzecze Centrum bus shelter bench. Filled by buildRoadNetwork(). */
export const BUS_STOP_SEATS: BenchSeat[] = [];

export function buildRoadNetwork(): RoadBuildResult {
  const group = new THREE.Group();
  const colliders: ColliderBox[] = [];
  const speedBumps: SpeedBump[] = [];

  // 1. All real OSM road polylines as one non-overlapping layer of ribbons + junction polygons
  const { nodes: junctions, centrelines } = buildOsmAsphaltRoads(group, OSM_POLYLINES);

  // 1b. Paved drivable forecourt ("plac") in front of Dino & OSP Zarzecze off ul. Beskidzka
  buildDinoOspPlaza(group);

  // 2. Concrete curbs & kostka brukowa sidewalks along ul. Beskidzka, ul. Wyszyńskiego, ul. Plażowa
  buildCurbsAndSidewalks(group, OSM_POLYLINES, junctions, centrelines);

  // 3. Polish crosswalks (P-10) at village center (0, 0) & near ul. Plażowa
  buildCrosswalks(group, OSM_POLYLINES, junctions);

  // 4. Wiata przystankowa „Zarzecze Centrum” near (0, 0) on roadside shoulder
  const shelterInfo = buildBusShelter(group, OSM_POLYLINES, colliders);

  // 5. Polish road signs (B-33 50, D-6, D-1, D-15) along ul. Beskidzka
  buildRoadSigns(group, OSM_POLYLINES, shelterInfo);

  // 6. Instanced słupki prowadzące U-1a along outer stretches
  buildDelineatorPosts(group, OSM_POLYLINES);

  // 7. 2 yellow-and-black speed bumps on real ul. Plażowa & ul. Kościelna segments
  buildSpeedBumps(group, OSM_POLYLINES, speedBumps);

  return { group, colliders, speedBumps };
}

interface RoadArm {
  pi: number; // polyline index
  vi: number; // node vertex index in the render centreline
  dir: 1 | -1; // +1 = towards vi + 1
  ux: number; // unit direction away from the node
  uz: number;
  h: number; // half-width
  segLen: number;
  maxSetback: number; // 0.45 x segment if its far end is a junction, else up to the bend's mitre
  angle: number;
  required: number; // setback before caps
  setback: number;
}

interface RoadJunction {
  x: number;
  z: number;
  arms: RoadArm[]; // sorted by angle
  capped: boolean; // a cap left neighbouring arms overlapping
}

interface RoadSurface {
  main: GeoAccumulator;
  secondary: GeoAccumulator;
  junctions: GeoAccumulator;
  nodes: RoadJunction[];
  centrelines: Array<Array<[number, number]>>;
}

const ROAD_COLS = 5;
const ROAD_ROW_STEP = 2.5;
const DASH_PERIOD = 22;

/**
 * Turns T-junctions where a polyline ends on another road's segment (without a shared vertex)
 * into shared vertices: snaps to the host's vertex if within 4 m, otherwise inserts one.
 */
function snapTJunctions(pts: Array<Array<[number, number]>>, polylines: OsmRoadPolyline[]): void {
  pts.forEach((line, pi) => {
    const last = line.length - 1;
    if (last < 1) return;
    for (const vi of [0, last]) {
      const ex = line[vi][0];
      const ez = line[vi][1];
      let best: { qi: number; j: number; d: number } | null = null;
      pts.forEach((other, qi) => {
        if (qi === pi) return;
        if (other.some(([x, z]) => Math.hypot(x - ex, z - ez) < 0.5)) return;
        for (let j = 0; j < other.length - 1; j++) {
          const [x1, z1] = other[j];
          const [x2, z2] = other[j + 1];
          const d = pointToSegmentDistance(ex, ez, x1, z1, x2, z2);
          if (d < polylines[qi].width / 2 && (!best || d < best.d)) best = { qi, j, d };
        }
      });
      if (!best) continue;
      const { qi, j } = best as { qi: number; j: number; d: number };
      const host = pts[qi];
      const [x1, z1] = host[j];
      const [x2, z2] = host[j + 1];
      const len = Math.hypot(x2 - x1, z2 - z1);
      const t = Math.max(0, Math.min(len, ((ex - x1) * (x2 - x1) + (ez - z1) * (z2 - z1)) / len));
      let tx: number;
      let tz: number;
      if (t < 4) [tx, tz] = host[j];
      else if (len - t < 4) [tx, tz] = host[j + 1];
      else {
        tx = x1 + ((x2 - x1) * t) / len;
        tz = z1 + ((z2 - z1) * t) / len;
        host.splice(j + 1, 0, [tx, tz]);
      }
      // Move every vertex sitting on this endpoint (incl. other polylines ending there)
      for (const l of pts) {
        for (const v of l) {
          if (Math.hypot(v[0] - ex, v[1] - ez) < 0.5) {
            v[0] = tx;
            v[1] = tz;
          }
        }
      }
    }
  });
}

/**
 * Rounds interior corners of a road piece with quadratic Bézier fillets so asphalt edges
 * and painted lines curve smoothly instead of showing polygonal kinks. Endpoints and their
 * tangents are preserved intact so junction polygons stay seamlessly stitched.
 */
function smoothRoadPiece(
  rawPts: Array<[number, number]>,
  maxFillet: number
): Array<[number, number]> {
  if (rawPts.length < 3) return rawPts;
  const out: Array<[number, number]> = [rawPts[0]];

  for (let i = 1; i < rawPts.length - 1; i++) {
    const [px, pz] = rawPts[i - 1];
    const [x, z] = rawPts[i];
    const [nx, nz] = rawPts[i + 1];

    const dxIn = x - px;
    const dzIn = z - pz;
    const lenIn = Math.hypot(dxIn, dzIn);
    const dxOut = nx - x;
    const dzOut = nz - z;
    const lenOut = Math.hypot(dxOut, dzOut);

    if (lenIn < 0.4 || lenOut < 0.4) {
      out.push(rawPts[i]);
      continue;
    }

    const uxIn = dxIn / lenIn;
    const uzIn = dzIn / lenIn;
    const uxOut = dxOut / lenOut;
    const uzOut = dzOut / lenOut;
    const dot = Math.max(-1, Math.min(1, uxIn * uxOut + uzIn * uzOut));

    // Skip near-straight bends (< ~3 deg)
    if (dot > 0.9986) {
      out.push(rawPts[i]);
      continue;
    }

    const cut = Math.min(maxFillet, lenIn * 0.44, lenOut * 0.44);
    if (cut < 0.35) {
      out.push(rawPts[i]);
      continue;
    }

    const ax = x - uxIn * cut;
    const az = z - uzIn * cut;
    const cx = x + uxOut * cut;
    const cz = z + uzOut * cut;

    const turnAngle = Math.acos(dot);
    const approxArc = cut * turnAngle + Math.hypot(cx - ax, cz - az) * 0.5;
    const steps = Math.max(4, Math.min(18, Math.ceil(approxArc / 1.1)));

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      const bx = omt * omt * ax + 2 * omt * t * x + t * t * cx;
      const bz = omt * omt * az + 2 * omt * t * z + t * t * cz;
      const prev = out[out.length - 1];
      if (Math.hypot(bx - prev[0], bz - prev[1]) > 0.08) {
        out.push([bx, bz]);
      }
    }
  }

  const last = rawPts[rawPts.length - 1];
  const prev = out[out.length - 1];
  if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 0.05) {
    out.push(last);
  } else {
    out[out.length - 1] = last;
  }
  return out;
}

/**
 * Single-layer road surface: one mitred ribbon per polyline piece, split and set back at
 * junction nodes, plus a junction polygon sharing the ribbon end vertices exactly.
 * No two asphalt triangles overlap in plan view (except roads crossing without a node).
 */
function buildRoadSurface(polylines: OsmRoadPolyline[]): RoadSurface {
  // The surface the movers drive on: terrain + lift, or the deck on a bridge (so the ribbon of a
  // bridge way lies on its deck instead of dipping into the river channel under it)
  const ground = getRoadSurfaceHeight;

  // Render copy of the centrelines
  let pts = polylines.map((p) => p.points.map(([x, z]) => [x, z] as [number, number]));
  snapTJunctions(pts, polylines);
  pts = pts.map((line) =>
    line.filter(
      (v, i, arr) => i === 0 || Math.hypot(v[0] - arr[i - 1][0], v[1] - arr[i - 1][1]) > 0.05
    )
  );

  // Smooth non-junction interior bends into `pts` BEFORE building junctions & sidewalks so
  // asphalt ribbons, junction polygons, curbs and kostka brukowa pavements all share the
  // exact same smoothed centrelines.
  const rawClusters: Array<{ x: number; z: number; members: Array<[number, number]> }> = [];
  pts.forEach((line, pi) =>
    line.forEach(([x, z], vi) => {
      let c = rawClusters.find((cl) => Math.hypot(cl.x - x, cl.z - z) < 0.5);
      if (!c) {
        c = { x, z, members: [] };
        rawClusters.push(c);
      }
      c.members.push([pi, vi]);
    })
  );
  const pinnedVerts = new Set<string>();
  for (const c of rawClusters) {
    if (new Set(c.members.map((m) => m[0])).size >= 2) {
      for (const [pi, vi] of c.members) {
        pts[pi][vi][0] = c.x;
        pts[pi][vi][1] = c.z;
        pinnedVerts.add(`${pi}:${vi}`);
      }
    }
  }
  pts = pts.map((line, pi) => {
    if (line.length < 3) return line;
    const maxFillet = Math.max(8, polylines[pi].width * 1.45);
    const cuts = [0];
    for (let i = 1; i < line.length - 1; i++) {
      if (pinnedVerts.has(`${pi}:${i}`)) cuts.push(i);
    }
    cuts.push(line.length - 1);
    const merged: Array<[number, number]> = [];
    for (let b = 0; b < cuts.length - 1; b++) {
      const sub = smoothRoadPiece(line.slice(cuts[b], cuts[b + 1] + 1), maxFillet);
      for (let k = b === 0 ? 0 : 1; k < sub.length; k++) {
        merged.push(sub[k]);
      }
    }
    return merged;
  });

  // Junction nodes: vertices of different polylines within 0.5 m
  const clusters: Array<{ x: number; z: number; members: Array<[number, number]> }> = [];
  pts.forEach((line, pi) =>
    line.forEach(([x, z], vi) => {
      let c = clusters.find((cl) => Math.hypot(cl.x - x, cl.z - z) < 0.5);
      if (!c) {
        c = { x, z, members: [] };
        clusters.push(c);
      }
      c.members.push([pi, vi]);
    })
  );

  const nodes: RoadJunction[] = [];
  const armByKey = new Map<string, RoadArm>();
  const armKey = (pi: number, vi: number, dir: number) => `${pi}:${vi}:${dir}`;

  const junctionClusters = clusters.filter((c) => new Set(c.members.map((m) => m[0])).size >= 2);
  const nodeVertices = new Set<string>();
  for (const c of junctionClusters) {
    for (const [pi, vi] of c.members) {
      pts[pi][vi][0] = c.x;
      pts[pi][vi][1] = c.z;
      nodeVertices.add(`${pi}:${vi}`);
    }
  }

  for (const c of junctionClusters) {
    const arms: RoadArm[] = [];
    for (const [pi, vi] of c.members) {
      const line = pts[pi];
      for (const dir of [-1, 1] as const) {
        const ni = vi + dir;
        if (ni < 0 || ni >= line.length) continue;
        const dx = line[ni][0] - c.x;
        const dz = line[ni][1] - c.z;
        const len = Math.hypot(dx, dz);
        // Far end: another junction shares the segment (0.45 each); a bend keeps room for its mitre
        let maxSetback = 0.45 * len;
        if (!nodeVertices.has(`${pi}:${ni}`)) {
          const fi = ni + dir;
          let inner = 0;
          if (fi >= 0 && fi < line.length) {
            const fx = line[fi][0] - line[ni][0];
            const fz = line[fi][1] - line[ni][1];
            const co = Math.max(-1, Math.min(1, (dx * fx + dz * fz) / (len * Math.hypot(fx, fz))));
            inner = (polylines[pi].width / 2) * Math.min(2, Math.sqrt((1 - co) / (1 + co)));
          }
          maxSetback = Math.max(maxSetback, len - inner - 0.5);
        }
        const arm: RoadArm = {
          pi,
          vi,
          dir,
          ux: dx / len,
          uz: dz / len,
          h: polylines[pi].width / 2,
          segLen: len,
          maxSetback,
          angle: Math.atan2(dz, dx),
          required: 0.5,
          setback: 0.5,
        };
        arms.push(arm);
        armByKey.set(armKey(pi, vi, dir), arm);
      }
    }
    arms.sort((a, b) => a.angle - b.angle);

    // Setback: where the facing edge lines of angular neighbours intersect
    const n = arms.length;
    for (let i = 0; i < n; i++) {
      const A = arms[i];
      const B = arms[(i + 1) % n];
      let phi = (B.angle - A.angle + Math.PI * 2) % (Math.PI * 2);
      if (phi < 1e-4) phi = 1e-4;
      if (phi > (160 * Math.PI) / 180) continue;
      const s = Math.sin(phi);
      const co = Math.cos(phi);
      A.required = Math.max(A.required, (B.h + A.h * co) / s);
      B.required = Math.max(B.required, (A.h + B.h * co) / s);
    }
    const widest = Math.max(...arms.map((a) => a.h * 2));
    let capped = false;
    for (const arm of arms) {
      arm.setback = Math.min(arm.required, arm.maxSetback, 3 * widest);
      if (arm.setback < arm.required - 0.01) capped = true;
    }
    nodes.push({ x: c.x, z: c.z, arms, capped });
  }

  const main = new GeoAccumulator();
  const secondary = new GeoAccumulator();
  const endSections = new Map<string, Array<[number, number]>>();

  pts.forEach((line, pi) => {
    if (line.length < 2) return;
    const poly = polylines[pi];
    // Only ul. Beskidzka and ul. Piastowska are marked two-lane roads; every other street is
    // plain unpainted asphalt
    const acc = /Beskidzka|Piastowska/.test(poly.name) ? main : secondary;
    const h = poly.width / 2;

    const cum = [0];
    for (let i = 1; i < line.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    }
    const unit = (i: number): [number, number] => {
      const l = cum[i + 1] - cum[i];
      return [(line[i + 1][0] - line[i][0]) / l, (line[i + 1][1] - line[i][1]) / l];
    };

    // Pieces split at interior junction nodes
    const breaks = [0];
    for (let i = 1; i < line.length - 1; i++) {
      if (armByKey.has(armKey(pi, i, 1))) breaks.push(i);
    }
    breaks.push(line.length - 1);

    for (let b = 0; b < breaks.length - 1; b++) {
      const a0 = breaks[b];
      const a1 = breaks[b + 1];
      const dS = armByKey.get(armKey(pi, a0, 1))?.setback ?? 0;
      const dE = armByKey.get(armKey(pi, a1, -1))?.setback ?? 0;

      // Cross-sections: perpendicular at the (trimmed) ends, mitred along smoothed bends
      const joints: Array<{ lx: number; lz: number; rx: number; rz: number; cum: number }> = [];
      const section = (cx: number, cz: number, mx: number, mz: number, half: number, c: number) =>
        joints.push({ lx: cx + mx * half, lz: cz + mz * half, rx: cx - mx * half, rz: cz - mz * half, cum: c });

      const [sux, suz] = unit(a0);
      section(line[a0][0] + sux * dS, line[a0][1] + suz * dS, -suz, sux, h, cum[a0] + dS);
      for (let k = a0 + 1; k < a1; k++) {
        const [u1x, u1z] = unit(k - 1);
        const [u2x, u2z] = unit(k);
        let mx = -u1z - u2z;
        let mz = u1x + u2x;
        const ml = Math.hypot(mx, mz);
        let scale = 1;
        if (ml < 1e-3) {
          mx = -u1z;
          mz = u1x;
        } else {
          mx /= ml;
          mz /= ml;
          scale = Math.min(2, 1 / Math.max(1e-3, mx * -u1z + mz * u1x));
        }
        section(line[k][0], line[k][1], mx, mz, h * scale, cum[k]);
      }
      const [eux, euz] = unit(a1 - 1);
      section(line[a1][0] - eux * dE, line[a1][1] - euz * dE, -euz, eux, h, cum[a1] - dE);

      let prevRow: number[] | null = null;
      let rowPts: Array<[number, number]> = [];
      for (let j = 0; j < joints.length - 1; j++) {
        const J0 = joints[j];
        const J1 = joints[j + 1];
        const rows = Math.max(1, Math.ceil((J1.cum - J0.cum) / ROAD_ROW_STEP));
        for (let r = prevRow ? 1 : 0; r <= rows; r++) {
          const t = r / rows;
          const lx = J0.lx + (J1.lx - J0.lx) * t;
          const lz = J0.lz + (J1.lz - J0.lz) * t;
          const rx = J0.rx + (J1.rx - J0.rx) * t;
          const rz = J0.rz + (J1.rz - J0.rz) * t;
          const v = (J0.cum + (J1.cum - J0.cum) * t) / DASH_PERIOD;
          const row: number[] = [];
          rowPts = [];
          for (let c = 0; c < ROAD_COLS; c++) {
            const f = c / (ROAD_COLS - 1);
            const x = rx + (lx - rx) * f;
            const z = rz + (lz - rz) * f;
            rowPts.push([x, z]);
            row.push(acc.vertex(x, ground(x, z), z, f, v));
          }
          if (prevRow) {
            for (let c = 0; c < ROAD_COLS - 1; c++) {
              acc.quad(prevRow[c], prevRow[c + 1], row[c + 1], row[c], 0, 1, 0);
            }
          } else {
            endSections.set(armKey(pi, a0, 1), rowPts);
          }
          prevRow = row;
        }
      }
      endSections.set(armKey(pi, a1, -1), rowPts);
    }
  });

  // Junction polygons: fan around the node through the exact ribbon end vertices
  const junctions = new GeoAccumulator();
  const vert = (x: number, z: number) => junctions.vertex(x, ground(x, z), z, x / 8, z / 8);
  const pushSubdivided = (out: Array<[number, number]>, a: [number, number], b: [number, number]) => {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3);
    for (let i = 1; i < steps; i++) {
      out.push([a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
    }
  };

  for (const node of nodes) {
    const boundary: Array<[number, number]> = [];
    for (const arm of node.arms) {
      let sec = endSections.get(armKey(arm.pi, arm.vi, arm.dir));
      if (!sec) continue;
      // Order right edge -> left edge (increasing angle around the node)
      if ((sec[0][0] - node.x) * -arm.uz + (sec[0][1] - node.z) * arm.ux > 0) sec = [...sec].reverse();
      if (boundary.length > 0) pushSubdivided(boundary, boundary[boundary.length - 1], sec[0]);
      boundary.push(...sec);
    }
    if (boundary.length < 3) continue;
    pushSubdivided(boundary, boundary[boundary.length - 1], boundary[0]);

    const m = boundary.length;
    const maxR = Math.max(...boundary.map(([x, z]) => Math.hypot(x - node.x, z - node.z)));
    const rings = Math.max(1, Math.ceil(maxR / 3));
    const centre = vert(node.x, node.z);
    const ringIdx: number[][] = [];
    for (let i = 1; i <= rings; i++) {
      ringIdx.push(
        boundary.map(([bx, bz]) =>
          i === rings
            ? vert(bx, bz)
            : vert(node.x + ((bx - node.x) * i) / rings, node.z + ((bz - node.z) * i) / rings)
        )
      );
    }
    for (let j = 0; j < m; j++) {
      const j1 = (j + 1) % m;
      const [ax, az] = boundary[j];
      const [bx, bz] = boundary[j1];
      // Skip wedges whose corners are out of angular order (would fold over a ribbon)
      if ((ax - node.x) * (bz - node.z) - (az - node.z) * (bx - node.x) <= 1e-6) continue;
      junctions.tri(centre, ringIdx[0][j], ringIdx[0][j1], 0, 1, 0);
      for (let i = 0; i < rings - 1; i++) {
        junctions.quad(ringIdx[i][j], ringIdx[i + 1][j], ringIdx[i + 1][j1], ringIdx[i][j1], 0, 1, 0);
      }
    }
  }

  return { main, secondary, junctions, nodes, centrelines: pts };
}

function buildOsmAsphaltRoads(
  group: THREE.Group,
  polylines: OsmRoadPolyline[]
): { nodes: RoadJunction[]; centrelines: Array<Array<[number, number]>> } {
  // All asphalt shares one height and never overlaps, so no polygonOffset is needed.
  // Surface, cracks and painted lines are generated in the shader (ProceduralSurfaces.ts).

  const surface = buildRoadSurface(polylines);

  const addMesh = (acc: GeoAccumulator, mat: THREE.Material) => {
    if (acc.isEmpty) return;
    const mesh = new THREE.Mesh(acc.toGeometry(), mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  addMesh(surface.main, createAsphaltMaterial('main'));
  addMesh(surface.secondary, createAsphaltMaterial('secondary'));
  addMesh(surface.junctions, createAsphaltMaterial('plain'));

  return { nodes: surface.nodes, centrelines: surface.centrelines };
}

function buildCurbsAndSidewalks(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  junctions: RoadJunction[],
  centrelines: Array<Array<[number, number]>>
): void {
  const curbMat = makeMasonry(
    new THREE.MeshStandardMaterial({ color: 0xb2b8c0, roughness: 0.86, metalness: 0.02 }),
    { grain: 0.2, streak: 0.12 }
  );
  const walkMat = createPaverMaterial();

  const sidewalkW = 2.0;
  const curbW = 0.22;
  const curbH = 0.15;
  const sidewalkH = 0.13;
  const sink = 0.15;
  const kostkaRepeat = 1.8;
  const sampleStep = 1.0;
  const minRun = 4;

  const curbs = new GeoAccumulator();
  const walks = new GeoAccumulator();

  polylines.forEach((poly, pi) => {
    if (
      !poly.name.includes('Beskidzka') &&
      !poly.name.includes('Wyszyńskiego') &&
      !poly.name.includes('Plażowa')
    ) {
      return;
    }
    // Same render centreline as the asphalt ribbon, so the curb hugs the road edge on bends
    const line = centrelines[pi];
    if (!line || line.length < 2) return;
    const last = line.length - 1;
    const halfW = poly.width / 2;
    const offCurbIn = halfW;
    const offCurbOut = halfW + curbW;
    const offWalkOut = halfW + curbW + sidewalkW;

    const cum = [0];
    for (let i = 1; i <= last; i++) {
      cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    }
    const unit = (i: number): [number, number] => {
      const l = cum[i + 1] - cum[i];
      return [(line[i + 1][0] - line[i][0]) / l, (line[i + 1][1] - line[i][1]) / l];
    };

    // Left cross-section vector per vertex: perpendicular at the ends, mitred at bends
    const mitre: Array<[number, number]> = [];
    for (let k = 0; k <= last; k++) {
      const [u1x, u1z] = unit(Math.max(0, k - 1));
      const [u2x, u2z] = unit(Math.min(last - 1, k));
      let mx = -u1z - u2z;
      let mz = u1x + u2x;
      const ml = Math.hypot(mx, mz);
      let scale = 1;
      if (ml < 1e-3) {
        mx = -u1z;
        mz = u1x;
      } else {
        mx /= ml;
        mz /= ml;
        scale = Math.min(2, 1 / Math.max(1e-3, mx * -u1z + mz * u1x));
      }
      mitre.push([mx * scale, mz * scale]);
    }

    // Other roads' segments near this polyline
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of line) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const pad = offWalkOut * 2 + 12;
    const nearby: Array<{ qi: number; x1: number; z1: number; x2: number; z2: number; r: number }> = [];
    centrelines.forEach((other, qi) => {
      if (qi === pi) return;
      for (let j = 0; j < other.length - 1; j++) {
        const [x1, z1] = other[j];
        const [x2, z2] = other[j + 1];
        if (
          Math.max(x1, x2) < minX - pad ||
          Math.min(x1, x2) > maxX + pad ||
          Math.max(z1, z2) < minZ - pad ||
          Math.min(z1, z2) > maxZ + pad
        ) {
          continue;
        }
        nearby.push({ qi, x1, z1, x2, z2, r: polylines[qi].width / 2 + 0.5 });
      }
    });
    const onOtherRoad = (px: number, pz: number, skip: Set<number> | null): boolean =>
      nearby.some(
        (o) => !skip?.has(o.qi) && pointToSegmentDistance(px, pz, o.x1, o.z1, o.x2, o.z2) < o.r
      );

    // Polylines that simply continue this road past its end (OSM way splits): not obstacles there
    const continuations = (vi: number, dir: 1 | -1): Set<number> => {
      const out = new Set<number>();
      for (const node of junctions) {
        const own = node.arms.find((a) => a.pi === pi && a.vi === vi && a.dir === dir);
        if (!own) continue;
        for (const a of node.arms) {
          if (a.pi !== pi && a.ux * own.ux + a.uz * own.uz < -0.8) out.add(a.pi);
        }
      }
      return out;
    };
    const contStart = continuations(0, 1);
    const contEnd = continuations(last, -1);
    const endZone = halfW + 8;

    for (const side of [-1, 1] as const) {
      // Blocked arc-length intervals: junction polygons (setback + 0.5 m) with a side street here
      const blocked: Array<[number, number]> = [];
      for (const node of junctions) {
        const vis = new Set(node.arms.filter((a) => a.pi === pi).map((a) => a.vi));
        for (const vi of vis) {
          const cont = vi === 0 ? contStart : vi === last ? contEnd : null;
          const [mx, mz] = mitre[vi];
          const hasSideStreet = node.arms.some(
            (a) =>
              !(a.pi === pi && a.vi === vi) &&
              !cont?.has(a.pi) &&
              (a.ux * mx + a.uz * mz) * side > 0.1
          );
          if (!hasSideStreet) continue;
          const fwd = node.arms.find((a) => a.pi === pi && a.vi === vi && a.dir === 1)?.setback ?? 0;
          const back = node.arms.find((a) => a.pi === pi && a.vi === vi && a.dir === -1)?.setback ?? 0;
          blocked.push([cum[vi] - back - 0.5, cum[vi] + fwd + 0.5]);
        }
      }

      type Station = { s: number; cx: number; cz: number; mx: number; mz: number };
      const at = (st: Station, off: number): [number, number] => [
        st.cx + st.mx * off * side,
        st.cz + st.mz * off * side,
      ];
      const free = (st: Station): boolean => {
        if (blocked.some(([a, b]) => st.s >= a && st.s <= b)) return false;
        // The pavement stops at a bridge: its deck has kerbs and railings of its own
        if (getBridgeDeckHeight(st.cx, st.cz) !== null) return false;
        const skip = st.s < endZone ? contStart : st.s > cum[last] - endZone ? contEnd : null;
        for (const off of [offCurbIn, offWalkOut]) {
          const [px, pz] = at(st, off);
          if (onOtherRoad(px, pz, skip) || isPointInPlaza(px, pz, 1.2)) return false;
        }
        return true;
      };

      let run: Station[] = [];
      const flush = () => {
        if (run.length >= 2 && run[run.length - 1].s - run[0].s >= minRun) {
          const ribbon = (offA: number, offB: number) =>
            run.map((st) => {
              const [ax, az] = at(st, offA);
              const [bx, bz] = at(st, offB);
              return { ax, az, bx, bz, s: st.s };
            });
          curbs.addRibbonPrism(ribbon(offCurbIn, offCurbOut), curbW, curbH, sink, kostkaRepeat);
          walks.addRibbonPrism(ribbon(offCurbOut, offWalkOut), sidewalkW, sidewalkH, sink, kostkaRepeat);
          // Tell the movers where the raised kerb + pavement is, so feet stand on top of it
          const walkMid = (offCurbIn + offWalkOut) / 2;
          for (let k = 0; k < run.length - 1; k++) {
            const [x1, z1] = at(run[k], walkMid);
            const [x2, z2] = at(run[k + 1], walkMid);
            registerRaisedStrip(x1, z1, x2, z2, (offWalkOut - offCurbIn) / 2, sidewalkH);
          }
        }
        run = [];
      };

      // One continuous pass over the whole polyline: runs only break at real obstacles
      for (let i = 0; i < last; i++) {
        const segLen = cum[i + 1] - cum[i];
        const rows = Math.max(1, Math.ceil(segLen / sampleStep));
        for (let r = i === 0 ? 0 : 1; r <= rows; r++) {
          const t = r / rows;
          const st: Station = {
            s: cum[i] + segLen * t,
            cx: line[i][0] + (line[i + 1][0] - line[i][0]) * t,
            cz: line[i][1] + (line[i + 1][1] - line[i][1]) * t,
            mx: mitre[i][0] + (mitre[i + 1][0] - mitre[i][0]) * t,
            mz: mitre[i][1] + (mitre[i + 1][1] - mitre[i][1]) * t,
          };
          if (free(st)) run.push(st);
          else flush();
        }
      }
      flush();
    }
  });

  if (!curbs.isEmpty) {
    const curbMesh = new THREE.Mesh(curbs.toGeometry(), curbMat);
    curbMesh.castShadow = true;
    curbMesh.receiveShadow = true;
    group.add(curbMesh);
  }
  if (!walks.isEmpty) {
    const walkMesh = new THREE.Mesh(walks.toGeometry(), walkMat);
    walkMesh.receiveShadow = true;
    group.add(walkMesh);
  }
}

function buildCrosswalks(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  junctions: RoadJunction[]
): void {
  interface OrientedCrosswalk {
    x: number;
    z: number;
    angle: number; // road direction atan2(dx, dz)
    roadWidth: number;
  }

  const crosswalks: OrientedCrosswalk[] = [];

  const beskidzka = beskidzkaFromCentre(polylines);
  if (beskidzka && beskidzka.points.length >= 3) {
    // Vertex 1 is (0, 0): place crosswalks on both approaches along ul. Beskidzka
    const [x0, z0] = beskidzka.points[0];
    const [x1, z1] = beskidzka.points[1];
    const [x2, z2] = beskidzka.points[2];

    const d01 = Math.hypot(x0 - x1, z0 - z1);
    if (d01 > 12) {
      const ux = (x0 - x1) / d01;
      const uz = (z0 - z1) / d01;
      crosswalks.push({
        x: x1 + ux * 9.5,
        z: z1 + uz * 9.5,
        angle: Math.atan2(ux, uz),
        roadWidth: beskidzka.width,
      });
    }

    const d12 = Math.hypot(x2 - x1, z2 - z1);
    if (d12 > 12) {
      const ux = (x2 - x1) / d12;
      const uz = (z2 - z1) / d12;
      crosswalks.push({
        x: x1 + ux * 9.5,
        z: z1 + uz * 9.5,
        angle: Math.atan2(ux, uz),
        roadWidth: beskidzka.width,
      });
    }
  }

  // ul. Wyszyńskiego starting at (0, 0)
  const wyszynskiego = polylines.find(
    (p) =>
      p.name.includes('Wyszyńskiego') &&
      p.points.length >= 2 &&
      Math.hypot(p.points[0][0], p.points[0][1]) < 5
  );
  if (wyszynskiego) {
    const [x0, z0] = wyszynskiego.points[0];
    const [x1, z1] = wyszynskiego.points[1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len > 12) {
      const ux = (x1 - x0) / len;
      const uz = (z1 - z0) / len;
      crosswalks.push({
        x: x0 + ux * 10.0,
        z: z0 + uz * 10.0,
        angle: Math.atan2(ux, uz),
        roadWidth: wyszynskiego.width,
      });
    }
  }

  // Near ul. Plażowa
  const plazowa = polylines.find((p) => p.name.includes('Plażowa') && p.points.length >= 3);
  if (plazowa) {
    const [x0, z0] = plazowa.points[0];
    const [x1, z1] = plazowa.points[1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len > 8) {
      const ux = (x1 - x0) / len;
      const uz = (z1 - z0) / len;
      crosswalks.push({
        x: (x0 + x1) / 2,
        z: (z0 + z1) / 2,
        angle: Math.atan2(ux, uz),
        roadWidth: plazowa.width,
      });
    }
  }

  const stripes = new GeoAccumulator();
  const stripeW = 0.46;
  const stripeLen = 3.0;

  // Keep crosswalks on ribbons: move any inside a junction setback to setback + 2 m
  for (const cw of crosswalks) {
    const ux = Math.sin(cw.angle);
    const uz = Math.cos(cw.angle);
    for (const node of junctions) {
      for (const arm of node.arms) {
        if (Math.abs(arm.ux * ux + arm.uz * uz) < 0.9) continue;
        const rx = cw.x - node.x;
        const rz = cw.z - node.z;
        const s = rx * arm.ux + rz * arm.uz;
        const lat = Math.abs(rx * arm.uz - rz * arm.ux);
        if (lat < arm.h && s > -0.1 && s < arm.setback + stripeLen / 2) {
          cw.x = node.x + arm.ux * (arm.setback + 2);
          cw.z = node.z + arm.uz * (arm.setback + 2);
        }
      }
    }
  }

  PEDESTRIAN_CROSSINGS.length = 0;
  for (const cw of crosswalks) {
    PEDESTRIAN_CROSSINGS.push({ x: cw.x, z: cw.z, ux: Math.sin(cw.angle), uz: Math.cos(cw.angle), roadWidth: cw.roadWidth });
  }

  const stripeLift = ROAD_SURFACE_LIFT.secondary + 0.02;
  for (const cw of crosswalks) {
    const usableW = cw.roadWidth - 1.0;
    const stripePitch = 0.95;
    const count = Math.max(3, Math.floor(usableW / stripePitch));
    const startOff = -((count - 1) * stripePitch) / 2;

    // Road direction (sin(angle), cos(angle)); crosswise normal is (cos(angle), -sin(angle))
    const ux = Math.sin(cw.angle);
    const uz = Math.cos(cw.angle);
    const nx = Math.cos(cw.angle);
    const nz = -Math.sin(cw.angle);

    for (let i = 0; i < count; i++) {
      const off = startOff + i * stripePitch;
      const sx = cw.x + nx * off - ux * (stripeLen / 2);
      const sz = cw.z + nz * off - uz * (stripeLen / 2);
      stripes.addStrip(
        sx,
        sz,
        ux,
        uz,
        stripeLen,
        -stripeW / 2,
        stripeW / 2,
        2,
        stripeLift,
        (s, o) => [o / stripeW + 0.5, s / stripeLen],
        1.0
      );
    }
  }

  if (stripes.isEmpty) return;

  const paintMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.65,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const mesh = new THREE.Mesh(stripes.toGeometry(), paintMat);
  mesh.receiveShadow = true;
  group.add(mesh);
}

interface ShelterPlacement {
  x: number;
  z: number;
  ux: number;
  uz: number;
  nx: number;
  nz: number;
  angle: number;
}

/**
 * Wiata przystankowa „Zarzecze Centrum” near (0, 0), offset cleanly onto the roadside shoulder.
 */
function buildBusShelter(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  colliders: ColliderBox[]
): ShelterPlacement {
  const beskidzka = beskidzkaFromCentre(polylines);
  let cx = 14.5;
  let cz = -20.5;
  let ux = -0.449;
  let uz = 0.893;
  let nx = uz;
  let nz = -ux;
  let angle = Math.atan2(ux, uz);

  if (beskidzka && beskidzka.points.length >= 2) {
    // Segment from (123, -244.6) -> (0, 0): place 24m northeast of (0, 0) on the northwest shoulder
    const [x0, z0] = beskidzka.points[0];
    const [x1, z1] = beskidzka.points[1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    ux = (x1 - x0) / len;
    uz = (z1 - z0) / len;
    // local +X after rotation.y = atan2(ux, uz) points along (uz, -ux)
    nx = uz;
    nz = -ux;
    angle = Math.atan2(ux, uz);

    const distFromCenter = 24;
    const baseX = x1 - ux * distFromCenter;
    const baseZ = z1 - uz * distFromCenter;
    // Offset cleanly off the asphalt (halfWidth + curb + sidewalk + shelter half-depth)
    const shoulderOffset = beskidzka.width / 2 + 2.75;
    cx = baseX + nx * shoulderOffset;
    cz = baseZ + nz * shoulderOffset;
  }

  const widthZ = 4.2;
  const depthX = 1.65;
  const heightY = 2.45;

  // Level pad: sample terrain under its corners, sit on the highest, reach below the lowest
  const padX = depthX + 0.7;
  const padZ = widthZ + 1.6;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  let maxH = getTerrainHeight(cx, cz);
  let minH = maxH;
  for (const lx of [-padX / 2, padX / 2]) {
    for (const lz of [-padZ / 2, padZ / 2]) {
      const h = getTerrainHeight(cx + lx * cosA + lz * sinA, cz - lx * sinA + lz * cosA);
      maxH = Math.max(maxH, h);
      minH = Math.min(minH, h);
    }
  }

  const shelter = new THREE.Group();
  shelter.position.set(cx, maxH + 0.13, cz);
  shelter.rotation.y = angle;

  const padH = 0.13 + (maxH - minH) + 0.6;
  const pad = new THREE.Mesh(
    new THREE.BoxGeometry(padX, padH, padZ),
    new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.9, metalness: 0.02 })
  );
  pad.position.set(0, -padH / 2, 0);
  pad.castShadow = true;
  pad.receiveShadow = true;
  shelter.add(pad);

  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x263238,
    metalness: 0.6,
    roughness: 0.42,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x93c5fd,
    transparent: true,
    opacity: 0.36,
    roughness: 0.12,
    metalness: 0.25,
    side: THREE.DoubleSide,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: 0x9a6234,
    roughness: 0.82,
  });

  const postGeo = new THREE.BoxGeometry(0.09, heightY, 0.09);
  for (const px of [-depthX / 2, depthX / 2]) {
    for (const pz of [-widthZ / 2, widthZ / 2]) {
      const p = new THREE.Mesh(postGeo, frameMat);
      p.position.set(px, heightY / 2, pz);
      p.castShadow = true;
      shelter.add(p);
    }
  }
  const midPost = new THREE.Mesh(postGeo, frameMat);
  midPost.position.set(depthX / 2, heightY / 2, 0);
  shelter.add(midPost);

  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(depthX + 0.55, 0.12, widthZ + 0.3),
    frameMat
  );
  roof.position.set(-0.08, heightY + 0.05, 0);
  roof.rotation.z = -0.05;
  roof.castShadow = true;
  roof.receiveShadow = true;
  shelter.add(roof);

  const fasciaMat = new THREE.MeshStandardMaterial({
    map: createBusShelterHeaderTexture(),
    roughness: 0.35,
  });
  const fascia = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.42, widthZ + 0.2),
    [frameMat, fasciaMat, frameMat, frameMat, frameMat, frameMat]
  );
  fascia.position.set(-depthX / 2 - 0.16, heightY - 0.04, 0);
  shelter.add(fascia);

  const backGlass = new THREE.Mesh(new THREE.PlaneGeometry(widthZ - 0.14, heightY - 0.35), glassMat);
  backGlass.position.set(depthX / 2 - 0.02, heightY / 2 + 0.05, 0);
  backGlass.rotation.y = -Math.PI / 2;
  shelter.add(backGlass);

  for (const sz of [-widthZ / 2 + 0.02, widthZ / 2 - 0.02]) {
    const sideGlass = new THREE.Mesh(new THREE.PlaneGeometry(depthX - 0.14, heightY - 0.35), glassMat);
    sideGlass.position.set(0, heightY / 2 + 0.05, sz);
    shelter.add(sideGlass);
  }

  const benchSeat = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.07, widthZ - 0.7), woodMat);
  benchSeat.position.set(depthX / 2 - 0.34, 0.48, 0);
  benchSeat.castShadow = true;
  shelter.add(benchSeat);

  const benchBack = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, widthZ - 0.7), woodMat);
  benchBack.position.set(depthX / 2 - 0.12, 0.78, 0);
  shelter.add(benchBack);

  for (const lz of [-1.2, 1.2]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.46, 0.08), frameMat);
    leg.position.set(depthX / 2 - 0.34, 0.23, lz);
    shelter.add(leg);
  }

  const timetableMat = new THREE.MeshStandardMaterial({
    map: createTimetableTexture(),
    roughness: 0.45,
  });
  const timetable = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.85, 0.65),
    [frameMat, timetableMat, frameMat, frameMat, frameMat, frameMat]
  );
  timetable.position.set(depthX / 2 - 0.08, 1.48, -1.25);
  shelter.add(timetable);

  const bin = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.18, 0.68, 10),
    new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.5 })
  );
  bin.position.set(-0.35, 0.34, widthZ / 2 + 0.45);
  bin.castShadow = true;
  shelter.add(bin);

  group.add(shelter);

  // Rotated AABB collider
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const hx = (depthX * c + widthZ * s) / 2 + 0.2;
  const hz = (depthX * s + widthZ * c) / 2 + 0.2;
  colliders.push({
    minX: cx - hx,
    maxX: cx + hx,
    minZ: cz - hz,
    maxZ: cz + hz,
    label: 'Wiata przystankowa Zarzecze Centrum',
  });

  // Three places on the bench (seat top at 0.515 m above the pad), facing the road (-n)
  BUS_STOP_SEATS.length = 0;
  for (const along of [-1.05, 0, 1.05]) {
    BUS_STOP_SEATS.push({
      x: cx + nx * (depthX / 2 - 0.24) + ux * along,
      y: maxH + 0.13 + 0.515,
      z: cz + nz * (depthX / 2 - 0.24) + uz * along,
      // Facing -n: forward = (-sin h, -cos h) = (-nx, -nz)
      heading: Math.atan2(nx, nz),
    });
  }

  return { x: cx, z: cz, ux, uz, nx, nz, angle };
}

function buildRoadSigns(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  shelterInfo: ShelterPlacement
): void {
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    metalness: 0.65,
    roughness: 0.35,
  });
  const backMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.5,
    roughness: 0.5,
  });

  const texB33 = createRoadSignTexture('B33');
  const texD6 = createRoadSignTexture('D6');
  const texD1 = createRoadSignTexture('D1');
  const texD15 = createRoadSignTexture('D15');

  const matB33 = new THREE.MeshStandardMaterial({
    map: texB33,
    transparent: true,
    alphaTest: 0.5,
    roughness: 0.4,
  });
  const matD6 = new THREE.MeshStandardMaterial({ map: texD6, roughness: 0.4 });
  const matD1 = new THREE.MeshStandardMaterial({ map: texD1, roughness: 0.4 });
  const matD15 = new THREE.MeshStandardMaterial({ map: texD15, roughness: 0.4 });

  const poleGeo = new THREE.CylinderGeometry(0.045, 0.045, 2.75, 8);
  const squareGeo = new THREE.BoxGeometry(0.76, 0.76, 0.05);
  const diamondGeo = new THREE.BoxGeometry(0.64, 0.64, 0.05);
  const circleGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.04, 24);
  circleGeo.rotateX(Math.PI / 2);
  // CylinderGeometry's top-cap UVs run 90° clockwise from upright after rotateX(PI/2)
  circleGeo.rotateZ(Math.PI / 2);

  type SignSpec = {
    type: 'B33' | 'D6' | 'D1' | 'D15';
    x: number;
    z: number;
    rotY: number;
  };

  const signs: SignSpec[] = [];

  // D-15 right next to the bus shelter
  signs.push({
    type: 'D15',
    x: shelterInfo.x - shelterInfo.nx * 1.15 - shelterInfo.ux * 3.2,
    z: shelterInfo.z - shelterInfo.nz * 1.15 - shelterInfo.uz * 3.2,
    rotY: shelterInfo.angle + Math.PI,
  });

  const isInsideOtherRoad = (px: number, pz: number, ownPolyId: string): boolean => {
    for (const r of ROADS) {
      if (r.id.startsWith(`${ownPolyId}-`)) continue;
      if (pointToSegmentDistance(px, pz, r.x1, r.z1, r.x2, r.z2) < r.width / 2 + 1.0) {
        return true;
      }
    }
    return false;
  };

  const beskidzka = beskidzkaFromCentre(polylines);
  if (beskidzka && beskidzka.points.length >= 5) {
    const placeOnSeg = (
      segIdx: number,
      t: number,
      side: 1 | -1,
      type: 'B33' | 'D6' | 'D1' | 'D15',
      flipFace = false
    ) => {
      const [x1, z1] = beskidzka.points[segIdx];
      const [x2, z2] = beskidzka.points[segIdx + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 1) return;
      const ux = dx / len;
      const uz = dz / len;
      const nx = uz;
      const nz = -ux;
      const off = beskidzka.width / 2 + 1.2;
      const sx = x1 + dx * t + nx * side * off;
      const sz = z1 + dz * t + nz * side * off;
      if (isInsideOtherRoad(sx, sz, beskidzka.id)) return;
      signs.push({
        type,
        x: sx,
        z: sz,
        rotY: Math.atan2(ux, uz) + (flipFace ? 0 : Math.PI),
      });
    };

    // B-33 (50 km/h) on northern & southern approaches of ul. Beskidzka
    placeOnSeg(0, 0.15, 1, 'B33', false);
    placeOnSeg(3, 0.78, -1, 'B33', true);

    // D-6 (Crosswalk) near (0, 0) center
    placeOnSeg(0, 0.94, 1, 'D6', false);
    placeOnSeg(1, 0.32, -1, 'D6', true);

    // D-1 (Priority road) along ul. Beskidzka
    placeOnSeg(0, 0.55, 1, 'D1', false);
    placeOnSeg(2, 0.35, -1, 'D1', true);
    placeOnSeg(2, 0.72, 1, 'D1', false);
  }

  for (const s of signs) {
    const sg = new THREE.Group();
    // Sunk slightly so the pole doesn't float on slopes
    sg.position.set(s.x, getTerrainHeight(s.x, s.z) - 0.05, s.z);
    sg.rotation.y = s.rotY;

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 1.375;
    pole.castShadow = true;
    sg.add(pole);

    if (s.type === 'B33') {
      const disc = new THREE.Mesh(circleGeo, [backMat, matB33, backMat]);
      disc.position.set(0, 2.45, 0.04);
      disc.castShadow = true;
      sg.add(disc);
    } else if (s.type === 'D1') {
      const board = new THREE.Mesh(diamondGeo, [
        backMat,
        backMat,
        backMat,
        backMat,
        matD1,
        backMat,
      ]);
      board.position.set(0, 2.45, 0.04);
      board.rotation.z = Math.PI / 4;
      board.castShadow = true;
      sg.add(board);
    } else {
      const faceMat = s.type === 'D6' ? matD6 : matD15;
      const board = new THREE.Mesh(squareGeo, [
        backMat,
        backMat,
        backMat,
        backMat,
        faceMat,
        backMat,
      ]);
      board.position.set(0, 2.45, 0.04);
      board.castShadow = true;
      sg.add(board);
    }

    group.add(sg);
  }
}

/**
 * Instanced Polish roadside delineator posts (słupki prowadzące U-1a) along outer road stretches.
 */
function buildDelineatorPosts(group: THREE.Group, polylines: OsmRoadPolyline[]): void {
  const redPositions: Array<{ x: number; z: number; rotY: number }> = [];
  const whitePositions: Array<{ x: number; z: number; rotY: number }> = [];

  const isNearOtherRoad = (px: number, pz: number, ownPolyId: string): boolean => {
    for (const r of ROADS) {
      if (r.id.startsWith(`${ownPolyId}-`)) continue;
      if (pointToSegmentDistance(px, pz, r.x1, r.z1, r.x2, r.z2) < r.width / 2 + 2.8) {
        return true;
      }
    }
    return false;
  };

  const outerRoads = polylines.filter(
    (p) =>
      p.name.includes('Beskidzka') ||
      p.name.includes('Kopernika') ||
      p.name.includes('Plażowa')
  );

  for (const poly of outerRoads) {
    const off = poly.width / 2 + 1.05;
    for (let i = 0; i < poly.points.length - 1; i++) {
      const [x1, z1] = poly.points[i];
      const [x2, z2] = poly.points[i + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 16) continue;

      const ux = dx / len;
      const uz = dz / len;
      const nx = uz;
      const nz = -ux;
      const rotY = Math.atan2(dx, dz);

      for (let d = 10; d <= len - 10; d += 22) {
        const px = x1 + ux * d;
        const pz = z1 + uz * d;

        // Place mainly on outer stretches away from the village core
        if (Math.hypot(px, pz) < 120) continue;
        // Not on a bridge: its railing guides the way there
        if (getBridgeDeckHeight(px, pz) !== null) continue;

        const rx = px + nx * off;
        const rz = pz + nz * off;
        if (!isNearOtherRoad(rx, rz, poly.id)) {
          redPositions.push({ x: rx, z: rz, rotY });
        }

        const wx = px - nx * off;
        const wz = pz - nz * off;
        if (!isNearOtherRoad(wx, wz, poly.id)) {
          whitePositions.push({ x: wx, z: wz, rotY });
        }
      }
    }
  }

  const postGeo = new THREE.BoxGeometry(0.11, 0.92, 0.06);
  const makeInst = (
    list: Array<{ x: number; z: number; rotY: number }>,
    reflectorHex: string
  ) => {
    if (list.length === 0) return;
    const tex = createDelineatorTexture(reflectorHex);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.45,
      metalness: 0.08,
    });
    const inst = new THREE.InstancedMesh(postGeo, mat, list.length);
    inst.castShadow = true;
    const dummy = new THREE.Object3D();
    list.forEach((p, idx) => {
      dummy.position.set(p.x, getTerrainHeight(p.x, p.z) + 0.46 - 0.05, p.z);
      dummy.rotation.set(0, p.rotY, 0);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  makeInst(redPositions, '#ef4444');
  makeInst(whitePositions, '#f8fafc');
}

/**
 * 2 yellow-and-black speed bumps (progi zwalniające) placed on actual ul. Plażowa & ul. Kościelna midpoints.
 */
function buildSpeedBumps(
  group: THREE.Group,
  polylines: OsmRoadPolyline[],
  speedBumps: SpeedBump[]
): void {
  const bumpMat = new THREE.MeshStandardMaterial({
    map: createSpeedBumpTexture(),
    roughness: 0.78,
    metalness: 0.05,
  });

  const placeBumpOnRoad = (roadKeyword: string, segIndex: number) => {
    const poly = polylines.find((p) => p.name.includes(roadKeyword) && p.points.length > segIndex + 1);
    if (!poly) return;

    const [x1, z1] = poly.points[segIndex];
    const [x2, z2] = poly.points[segIndex + 1];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 2) return;

    const mx = (x1 + x2) / 2;
    const mz = (z1 + z2) / 2;
    const bumpWidth = Math.max(4.6, poly.width - 0.6);

    // Half-cylinder dome arching upward (+Y) and spanning across the road width
    const geo = new THREE.CylinderGeometry(
      0.48,
      0.48,
      bumpWidth,
      12,
      1,
      false,
      Math.PI / 2,
      Math.PI
    );
    geo.rotateX(Math.PI / 2);
    geo.scale(1, 0.24, 1);

    const mesh = new THREE.Mesh(geo, bumpMat);
    mesh.position.set(mx, getTerrainHeight(mx, mz) + ROAD_SURFACE_LIFT.secondary, mz);
    // Yaw: cylinder span perpendicular to road segment direction; then tilt to the terrain normal
    const up = new THREE.Vector3(0, 1, 0);
    const yaw = new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(dx, dz) - Math.PI / 2);
    const n = getTerrainNormal(mx, mz);
    mesh.quaternion
      .setFromUnitVectors(up, new THREE.Vector3(n.nx, n.ny, n.nz))
      .multiply(yaw);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    speedBumps.push({ x: mx, z: mz, radius: bumpWidth * 0.55 });
  };

  placeBumpOnRoad('Plażowa', 1);
  placeBumpOnRoad('Kościelna', 1);
}

/**
 * Builds the paved drivable forecourt ("plac") in front of Dino & OSP Zarzecze:
 *  - Terrain-conforming kostka brukowa paving seamlessly connected to ul. Beskidzka
 *  - Painted white customer parking bays in front of Dino
 *  - Yellow "WYJAZD POŻAROWY" no-parking zone in front of OSP Zarzecze's garage doors
 *  - Flush concrete edging along the outer grass perimeter (open driveway on ul. Beskidzka)
 */
function buildDinoOspPlaza(group: THREE.Group): void {
  const { front, ospApron, toWorld } = DINO_OSP_PLAZA;
  const surfaceLift = ROAD_SURFACE_LIFT.secondary - 0.008;
  const lineLift = ROAD_SURFACE_LIFT.secondary + 0.012;

  const paverMat = createPaverMaterial();
  paverMat.color.setHex(0xc8cdd4); // slightly darker parking-lot kostka brukowa
  paverMat.polygonOffset = true;
  paverMat.polygonOffsetFactor = -1;
  paverMat.polygonOffsetUnits = -1;

  const whitePaintMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.72,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const yellowPaintMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    roughness: 0.68,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const edgeCurbMat = makeMasonry(
    new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.88, metalness: 0.02 }),
    { grain: 0.2, streak: 0.1 }
  );

  /** Builds a terrain-conforming subdivided quad in plaza (u, v) coordinates. */
  const addPavedQuad = (
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    lift: number,
    mat: THREE.Material,
    step = 2.0,
    uvScale = 0.55
  ) => {
    const nu = Math.max(1, Math.round((u1 - u0) / step));
    const nv = Math.max(1, Math.round((v1 - v0) / step));
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iv = 0; iv <= nv; iv++) {
      const v = v0 + ((v1 - v0) * iv) / nv;
      for (let iu = 0; iu <= nu; iu++) {
        const u = u0 + ((u1 - u0) * iu) / nu;
        const [wx, wz] = toWorld(u, v);
        const wy = getTerrainHeight(wx, wz) + lift;
        const n = getTerrainNormal(wx, wz);
        positions.push(wx, wy, wz);
        normals.push(n.nx, n.ny, n.nz);
        uvs.push(u * uvScale, v * uvScale);
      }
    }

    const row = nu + 1;
    for (let iv = 0; iv < nv; iv++) {
      for (let iu = 0; iu < nu; iu++) {
        const a = iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  // 1. Main paved forecourt (Dino parking + entrance off ul. Beskidzka) & OSP apron
  addPavedQuad(front.uMin, front.uMax, front.vMin, front.vMax, surfaceLift, paverMat, 2.0, 0.55);
  addPavedQuad(
    ospApron.uMin,
    ospApron.uMax,
    front.vMax, // starts cleanly where front ends so no double-layer overlap
    ospApron.vMax,
    surfaceLift,
    paverMat,
    2.0,
    0.55
  );

  // 2. Painted white customer parking bays facing Dino's storefront (6 stalls, 2.7m wide x 5.2m deep)
  const stallStartU = -10.8;
  const stallWidth = 2.7;
  const stallCount = 6;
  const stallV0 = 12.6;
  const stallV1 = 17.8;
  const lineW = 0.14;
  for (let i = 0; i <= stallCount; i++) {
    const u = stallStartU + i * stallWidth;
    addPavedQuad(u - lineW / 2, u + lineW / 2, stallV0, stallV1, lineLift, whitePaintMat, 2.5, 1);
  }
  // Front wheel-stop baseline along the stalls
  addPavedQuad(
    stallStartU - lineW / 2,
    stallStartU + stallCount * stallWidth + lineW / 2,
    stallV1 - lineW / 2,
    stallV1 + lineW / 2,
    lineLift,
    whitePaintMat,
    2.5,
    1
  );

  // 3. Yellow "WYJAZD POŻAROWY" safety box in front of OSP Zarzecze's two red garage doors
  const ospBoxU0 = 11.4;
  const ospBoxU1 = 24.6;
  const ospBoxV0 = 36.2;
  const ospBoxV1 = 42.6;
  const yw = 0.18;
  addPavedQuad(ospBoxU0, ospBoxU1, ospBoxV0, ospBoxV0 + yw, lineLift, yellowPaintMat, 2.5, 1);
  addPavedQuad(ospBoxU0, ospBoxU1, ospBoxV1 - yw, ospBoxV1, lineLift, yellowPaintMat, 2.5, 1);
  addPavedQuad(ospBoxU0, ospBoxU0 + yw, ospBoxV0, ospBoxV1, lineLift, yellowPaintMat, 2.5, 1);
  addPavedQuad(ospBoxU1 - yw, ospBoxU1, ospBoxV0, ospBoxV1, lineLift, yellowPaintMat, 2.5, 1);
  // Subtle yellow stripes inside the fire-truck staging box
  for (let u = ospBoxU0 + 2.2; u < ospBoxU1 - 1.2; u += 2.2) {
    addPavedQuad(u - 0.08, u + 0.08, ospBoxV0 + 0.3, ospBoxV1 - 0.3, lineLift, yellowPaintMat, 3.0, 1);
  }

  // 4. Low flush concrete border edging along outer grass edges (leaving ul. Beskidzka open)
  const cw = 0.24;
  const curbLift = ROAD_SURFACE_LIFT.secondary + 0.025;
  addPavedQuad(front.uMin - cw, front.uMin, front.vMin + 1.0, front.vMax, curbLift, edgeCurbMat, 2.5, 0.5);
  addPavedQuad(front.uMax, front.uMax + cw, front.vMin + 1.0, ospApron.vMax, curbLift, edgeCurbMat, 2.5, 0.5);
  addPavedQuad(ospApron.uMin - cw, ospApron.uMin, front.vMax, ospApron.vMax, curbLift, edgeCurbMat, 2.5, 0.5);
  addPavedQuad(ospApron.uMin - cw, ospApron.uMax + cw, ospApron.vMax, ospApron.vMax + cw, curbLift, edgeCurbMat, 2.5, 0.5);
}
