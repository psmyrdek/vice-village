import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type ColliderBox, getTerrainHeight } from './mapData';
import {
  COURT, HOOPS, HOOP_BOARD, HOOP_POLE, PLAYGROUND, SAND, SCHOOL, SCHOOL_LIFT, SMALL_COURT, SPRINT, TRACK,
  schoolToLocal, schoolToWorld, trackCorner,
} from './schoolGround';
import { dustWithSnow } from './SnowCover';
import { QUALITY } from '../quality';
import { freeCanvasOnceUploaded } from './textureWarm';

/**
 * Draws the school's sports ground (schoolGround.ts): everything stands in its local frame
 * (x = u, z = v), merged into five meshes. Surfaces are laid on the terrain vertex by vertex,
 * `SCHOOL_LIFT` above it, where every mover stands (getRaisedSurfaceLift()).
 */
export interface SchoolGround {
  group: THREE.Group;
  colliders: ColliderBox[];
  /** The four hoops' nets, one instance each in HOOPS order: the basketball round swings them. */
  nets: THREE.InstancedMesh;
}

/** Ring height above the floor (m). */
export const RING_Y = 3.05;
export const RING_R = 0.225;

/** Seats round the courts for the villagers: world position, seat top, the way they face. */
export const SCHOOL_BENCHES: ReadonlyArray<{ x: number; z: number; y: number; heading: number }> = (() => {
  const out: Array<{ x: number; z: number; y: number; heading: number }> = [];
  const add = (u: number, v: number, du: number, dv: number): void => {
    const [x, z] = schoolToWorld(u, v);
    const [x1, z1] = schoolToWorld(u + du, v + dv);
    out.push({ x, z, y: getTerrainHeight(x, z) + 0.46, heading: Math.atan2(x - x1, z - z1) });
  };
  for (const v of [-1.5, 1.5]) {
    add(-23.7, v, 1, 0);
    add(23.5, v, -1, 0);
  }
  for (const du of [-2.4, 0, 2.4]) {
    add(SMALL_COURT.u + du, -34.3, 0, 1);
    add(SMALL_COURT.u + du, -20.9, 0, -1);
  }
  return out;
})();

function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const COURT_PX = QUALITY.name === 'mobile' ? 1280 : 2048;
const COURT_K = COURT_PX / (COURT.halfU * 2);
const COURT_H = Math.round(COURT.halfV * 2 * COURT_K);
const SMALL_W = Math.round(SMALL_COURT.halfU * 2 * COURT_K);
const SMALL_H = Math.round(SMALL_COURT.halfV * 2 * COURT_K);
const ATLAS_H = COURT_H + SMALL_H + 16;

/** The red court with its handball and basketball markings, and the blue one under it. */
function courtTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = COURT_PX;
  canvas.height = ATLAS_H;
  const c = canvas.getContext('2d')!;
  const rnd = seeded(7);
  const blotches = (x: number, y: number, w: number, h: number, n: number, light: string, dark: string): void => {
    for (let i = 0; i < n; i++) {
      const r = 40 + rnd() * 190;
      const px = x + rnd() * w;
      const py = y + rnd() * h;
      const g = c.createRadialGradient(px, py, 0, px, py, r);
      const col = rnd() < 0.5 ? light : dark;
      g.addColorStop(0, col);
      g.addColorStop(1, col.replace(/[\d.]+\)$/, '0)'));
      c.fillStyle = g;
      c.fillRect(px - r, py - r, r * 2, r * 2);
    }
  };
  c.fillStyle = '#93474b';
  c.fillRect(0, 0, COURT_PX, COURT_H + 8);
  c.save();
  c.beginPath();
  c.rect(0, 0, COURT_PX, COURT_H + 8);
  c.clip();
  blotches(0, 0, COURT_PX, COURT_H, 60, 'rgba(196, 108, 108, 0.16)', 'rgba(84, 26, 36, 0.15)');

  c.setTransform(COURT_K, 0, 0, COURT_K, COURT_PX / 2, COURT_H / 2); // metres about the centre
  const handball = 'rgba(236, 222, 178, 0.92)';
  const basket = 'rgba(206, 206, 236, 0.75)';
  const { lineU, lineV, hoopU, hoopHalfU, hoopLineV } = COURT;

  // Basketball, two courts across
  c.strokeStyle = basket;
  c.lineWidth = 0.05;
  for (const bu of [-hoopU, hoopU]) {
    c.strokeRect(bu - hoopHalfU, -hoopLineV, hoopHalfU * 2, hoopLineV * 2);
    c.beginPath();
    c.moveTo(bu - hoopHalfU, 0);
    c.lineTo(bu + hoopHalfU, 0);
    c.moveTo(bu + 1.8, 0);
    c.arc(bu, 0, 1.8, 0, Math.PI * 2);
    c.stroke();
    for (const s of [-1, 1]) {
      const ring = s * 10.1;
      c.strokeRect(bu - 2.45, Math.min(s * hoopLineV, s * (hoopLineV - 5.8)), 4.9, 5.8);
      const into = s < 0 ? 0 : Math.PI;
      c.beginPath();
      c.arc(bu, s * (hoopLineV - 5.8), 1.8, into, into + Math.PI);
      c.moveTo(bu + (s < 0 ? 1.25 : -1.25), ring);
      c.arc(bu, ring, 1.25, into, into + Math.PI);
      const a = Math.acos(6.6 / 6.75);
      c.moveTo(bu + (s < 0 ? 6.6 : -6.6), s * hoopLineV);
      c.arc(bu, ring, 6.75, into + a, into + Math.PI - a);
      c.lineTo(bu + (s < 0 ? -6.6 : 6.6), s * hoopLineV);
      c.stroke();
    }
  }

  // Handball: worn goal areas, 9 m line, 7 m and 4 m marks
  for (const s of [-1, 1]) {
    const area = (r: number): void => {
      c.beginPath();
      c.moveTo(s * lineU, -1.5 - r);
      c.arc(s * lineU, -1.5, r, -Math.PI / 2, s < 0 ? 0 : -Math.PI, s > 0);
      c.lineTo(s * (lineU - r), 1.5);
      c.arc(s * lineU, 1.5, r, s < 0 ? 0 : Math.PI, Math.PI / 2, s > 0);
    };
    area(6);
    c.fillStyle = 'rgba(108, 82, 70, 0.62)';
    c.fill();
    c.strokeStyle = handball;
    c.stroke();
    c.save();
    c.beginPath();
    c.rect(-lineU, -lineV, lineU * 2, lineV * 2);
    c.clip();
    c.setLineDash([0.15, 0.15]);
    area(9);
    c.stroke();
    c.restore();
    c.beginPath();
    c.moveTo(s * (lineU - 7), -0.5);
    c.lineTo(s * (lineU - 7), 0.5);
    c.moveTo(s * (lineU - 4), -0.08);
    c.lineTo(s * (lineU - 4), 0.08);
    c.stroke();
  }
  c.strokeRect(-lineU, -lineV, lineU * 2, lineV * 2);
  c.beginPath();
  c.moveTo(0, -lineV);
  c.lineTo(0, lineV);
  c.stroke();
  c.restore();

  // The small court: concrete border, blue paint worn through in places
  const top = COURT_H + 12;
  c.fillStyle = '#b9b3a4';
  c.fillRect(0, top - 4, SMALL_W + 8, SMALL_H + 8);
  c.save();
  c.beginPath();
  c.rect(0, top - 4, SMALL_W + 8, SMALL_H + 8);
  c.clip();
  blotches(0, top, SMALL_W, SMALL_H, 26, 'rgba(214, 208, 192, 0.2)', 'rgba(110, 104, 92, 0.16)');
  c.setTransform(COURT_K, 0, 0, COURT_K, SMALL_W / 2, top + SMALL_H / 2);
  const { lineU: su, lineV: sv } = SMALL_COURT;
  c.fillStyle = '#4f93bd';
  c.fillRect(-su, -sv, su * 2, sv * 2);
  for (const [x, y, r] of [[4, 2.6, 1.3], [5.6, 2.2, 0.8], [-5, -2, 0.9], [0.5, 3.6, 0.7]]) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(206, 196, 176, 0.5)');
    g.addColorStop(1, 'rgba(206, 196, 176, 0)');
    c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  c.strokeStyle = 'rgba(240, 244, 246, 0.9)';
  c.lineWidth = 0.05;
  c.strokeRect(-su, -sv, su * 2, sv * 2);
  c.beginPath();
  for (const u of [-3, 0, 3]) {
    c.moveTo(u, -sv);
    c.lineTo(u, sv);
  }
  c.stroke();
  c.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'school-court';
  freeCanvasOnceUploaded(tex);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

const TRACK_TILE = 24;
/** Across the track (u, inner to outer edge) its lane lines; along it (v) worn blue, TRACK_TILE m a tile. */
function trackTexture(): THREE.CanvasTexture {
  const n = 512;
  const long = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = long;
  const c = canvas.getContext('2d')!;
  const rnd = seeded(11);
  c.fillStyle = '#3d7fae';
  c.fillRect(0, 0, n, long);
  for (let i = 0; i < 70; i++) {
    const r = 30 + rnd() * 110;
    const x = rnd() * n;
    const y = rnd() * long;
    const col = rnd() < 0.5 ? '150, 198, 226' : '26, 78, 118';
    for (const dy of [-long, 0, long]) {
      const g = c.createRadialGradient(x, y + dy, 0, x, y + dy, r);
      g.addColorStop(0, `rgba(${col}, 0.08)`);
      g.addColorStop(1, `rgba(${col}, 0)`);
      c.fillStyle = g;
      c.fillRect(x - r, y + dy - r, r * 2, r * 2);
    }
  }
  c.fillStyle = 'rgba(238, 245, 248, 0.9)';
  for (let l = 0; l <= TRACK.lanes; l++) {
    const x = (l / TRACK.lanes) * n;
    c.fillRect(l === 0 ? 0 : l === TRACK.lanes ? n - 8 : x - 2.5, 0, l % TRACK.lanes ? 5 : 8, long);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'school-track';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function netTexture(): THREE.CanvasTexture {
  const n = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const c = canvas.getContext('2d')!;
  c.strokeStyle = '#eef2f4';
  c.lineWidth = 7;
  for (const s of [-1, 0, 1]) {
    c.beginPath();
    c.moveTo(s * n, 0);
    c.lineTo(s * n + n, n);
    c.moveTo(s * n + n, 0);
    c.lineTo(s * n, n);
    c.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'school-net';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Surface height in the local frame, `lift` above the terrain. */
const floor = (u: number, v: number, lift = SCHOOL_LIFT): number => getTerrainHeight(...schoolToWorld(u, v)) + lift;

/** A grid of points (rows along, columns across), each laid on the ground, with its texture coordinates. */
function grid(rows: number, cols: number, at: (r: number, c: number) => [u: number, v: number, s: number, t: number], lift = SCHOOL_LIFT): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let r = 0; r <= rows; r++) {
    for (let k = 0; k <= cols; k++) {
      const [u, v, s, t] = at(r, k);
      pos.push(u, floor(u, v, lift), v);
      uv.push(s, t);
      if (r < rows && k < cols) {
        const a = r * (cols + 1) + k;
        idx.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Every surface here faces up, whichever way its rows ran
  if (g.attributes.normal.getY(0) < 0) {
    for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
    g.setIndex(idx);
    g.computeVertexNormals();
  }
  return g;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** One closed line round the oval at `t` (0 inner, 1 outer edge): straight, arc, straight, arc. */
function ovalLine(t: number): Array<[number, number]> {
  const h = lerp(TRACK.inner.h, TRACK.outer.h, t);
  const r = lerp(TRACK.inner.r, TRACK.outer.r, t);
  const cu = trackCorner({ h, r });
  const a = Math.asin(h / r);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < 18; i++) out.push([lerp(-cu, cu, i / 18), -h]);
  for (let i = 0; i < 26; i++) out.push([TRACK.cu + r * Math.cos(lerp(-a, a, i / 26)), r * Math.sin(lerp(-a, a, i / 26))]);
  for (let i = 0; i < 18; i++) out.push([lerp(cu, -cu, i / 18), h]);
  for (let i = 0; i <= 26; i++) out.push([-TRACK.cu - r * Math.cos(lerp(-a, a, i / 26)), -r * Math.sin(lerp(-a, a, i / 26))]);
  return out;
}

function buildTrack(): THREE.BufferGeometry {
  const COLS = 4;
  const lines = Array.from({ length: COLS + 1 }, (_, k) => ovalLine(k / COLS));
  const mid = lines[COLS / 2];
  const along = [0];
  for (let i = 1; i < mid.length; i++) along.push(along[i - 1] + Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]) / TRACK_TILE);
  const tiles = Math.round(along[along.length - 1]);
  const fit = tiles / along[along.length - 1]; // whole tiles: no seam where the oval closes
  const oval = grid(mid.length - 1, COLS, (r, k) => [...lines[k][r], k / COLS, along[r] * fit]);
  // The sprint straight, from the oval's outer arc to the sand
  const outerU = (v: number): number => TRACK.cu + Math.sqrt(TRACK.outer.r ** 2 - v * v);
  const sprint = grid(16, COLS, (r, k) => {
    const v = -lerp(TRACK.inner.h, TRACK.outer.h, k / COLS);
    const u = lerp(outerU(v) - 0.04, SPRINT.u1, r / 16);
    return [u, v, k / COLS, u / TRACK_TILE];
  });
  return mergeGeometries([oval, sprint])!;
}

export function buildSchoolGround(): SchoolGround {
  const group = new THREE.Group();
  group.name = 'school-ground';
  group.position.set(SCHOOL.x, 0, SCHOOL.z);
  group.rotation.y = SCHOOL.rot;
  const colliders: ColliderBox[] = [];
  const cos = Math.abs(Math.cos(SCHOOL.rot));
  const sin = Math.abs(Math.sin(SCHOOL.rot));
  const solid = (u: number, v: number, hu: number, hv: number, label: string): void => {
    const [x, z] = schoolToWorld(u, v);
    const hx = hu * cos + hv * sin;
    const hz = hu * sin + hv * cos;
    colliders.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, label });
  };

  const add = (geo: THREE.BufferGeometry, mat: THREE.MeshStandardMaterial, name: string, cast: boolean): void => {
    dustWithSnow(mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  // Surfaces win over the terrain a hand's breadth below them at any distance
  const onGround = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };

  // 1. The two painted courts
  const red = grid(12, 20, (r, k) => {
    const u = lerp(-COURT.halfU, COURT.halfU, k / 20);
    const v = lerp(-COURT.halfV, COURT.halfV, r / 12);
    return [u, v, k / 20, 1 - ((r / 12) * COURT_H) / ATLAS_H];
  });
  const small = grid(8, 12, (r, k) => [
    SMALL_COURT.u + lerp(-SMALL_COURT.halfU, SMALL_COURT.halfU, k / 12),
    SMALL_COURT.v + lerp(-SMALL_COURT.halfV, SMALL_COURT.halfV, r / 8),
    ((k / 12) * SMALL_W) / COURT_PX,
    1 - (COURT_H + 12 + (r / 8) * SMALL_H) / ATLAS_H,
  ]);
  add(mergeGeometries([red, small])!, new THREE.MeshStandardMaterial({ map: courtTexture(), roughness: 0.9, ...onGround }), 'school-courts', false);

  // 2. The track
  add(buildTrack(), new THREE.MeshStandardMaterial({ map: trackTexture(), roughness: 0.88, ...onGround }), 'school-track', false);

  // Everything else is one colour per part
  const colour = new THREE.Color();
  const tint = (g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
    colour.set(hex);
    const n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colour.toArray(a, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  };

  // 3. Flat colours: sand, the playground's rubber, kerbs and edges (over the track where they meet)
  const flats: THREE.BufferGeometry[] = [];
  const rect = (u0: number, u1: number, v0: number, v1: number, hex: number, lift: number): void => {
    flats.push(tint(grid(3, 3, (r, k) => [lerp(u0, u1, k / 3), lerp(v0, v1, r / 3), 0, 0], lift), hex));
  };
  rect(SAND.u0, SAND.u1, SAND.v0, SAND.v1, 0xe6e0d2, SCHOOL_LIFT - 0.012);
  rect(SAND.u0 + 0.3, SAND.u1 - 0.3, SAND.v0 + 0.3, SAND.v1 - 0.3, 0xcdb98c, SCHOOL_LIFT - 0.004);
  // Start and finish lines across the straight
  for (const u of [-17.5, 42.3, SPRINT.u1 - 0.1]) rect(u - 0.035, u + 0.035, -TRACK.outer.h, -TRACK.inner.h, 0xeef5f8, SCHOOL_LIFT + 0.006);
  // Rubber laid in triangles of about 2 m, so it follows the ground
  const play = PLAYGROUND.map(([x, z]) => new THREE.Vector2(...schoolToLocal(x, z)));
  for (const tri of THREE.ShapeUtils.triangulateShape(play, [])) {
    const [a, b, c] = tri.map((i) => play[i]);
    const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / 2));
    flats.push(tint(grid(n, n, (r, k) => {
      const s = r / n;
      const t = (k / n) * (1 - s);
      return [a.x + (c.x - a.x) * s + (b.x - a.x) * t, a.y + (c.y - a.y) * s + (b.y - a.y) * t, 0, 0];
    }), 0x6a3156));
  }
  /** The side of a surface down into the grass, with a narrow top where it has a kerb. */
  const edge = (line: Array<[number, number]>, hex: number, band = 0): void => {
    for (let i = 0; i < line.length - 1; i++) {
      const [u0, v0] = line[i];
      const [u1, v1] = line[i + 1];
      const len = Math.hypot(u1 - u0, v1 - v0);
      if (len < 1e-3) continue;
      const nu = (-(v1 - v0) / len) * (band || 0.01);
      const nv = ((u1 - u0) / len) * (band || 0.01);
      const g = new THREE.BufferGeometry();
      const y0 = floor(u0, v0, SCHOOL_LIFT + (band ? 0.016 : 0));
      const y1 = floor(u1, v1, SCHOOL_LIFT + (band ? 0.016 : 0));
      g.setAttribute('position', new THREE.Float32BufferAttribute([
        u0 - nu, y0, v0 - nv, u1 - nu, y1, v1 - nv, u0 + nu, y0, v0 + nv, u1 + nu, y1, v1 + nv, // top
        u0 - nu, y0, v0 - nv, u1 - nu, y1, v1 - nv, u0 - nu, y0 - SCHOOL_LIFT - 0.05, v0 - nv, u1 - nu, y1 - SCHOOL_LIFT - 0.05, v1 - nv,
        u0 + nu, y0, v0 + nv, u1 + nu, y1, v1 + nv, u0 + nu, y0 - SCHOOL_LIFT - 0.05, v0 + nv, u1 + nu, y1 - SCHOOL_LIFT - 0.05, v1 + nv,
      ], 3));
      const side = [-nu / (band || 0.01), 0, -nv / (band || 0.01)];
      const normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
      for (let k = 0; k < 4; k++) normals.push(...side);
      for (let k = 0; k < 4; k++) normals.push(-side[0], 0, -side[2]);
      g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(24), 2));
      g.setIndex([0, 1, 2, 1, 3, 2, 4, 6, 5, 5, 6, 7, 8, 9, 10, 9, 11, 10]);
      flats.push(tint(g, hex));
    }
  };
  const box4 = (u0: number, u1: number, v0: number, v1: number): Array<[number, number]> => {
    // In steps, so the edge keeps to the surface where the ground bends under it
    const out: Array<[number, number]> = [];
    const c: Array<[number, number]> = [[u0, v0], [u1, v0], [u1, v1], [u0, v1], [u0, v0]];
    for (let i = 0; i < 4; i++) for (let k = 0; k < 6; k++) out.push([lerp(c[i][0], c[i + 1][0], k / 6), lerp(c[i][1], c[i + 1][1], k / 6)]);
    out.push(c[0]);
    return out;
  };
  const CONCRETE = 0xc9c6bc;
  edge(ovalLine(0), CONCRETE, 0.04);
  edge(ovalLine(1), CONCRETE, 0.04);
  const line = (u0: number, v0: number, u1: number, v1: number, n: number): Array<[number, number]> =>
    Array.from({ length: n + 1 }, (_, i) => [lerp(u0, u1, i / n), lerp(v0, v1, i / n)]);
  edge(line(trackCorner(TRACK.outer), -TRACK.outer.h, SPRINT.u1, -TRACK.outer.h, 12), CONCRETE, 0.04);
  edge(line(TRACK.cu + Math.sqrt(TRACK.outer.r ** 2 - TRACK.inner.h ** 2), -TRACK.inner.h, SPRINT.u1, -TRACK.inner.h, 10), CONCRETE, 0.04);
  edge(line(SPRINT.u1, -TRACK.outer.h, SPRINT.u1, -TRACK.inner.h, 2), CONCRETE, 0.04);
  edge(box4(SAND.u0, SAND.u1, SAND.v0, SAND.v1), 0xe6e0d2, 0.05);
  edge(box4(-COURT.halfU, COURT.halfU, -COURT.halfV, COURT.halfV), 0x7d343a);
  edge(box4(SMALL_COURT.u - SMALL_COURT.halfU, SMALL_COURT.u + SMALL_COURT.halfU, SMALL_COURT.v - SMALL_COURT.halfV, SMALL_COURT.v + SMALL_COURT.halfV), 0xa39d8f);
  for (let i = 0; i < play.length; i++) {
    const a = play[i];
    const b = play[(i + 1) % play.length];
    edge(line(a.x, a.y, b.x, b.y, Math.max(1, Math.round(a.distanceTo(b) / 2))), CONCRETE, 0.04);
  }
  add(mergeGeometries(flats)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), 'school-flats', false);

  // 4. Things that stand: goals, hoops, benches, the playground's equipment
  const parts: THREE.BufferGeometry[] = [];
  const nets: THREE.BufferGeometry[] = [];
  const box = (u: number, y: number, v: number, w: number, h: number, d: number, hex: number, turn = 0): void => {
    const g = new THREE.BoxGeometry(w, h, d);
    if (turn) g.rotateY(turn);
    parts.push(tint(g.translate(u, y, v), hex));
  };
  const BLUE = 0x3f6fc0;
  const WHITE = 0xf2f5f6;
  const STEEL = 0xd9dde0;

  for (const s of [-1, 1]) {
    const gu = s * COURT.lineU;
    const y = floor(gu, 0);
    // Posts and bar banded blue and white, 3 x 2 m
    for (const pv of [-1.54, 1.54]) {
      for (let i = 0; i < 10; i++) box(gu, y + 0.1 + i * 0.2, pv, 0.08, 0.2, 0.08, i % 2 ? BLUE : WHITE);
      box(gu + s * 0.5, y + 0.03, pv, 1, 0.05, 0.05, STEEL);
      const strut = new THREE.BoxGeometry(0.04, Math.hypot(2, 1), 0.04).rotateZ(s * Math.atan2(1, 2)).translate(gu + s * 0.5, y + 1, pv);
      parts.push(tint(strut, STEEL));
      solid(gu, pv, 0.07, 0.07, 'Słupek bramki');
      solid(gu + s * 0.5, pv, 0.5, 0.05, 'Bramka');
      const side = new THREE.BufferGeometry();
      side.setAttribute('position', new THREE.Float32BufferAttribute([gu, y + 2, pv, gu, y, pv, gu + s, y, pv], 3));
      side.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
      side.setAttribute('uv', new THREE.Float32BufferAttribute([0, 16, 0, 0, 8, 0], 2));
      side.setIndex([0, 1, 2]);
      nets.push(side);
    }
    for (let i = 0; i < 15; i++) box(gu, y + 2.04, -1.4 + i * 0.2, 0.08, 0.08, 0.2, i % 2 ? WHITE : BLUE);
    box(gu + s, y + 0.03, 0, 0.05, 0.05, 3.1, STEEL);
    solid(gu + s, 0, 0.06, 1.55, 'Bramka');
    // From the bar down and out to the rear tube, along the struts
    const back = new THREE.PlaneGeometry(3.08, Math.hypot(2, 1)).rotateX(Math.atan2(1, 2)).rotateY((-s * Math.PI) / 2).translate(gu + s * 0.5, y + 1, 0);
    const buv = back.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < buv.count; i++) buv.setXY(i, buv.getX(i) * 25, buv.getY(i) * 18);
    nets.push(back);
  }

  for (const h of HOOPS) {
    const b = Math.sign(h.v); // the board's side: the pole stands outside the court
    const y = floor(h.u, h.v);
    const pv = h.v + b * HOOP_POLE;
    const bv = h.v + b * (HOOP_BOARD + 0.02);
    const foot = floor(h.u, pv, 0);
    box(h.u, (y + 3.75 + foot - 0.3) / 2, pv, 0.14, y + 3.75 - foot + 0.3, 0.14, STEEL);
    for (const ay of [3.2, 3.68]) box(h.u, y + ay, (pv + bv) / 2, 0.08, 0.08, Math.abs(pv - bv), STEEL);
    box(h.u, y + 3.425, bv, 1.8, 1.05, 0.04, WHITE);
    const face = h.v + b * (HOOP_BOARD - 0.004);
    const frame = (w: number, y0: number, hh: number, t: number, hex: number): void => {
      for (const s of [-1, 1]) box(h.u + s * (w / 2 - t / 2), y + y0 + hh / 2, face, t, hh, 0.012, hex);
      for (const yy of [y0 + t / 2, y0 + hh - t / 2]) box(h.u, y + yy, face, w, t, 0.012, hex);
    };
    frame(1.8, 2.9, 1.05, 0.05, 0x23313f);
    frame(0.59, RING_Y + 0.02, 0.45, 0.05, 0xc23b2e);
    parts.push(tint(new THREE.TorusGeometry(RING_R + 0.01, 0.012, 6, 20).rotateX(Math.PI / 2).translate(h.u, y + RING_Y, h.v), 0xe2571e));
    box(h.u, y + RING_Y - 0.02, h.v + b * (RING_R + HOOP_BOARD) * 0.5, 0.12, 0.03, HOOP_BOARD - RING_R, 0xe2571e);
    solid(h.u, pv, 0.1, 0.1, 'Kosz');
  }

  for (const seat of SCHOOL_BENCHES) {
    const [u, v] = schoolToLocal(seat.x, seat.z);
    const alongV = Math.abs(v) < 5; // the two pairs behind the goals run along the goal line
    const turn = alongV ? Math.PI / 2 : 0;
    box(u, seat.y - 0.04, v, 1.9, 0.08, 0.42, 0x8d8f8c, turn);
    for (const s of [-0.75, 0.75]) box(u + (alongV ? 0 : s), seat.y - 0.35, v + (alongV ? s : 0), 0.12, 0.6, 0.36, 0x9c9a92, turn);
    solid(u, v, alongV ? 0.21 : 0.95, alongV ? 0.95 : 0.21, 'Ławka');
  }

  // Playground (world positions read off the orthophoto)
  const at = (x: number, z: number): [number, number, number] => {
    const [u, v] = schoolToLocal(x, z);
    return [u, floor(u, v), v];
  };
  {
    // Sun shelter
    const [u, y, v] = at(-489.1, 147.3);
    for (const a of [-1.5, 1.5]) for (const b of [-1.1, 1.1]) {
      box(u + a, y + 1.1, v + b, 0.1, 2.4, 0.1, 0x77808a);
      solid(u + a, v + b, 0.06, 0.06, 'Altana');
    }
    box(u, y + 2.35, v, 3.4, 0.1, 2.7, 0x4b5966);
  }
  {
    // Swings
    const [u, y, v] = at(-488.8, 150.6);
    for (const b of [-1.5, 1.5]) for (const s of [-1, 1]) {
      const leg = new THREE.BoxGeometry(0.08, 2.3, 0.08).rotateZ(s * 0.35).translate(u + s * 0.38, y + 1.05, v + b);
      parts.push(tint(leg, 0xd7a92a));
    }
    box(u, y + 2.12, v, 0.09, 0.09, 3.1, 0xd7a92a);
    for (const b of [-0.7, 0.7]) {
      box(u, y + 0.48, v + b, 0.22, 0.04, 0.42, 0xd7a92a);
      for (const r of [-0.19, 0.19]) box(u, y + 1.3, v + b + r, 0.015, 1.62, 0.015, 0x3b4148);
    }
    solid(u, v, 0.75, 1.6, 'Huśtawka');
  }
  // Two climbing sets with a slide
  for (const [x, z, roof, rail] of [[-470.7, 152.2, 0x2f6fb5, 0xb5483c], [-465.2, 150.6, 0xc93a32, 0x2f6fb5]] as const) {
    const [u, y, v] = at(x, z);
    for (const a of [-0.6, 0.6]) for (const b of [-0.6, 0.6]) box(u + a, y + 1.2, v + b, 0.1, 2.4, 0.1, 0x8a5a34);
    box(u, y + 1.15, v, 1.3, 0.08, 1.3, 0x9a6a3e);
    box(u, y + 1.55, v - 0.6, 1.2, 0.6, 0.05, rail);
    parts.push(tint(new THREE.ConeGeometry(1.1, 0.7, 4).rotateY(Math.PI / 4).translate(u, y + 2.72, v), roof));
    parts.push(tint(new THREE.BoxGeometry(2, 0.06, 0.5).rotateZ(-0.6).translate(u + 1.45, y + 0.62, v), rail));
    solid(u + 0.8, v, 1.6, 0.7, 'Plac zabaw');
  }
  for (const [x, z, r, hex] of [[-480.1, 152.8, 0.7, 0x9a6ab0], [-477.1, 153.4, 0.85, 0x2d86c8], [-484.6, 152, 0.3, 0x2d86c8], [-482.5, 150.3, 0.3, 0xd7a92a]]) {
    const [u, y, v] = at(x, z);
    parts.push(tint(new THREE.SphereGeometry(r, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, r > 0.5 ? 0.55 : 1.6, 1).translate(u, y, v), hex));
    solid(u, v, r * 0.8, r * 0.8, 'Plac zabaw');
  }
  for (const g of parts) if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
  add(mergeGeometries(parts)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.05 }), 'school-props', true);

  // 5. Nets: the goals' in one mesh, the hoops' as instances
  const netMat = new THREE.MeshStandardMaterial({ map: netTexture(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.9 });
  const goalNets = new THREE.Mesh(mergeGeometries(nets)!, netMat);
  goalNets.name = 'school-goal-nets';
  group.add(goalNets);
  const hoopNet = new THREE.CylinderGeometry(RING_R, 0.135, 0.42, 14, 3, true).translate(0, -0.21, 0);
  const nuv = hoopNet.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < nuv.count; i++) nuv.setXY(i, nuv.getX(i) * 12, nuv.getY(i) * 4);
  const hoopNets = new THREE.InstancedMesh(hoopNet, netMat, HOOPS.length);
  hoopNets.name = 'school-hoop-nets';
  HOOPS.forEach((h, i) => hoopNets.setMatrixAt(i, new THREE.Matrix4().makeTranslation(h.u, floor(h.u, h.v) + RING_Y, h.v)));
  hoopNets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  hoopNets.computeBoundingSphere();
  group.add(hoopNets);

  return { group, colliders, nets: hoopNets };
}
