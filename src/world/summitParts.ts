import * as THREE from 'three';
import { type ColliderBox, ROAD_SURFACE_LIFT, getTerrainHeight, getTerrainNormal } from './mapData';
import { type FurnitureBuild, goLiveFurniture } from './StreetFurniture';
import type { RaisedStripArgs } from './RoadBuilder';
import { type JobStep, StreamScheduler } from './StreamScheduler';
import { FEATURES } from '../debug/features';
import { dustWithSnow } from './SnowCover';
import { freezeStatic } from './sceneGraph';
import { warmTextures } from './textureWarm';
import type { Pt } from './summitFootprints';

/**
 * The building kit of the two summits' scenery (ZarScenery.ts, KocierzScenery.ts): everything of
 * one area is merged into a handful of meshes (one per material), built lazily as a
 * StreamScheduler job, and solid through collect().
 *
 * Paving is cut along the 5 m triangles the terrain is drawn with (getTerrainHeight() is planar on
 * each), so it lies on the ground exactly, at any slope, and needs no height of its own for movers.
 */

// ---------------------------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------------------------
interface SummitMaterials {
  body: THREE.MeshStandardMaterial;
  window: THREE.MeshStandardMaterial;
  bulb: THREE.MeshStandardMaterial;
  beacon: THREE.MeshStandardMaterial;
  ground: THREE.MeshStandardMaterial;
  fence: THREE.MeshStandardMaterial;
  track: THREE.MeshStandardMaterial;
  faces: THREE.MeshStandardMaterial;
}
let mats: SummitMaterials | null = null;

function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function repeat(tex: THREE.CanvasTexture): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Deterministic 0..1 noise for textures and small variations. */
export function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export function summitMaterials(): SummitMaterials {
  if (mats) return mats;
  const grain = repeat(
    canvasTexture(256, 256, (c) => {
      const rnd = seeded(91);
      c.fillStyle = '#e6e6e6';
      c.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 5200; i++) {
        const v = 168 + Math.floor(rnd() * 87);
        c.fillStyle = `rgba(${v},${v},${v},0.55)`;
        const r = 0.6 + rnd() * 1.9;
        c.fillRect(rnd() * 256, rnd() * 256, r, r);
      }
    })
  );
  const wire = repeat(
    canvasTexture(64, 64, (c) => {
      c.clearRect(0, 0, 64, 64);
      c.strokeStyle = '#4d6b57';
      c.lineWidth = 5;
      for (const o of [-64, 0, 64]) {
        c.beginPath();
        c.moveTo(o, 0);
        c.lineTo(o + 64, 64);
        c.moveTo(o + 64, 0);
        c.lineTo(o, 64);
        c.stroke();
      }
    })
  );
  // One metre of track: a concrete slab, two sleepers, the cable groove
  const track = repeat(
    canvasTexture(256, 128, (c) => {
      const rnd = seeded(17);
      c.fillStyle = '#9b9890';
      c.fillRect(0, 0, 256, 128);
      for (let i = 0; i < 900; i++) {
        const v = 110 + Math.floor(rnd() * 80);
        c.fillStyle = `rgba(${v},${v - 4},${v - 12},0.5)`;
        c.fillRect(rnd() * 256, rnd() * 128, 3, 3);
      }
      c.fillStyle = '#6d655a';
      c.fillRect(34, 14, 188, 26);
      c.fillRect(34, 78, 188, 26);
      c.fillStyle = '#3d3b38';
      c.fillRect(124, 0, 8, 128);
    })
  );
  mats = {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.04 }),
    // Big panes: a dimmer glow than the houses' small ones, or the bloom washes the walls out
    window: new THREE.MeshStandardMaterial({ color: 0x2a3b4c, emissive: 0x7a5526, emissiveIntensity: 0.04, roughness: 0.22, metalness: 0.35 }),
    bulb: new THREE.MeshStandardMaterial({ color: 0xfff7d6, emissive: 0xffd27d, emissiveIntensity: 0.1 }),
    beacon: new THREE.MeshStandardMaterial({ color: 0xc81e1e, emissive: 0xff2a1a, emissiveIntensity: 0 }),
    ground: new THREE.MeshStandardMaterial({ vertexColors: true, map: grain, roughness: 0.96, polygonOffset: true, polygonOffsetFactor: -1 }),
    fence: new THREE.MeshStandardMaterial({ map: wire, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.3 }),
    track: new THREE.MeshStandardMaterial({ map: track, roughness: 0.92 }),
    faces: new THREE.MeshStandardMaterial({ map: faceAtlas(), roughness: 0.65 }),
  };
  dustWithSnow(mats.body);
  dustWithSnow(mats.ground);
  dustWithSnow(mats.track);
  return mats;
}

// ---------------------------------------------------------------------------------------------
// Sign faces: one atlas for both summits
// ---------------------------------------------------------------------------------------------
export type Face = 'skrzyczne' | 'zarSign' | 'kocierzSign' | 'kocierzGate' | 'zarFront' | 'kiczera' | 'przelKocierska' | 'zarnowka' | 'zar' | 'potrojna' | 'targanice' | 'map';
const ATLAS = 1024;
/** x, y, w, h in the atlas (px). */
const CELLS: Record<Face, [number, number, number, number]> = {
  skrzyczne: [512, 480, 512, 224],
  zarSign: [0, 0, 512, 224],
  kocierzSign: [512, 0, 512, 224],
  kocierzGate: [0, 232, 512, 96],
  zarFront: [512, 232, 512, 96],
  kiczera: [0, 336, 336, 64],
  przelKocierska: [344, 336, 336, 64],
  zarnowka: [688, 336, 336, 64],
  zar: [0, 408, 336, 64],
  potrojna: [344, 408, 336, 64],
  targanice: [688, 408, 336, 64],
  map: [0, 480, 512, 340],
};

function faceAtlas(): THREE.CanvasTexture {
  return canvasTexture(ATLAS, ATLAS, (c) => {
    c.fillStyle = '#6b4220';
    c.fillRect(0, 0, ATLAS, ATLAS);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const fit = (text: string, x: number, y: number, size: number, max: number, weight = 900): void => {
      let s = size;
      do c.font = `${weight} ${s}px sans-serif`;
      while (c.measureText(text).width > max && --s > 8);
      c.fillText(text, x, y);
    };
    // Varnished timber boards, as at Przełęcz Przegibek
    const board = (f: Face, lines: Array<[string, number, number]>): void => {
      const [x, y, w, h] = CELLS[f];
      c.save();
      c.beginPath();
      c.rect(x, y, w, h);
      c.clip();
      const g = c.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, '#8a5a2b');
      g.addColorStop(1, '#6b4220');
      c.fillStyle = g;
      c.fillRect(x, y, w, h);
      c.strokeStyle = 'rgba(40, 22, 8, 0.35)';
      c.lineWidth = 2;
      for (let py = y + 18; py < y + h; py += 26) {
        c.beginPath();
        c.moveTo(x, py);
        c.bezierCurveTo(x + w / 3, py - 4, x + (w * 2) / 3, py + 5, x + w, py);
        c.stroke();
      }
      c.strokeStyle = '#3b2412';
      c.lineWidth = 10;
      c.strokeRect(x + 5, y + 5, w - 10, h - 10);
      c.fillStyle = '#fdf6e3';
      for (const [text, dy, size] of lines) fit(text, x + w / 2, y + dy, size, w - 44, size > 36 ? 900 : 700);
      c.restore();
    };
    board('skrzyczne', [['SKRZYCZNE', 85, 68], ['1257 m n.p.m.', 165, 37]]);
    board('zarSign', [['GÓRA ŻAR', 88, 76], ['761 m n.p.m.', 168, 36]]);
    board('kocierzSign', [['PRZEŁĘCZ', 62, 46], ['KOCIERSKA', 116, 46], ['718 m n.p.m.', 176, 34]]);
    board('kocierzGate', [['KOCIERZ', 50, 58]]);
    const [fx, fy, fw, fh] = CELLS.zarFront;
    c.fillStyle = '#f4f5f3';
    c.fillRect(fx, fy, fw, fh);
    c.fillStyle = '#1f4e9c';
    fit('GÓRA ŻAR', fx + fw / 2, fy + fh / 2 + 3, 70, fw - 40);
    // Trail arrows: yellow board, white-colour-white mark
    const arrow = (f: Face, colour: string, text: string): void => {
      const [x, y, w, h] = CELLS[f];
      c.fillStyle = '#facc15';
      c.fillRect(x, y, w, h);
      c.fillStyle = '#ffffff';
      c.fillRect(x + 10, y + 12, 40, 40);
      c.fillStyle = colour;
      c.fillRect(x + 10, y + 25, 40, 14);
      c.fillStyle = '#111827';
      fit(text, x + 60 + (w - 70) / 2, y + h / 2 + 1, 27, w - 76, 700);
    };
    arrow('kiczera', '#dc2626', 'Kiczera');
    arrow('przelKocierska', '#dc2626', 'Przeł. Kocierska');
    arrow('zarnowka', '#dc2626', 'Żarnówka Mała');
    arrow('zar', '#dc2626', 'Żar');
    arrow('potrojna', '#dc2626', 'Potrójna');
    arrow('targanice', '#111111', 'Targanice');
    // A trail map board: green relief, blue lake, coloured trails
    const [mx, my, mw, mh] = CELLS.map;
    c.save();
    c.beginPath();
    c.rect(mx, my, mw, mh);
    c.clip();
    c.fillStyle = '#b9d39a';
    c.fillRect(mx, my, mw, mh);
    const rnd = seeded(5);
    for (let i = 0; i < 26; i++) {
      c.fillStyle = `rgba(${Math.round(70 + rnd() * 60)},${Math.round(120 + rnd() * 50)},70,0.28)`;
      c.beginPath();
      c.ellipse(mx + rnd() * mw, my + rnd() * mh, 30 + rnd() * 80, 16 + rnd() * 40, rnd() * 3, 0, 7);
      c.fill();
    }
    c.strokeStyle = '#4f9ed0';
    c.lineWidth = 22;
    c.beginPath();
    c.moveTo(mx + 40, my + mh);
    c.bezierCurveTo(mx + 90, my + 200, mx + 20, my + 140, mx + 80, my);
    c.stroke();
    for (const [colour, k] of [['#dc2626', 0.2], ['#16a34a', 0.45], ['#2563eb', 0.65], ['#111111', 0.8]] as const) {
      c.strokeStyle = colour;
      c.lineWidth = 5;
      c.beginPath();
      c.moveTo(mx + 90, my + mh * k);
      c.bezierCurveTo(mx + 220, my + mh * (1 - k), mx + 320, my + mh * k * 0.5, mx + mw, my + mh * (0.9 - k * 0.6));
      c.stroke();
    }
    c.strokeStyle = '#3b2412';
    c.lineWidth = 14;
    c.strokeRect(mx, my, mw, mh);
    c.restore();
  });
}

// ---------------------------------------------------------------------------------------------
// Merged parts
// ---------------------------------------------------------------------------------------------
class Batch {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly col: number[] = [];
  readonly uv: number[] = [];

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return g;
  }
}

/** Which mesh a solid part goes into. */
export type Lit = 'body' | 'window' | 'bulb' | 'beacon';
export type V3 = [number, number, number];

const COLOURS = new Map<number, THREE.Color>();
function colour(hex: number): THREE.Color {
  let c = COLOURS.get(hex);
  if (!c) COLOURS.set(hex, (c = new THREE.Color(hex)));
  return c;
}

const vA = new THREE.Vector3();
const vB = new THREE.Vector3();
const vN = new THREE.Vector3();
const part = new THREE.Matrix4();
const partRot = new THREE.Euler();
const partQ = new THREE.Quaternion();
const ONE = new THREE.Vector3(1, 1, 1);

export const WOOD = 0x7a4f2a;
export const DARK_WOOD = 0x4a2f18;
const DARK_PANE = 0x2a3b4c;

/** Everything one area puts into the world. Parts are placed in the frame set by at(). */
export class Parts {
  readonly batches: Record<keyof SummitMaterials, Batch> = {
    body: new Batch(), window: new Batch(), bulb: new Batch(), beacon: new Batch(),
    ground: new Batch(), fence: new Batch(), track: new Batch(), faces: new Batch(),
  };
  readonly colliders: ColliderBox[] = [];
  readonly strips: RaisedStripArgs[] = [];
  readonly lamps: THREE.Vector3[] = [];
  /** Meshes with a material of their own (water). */
  readonly extra: THREE.Object3D[] = [];
  private readonly frame = new THREE.Matrix4();
  private panes = 0;

  /** Sets the frame: origin (x, y, z), local +Z towards heading `yaw` (0 = +Z, as rotation.y). */
  at(x: number, y: number, z: number, yaw = 0, pitch = 0): this {
    partQ.setFromEuler(partRot.set(pitch, yaw, 0, 'YXZ'));
    this.frame.compose(vA.set(x, y, z), partQ, ONE);
    return this;
  }

  /** A quad a-b-c-d, counter-clockwise from outside, in the frame. */
  quad(a: V3, b: V3, c: V3, d: V3, hex: number, kind: Lit = 'body'): this {
    this.tri(a, b, c, hex, kind);
    return this.tri(a, c, d, hex, kind);
  }

  tri(a: V3, b: V3, c: V3, hex: number, kind: Lit = 'body'): this {
    const out = this.batches[kind];
    vA.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    vB.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    vN.crossVectors(vA, vB);
    if (vN.lengthSq() < 1e-12) return this;
    vN.transformDirection(this.frame);
    const col = colour(hex);
    for (const p of [a, b, c]) {
      vA.set(p[0], p[1], p[2]).applyMatrix4(this.frame);
      out.pos.push(vA.x, vA.y, vA.z);
      out.nor.push(vN.x, vN.y, vN.z);
      if (kind === 'body') out.col.push(col.r, col.g, col.b);
    }
    return this;
  }

  /** A whole geometry at (x, y, z) turned by (rx, ry, rz) in the frame. */
  geo(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, kind: Lit = 'body', rx = 0, ry = 0, rz = 0): this {
    // Behind about half the windows nobody has a light on
    if (kind === 'window' && (this.panes++ * 7919) % 11 > 4) return this.geo(g, x, y, z, DARK_PANE, 'body', rx, ry, rz);
    const out = this.batches[kind];
    partQ.setFromEuler(partRot.set(rx, ry, rz, 'XYZ'));
    part.compose(vA.set(x, y, z), partQ, ONE).premultiply(this.frame);
    const src = g.index ? g.toNonIndexed() : g;
    const p = src.getAttribute('position');
    const n = src.getAttribute('normal');
    const col = colour(hex);
    for (let i = 0; i < p.count; i++) {
      vA.fromBufferAttribute(p, i).applyMatrix4(part);
      vN.fromBufferAttribute(n, i).transformDirection(part);
      out.pos.push(vA.x, vA.y, vA.z);
      out.nor.push(vN.x, vN.y, vN.z);
      if (kind === 'body') out.col.push(col.r, col.g, col.b);
    }
    return this;
  }

  /** A box `w` x `h` x `d` centred at (x, y, z). */
  box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, kind: Lit = 'body', rx = 0, ry = 0, rz = 0): this {
    return this.geo(new THREE.BoxGeometry(w, h, d), x, y, z, hex, kind, rx, ry, rz);
  }

  /** An upright cylinder standing on y. */
  pole(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 7, rTop = r, kind: Lit = 'body'): this {
    return this.geo(new THREE.CylinderGeometry(rTop, r, h, seg), x, y + h / 2, z, hex, kind);
  }

  /** A thin bar from a to b (frame coordinates). */
  bar(a: V3, b: V3, w: number, hex: number, kind: Lit = 'body'): this {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const g = new THREE.BoxGeometry(w, w, Math.hypot(dx, dy, dz));
    g.rotateX(-Math.atan2(dy, Math.hypot(dx, dz)));
    g.rotateY(Math.atan2(dx, dz));
    return this.geo(g, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, hex, kind);
  }

  /** A sign face `w` x `h` facing local +Z, centred at (x, y, z) and turned `ry`. */
  face(f: Face, w: number, h: number, x: number, y: number, z: number, ry = 0): this {
    const out = this.batches.faces;
    const [u, v, cw, ch] = CELLS[f];
    const u0 = u / ATLAS;
    const u1 = (u + cw) / ATLAS;
    const v1 = 1 - v / ATLAS;
    const v0 = 1 - (v + ch) / ATLAS;
    partQ.setFromEuler(partRot.set(0, ry, 0, 'XYZ'));
    part.compose(vA.set(x, y, z), partQ, ONE).premultiply(this.frame);
    vN.set(0, 0, 1).transformDirection(part);
    for (const [px, py, tu, tv] of [[-1, -1, u0, v0], [1, -1, u1, v0], [1, 1, u1, v1], [-1, -1, u0, v0], [1, 1, u1, v1], [-1, 1, u0, v1]]) {
      vA.set((px * w) / 2, (py * h) / 2, 0).applyMatrix4(part);
      out.pos.push(vA.x, vA.y, vA.z);
      out.nor.push(vN.x, vN.y, vN.z);
      out.uv.push(tu, tv);
    }
    return this;
  }

  /** World position of a frame point. */
  world(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).applyMatrix4(this.frame);
  }

  // --- ground ------------------------------------------------------------------------------
  private groundTri(a: Pt, b: Pt, c: Pt, lift: number, hex: number): void {
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(cross) < 1e-6) return;
    // Wound to face up
    const order: Pt[] = cross > 0 ? [a, c, b] : [a, b, c];
    const out = this.batches.ground;
    const col = colour(hex);
    for (const [x, z] of order) {
      const n = getTerrainNormal(x, z);
      out.pos.push(x, getTerrainHeight(x, z) + lift, z);
      out.nor.push(n.nx, n.ny, n.nz);
      out.col.push(col.r, col.g, col.b);
      out.uv.push(x / 3.2, z / 3.2);
    }
  }

  /** Paving over `poly` (world), `lift` m above the ground, cut along the terrain's triangles. */
  *paving(poly: ReadonlyArray<Pt>, hex: number, lift = 0.035): JobStep {
    for (const tri of terrainTriangles(boundsOf(poly))) {
      if (tri === null) {
        yield;
        continue;
      }
      const cut = clipToTriangle(poly, tri);
      if (cut.length < 3) continue;
      if (cut.length === 3) this.groundTri(cut[0], cut[1], cut[2], lift, hex);
      else {
        const v2 = cut.map(([x, z]) => new THREE.Vector2(x, z));
        for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(v2, [])) this.groundTri(cut[i], cut[j], cut[k], lift, hex);
      }
    }
  }

  /** Paving between the levels of a distance field: band i covers edges[i]..edges[i + 1]. */
  *bands(box: Bounds, field: (x: number, z: number) => number, edges: readonly number[], colours: readonly number[], lift = 0.05): JobStep {
    for (const tri of terrainTriangles(box)) {
      if (tri === null) {
        yield;
        continue;
      }
      const d = tri.map(([x, z]) => field(x, z));
      const lo = Math.min(...d);
      const hi = Math.max(...d);
      if (hi <= edges[0] || lo >= edges[edges.length - 1]) continue;
      for (let i = 0; i < colours.length; i++) {
        if (hi <= edges[i] || lo >= edges[i + 1]) continue;
        let p: V3[] = tri.map((q, k): V3 => [q[0], q[1], d[k]]);
        p = clipLevel(p, edges[i], 1);
        p = clipLevel(p, edges[i + 1], -1);
        for (let k = 1; k + 1 < p.length; k++) this.groundTri([p[0][0], p[0][1]], [p[k][0], p[k][1]], [p[k + 1][0], p[k + 1][1]], lift, colours[i]);
      }
    }
  }

  // --- solids ------------------------------------------------------------------------------
  solid(x: number, z: number, half: number, label: string, topY?: number): this {
    this.colliders.push({ minX: x - half, maxX: x + half, minZ: z - half, maxZ: z + half, label, topY });
    return this;
  }

  /** Solid boxes filling `poly` (world), in rows of `row` m. */
  solidPolygon(poly: ReadonlyArray<Pt>, label: string, topY?: number, row = 1.5): this {
    const b = boundsOf(poly);
    const rows = Math.max(1, Math.ceil((b.maxZ - b.minZ) / row));
    const h = (b.maxZ - b.minZ) / rows;
    for (let r = 0; r < rows; r++) {
      const z = b.minZ + (r + 0.5) * h;
      const xs: number[] = [];
      for (let i = 0; i < poly.length; i++) {
        const [ax, az] = poly[i];
        const [bx, bz] = poly[(i + 1) % poly.length];
        if (az > z !== bz > z) xs.push(ax + ((z - az) * (bx - ax)) / (bz - az));
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) this.colliders.push({ minX: xs[i], maxX: xs[i + 1], minZ: z - h / 2, maxZ: z + h / 2, label, topY });
    }
    return this;
  }

  /** World corners of a rectangle of the frame. */
  rect(x0: number, x1: number, z0: number, z1: number): Pt[] {
    return ([[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as Pt[]).map(([x, z]): Pt => {
      const p = this.world(x, 0, z);
      return [p.x, p.z];
    });
  }

  /** A solid wall along a segment (world), in boxes no wider across than needed. */
  solidLine(a: Pt, b: Pt, label: string, half = 0.15): this {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const n = Math.max(1, Math.ceil(Math.min(Math.abs(dx), Math.abs(dz)) / 0.5));
    for (let i = 0; i < n; i++) {
      const x0 = a[0] + (dx * i) / n;
      const x1 = a[0] + (dx * (i + 1)) / n;
      const z0 = a[1] + (dz * i) / n;
      const z1 = a[1] + (dz * (i + 1)) / n;
      this.colliders.push({ minX: Math.min(x0, x1) - half, maxX: Math.max(x0, x1) + half, minZ: Math.min(z0, z1) - half, maxZ: Math.max(z0, z1) + half, label });
    }
    return this;
  }

  /** Wire mesh fence along `line` (world), `skip` leaves a gap (roads, gates). */
  *wireFence(line: ReadonlyArray<Pt>, height: number, skip: (x: number, z: number) => boolean = () => false): JobStep {
    const out = this.batches.fence;
    const STEP = 3;
    for (let i = 0; i + 1 < line.length; i++) {
      const [ax, az] = line[i];
      const [bx, bz] = line[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      const n = Math.max(1, Math.round(len / STEP));
      for (let k = 0; k < n; k++) {
        const p: Pt = [ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n];
        const q: Pt = [ax + ((bx - ax) * (k + 1)) / n, az + ((bz - az) * (k + 1)) / n];
        if (skip((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)) continue;
        const yp = getTerrainHeight(p[0], p[1]);
        const yq = getTerrainHeight(q[0], q[1]);
        this.at(p[0], yp, p[1]).box(0.07, height + 0.5, 0.07, 0, height / 2 - 0.2, 0, 0x5f7d6a);
        const nx = -(q[1] - p[1]) / (len / n);
        const nz = (q[0] - p[0]) / (len / n);
        const u = len / n / 0.5;
        const v = height / 0.5;
        const corners: Array<[Pt, number, number, number]> = [[p, yp, 0, 0], [q, yq, u, 0], [q, yq + height, u, v], [p, yp, 0, 0], [q, yq + height, u, v], [p, yp + height, 0, v]];
        for (const [pt, y, uu, vv] of corners) {
          out.pos.push(pt[0], y, pt[1]);
          out.nor.push(nx, 0, nz);
          out.uv.push(uu, vv);
        }
        this.solidLine(p, q, 'Ogrodzenie', 0.12);
        if (k % 12 === 11) yield;
      }
      yield;
    }
  }

  // --- small furniture ---------------------------------------------------------------------
  bench(x: number, z: number, yaw: number): this {
    this.at(x, getTerrainHeight(x, z), z, yaw);
    this.box(1.8, 0.08, 0.45, 0, 0.45, 0, WOOD).box(1.8, 0.4, 0.06, 0, 0.75, -0.22, WOOD);
    for (const lx of [-0.75, 0.75]) this.box(0.08, 0.6, 0.4, lx, 0.15, 0, DARK_WOOD);
    return this.solid(x, z, 0.75, 'Ławka');
  }

  picnicTable(x: number, z: number, yaw: number): this {
    this.at(x, getTerrainHeight(x, z), z, yaw);
    this.box(1.9, 0.07, 0.8, 0, 0.74, 0, WOOD);
    for (const s of [-1, 1]) {
      this.box(1.9, 0.06, 0.3, 0, 0.44, s * 0.72, WOOD).box(0.09, 0.09, 1.6, s * 0.7, 0.38, 0, DARK_WOOD);
      for (const t of [-1, 1]) this.bar([s * 0.7, -0.12, t * 0.75], [s * 0.7, 0.71, t * 0.22], 0.09, DARK_WOOD);
    }
    return this.solid(x, z, 0.85, 'Stół');
  }

  /** A 4.6 m park lamp; its light joins the street lamps' pool. */
  lamp(x: number, z: number): this {
    const y = getTerrainHeight(x, z);
    this.at(x, y, z).pole(0.07, 4.8, 0, -0.3, 0, 0x30363d, 7, 0.05).box(0.42, 0.06, 0.42, 0, 4.82, 0, 0x30363d);
    this.box(0.26, 0.26, 0.26, 0, 4.64, 0, 0xffffff, 'bulb');
    this.lamps.push(new THREE.Vector3(x, y + 4.5, z));
    return this.solid(x, z, 0.16, 'Latarnia');
  }

  /** Trail signpost: a steel pole with arrows along world headings (rotation.y of their +X). */
  signpost(x: number, z: number, arrows: ReadonlyArray<[Face, number]>): this {
    const y = getTerrainHeight(x, z);
    this.at(x, y, z).pole(0.06, 3.2, 0, -0.2, 0, 0x9ca3af, 8);
    arrows.forEach(([f, angle], i) => {
      this.at(x, y + 2.75 - i * 0.36, z, angle);
      this.box(1.5, 0.3, 0.04, 0.78, 0, 0, WOOD).face(f, 1.5, 0.29, 0.78, 0, 0.024).face(f, 1.5, 0.29, 0.78, 0, -0.024, Math.PI);
    });
    return this.solid(x, z, 0.3, 'Drogowskaz');
  }

  /** Timber board on two posts under a small roof, its face towards `yaw`. */
  boardSign(f: Face, x: number, z: number, yaw: number, w = 3.2, h = 1.4, label = 'Tablica'): this {
    this.at(x, getTerrainHeight(x, z), z, yaw);
    for (const s of [-1, 1]) this.box(0.2, 3.6, 0.2, s * (w / 2 - 0.25), 1.4, 0, DARK_WOOD);
    this.box(w, h, 0.1, 0, 3.05 - h / 2, 0.12, WOOD).face(f, w - 0.04, h - 0.04, 0, 3.05 - h / 2, 0.18).box(w + 0.4, 0.12, 0.6, 0, 3.2, 0.05, DARK_WOOD);
    const a = this.world(-w / 2, 0, 0);
    const b = this.world(w / 2, 0, 0);
    return this.solidLine([a.x, a.z], [b.x, b.z], label, 0.25);
  }

  /**
   * Where the game's road ends: the paved turnaround and the timber barrier across its far side,
   * as at Przełęcz Przegibek. `from`: the route's point before the pad; `skip` leaves posts out.
   */
  *roadEnd(pad: { x: number; z: number; radius: number }, from: Pt, skip: (x: number, z: number) => boolean = () => false): JobStep {
    const fl = Math.hypot(pad.x - from[0], pad.z - from[1]) || 1;
    const fx = (pad.x - from[0]) / fl;
    const fz = (pad.z - from[1]) / fl;
    const disc: Pt[] = [];
    for (let k = 0; k < 48; k++) disc.push([pad.x + Math.cos((k / 24) * Math.PI) * (pad.radius - 0.4), pad.z + Math.sin((k / 24) * Math.PI) * (pad.radius - 0.4)]);
    yield* this.paving(disc, 0x6a6d72, ROAD_SURFACE_LIFT.main + 0.01);
    const count = 9;
    const r = pad.radius + 0.8;
    let prev: THREE.Vector3 | null = null;
    for (let k = 0; k < count; k++) {
      const a = -1 + (2 * k) / (count - 1);
      const x = pad.x + (fx * Math.cos(a) - fz * Math.sin(a)) * r;
      const z = pad.z + (fz * Math.cos(a) + fx * Math.sin(a)) * r;
      if (skip(x, z)) {
        prev = null;
        continue;
      }
      const y = getTerrainHeight(x, z);
      this.at(0, 0, 0).pole(0.13, 1.5, x, y - 0.4, z, DARK_WOOD, 7, 0.11);
      const cur = new THREE.Vector3(x, y + 0.85, z);
      if (prev) {
        this.bar([prev.x, prev.y, prev.z], [cur.x, cur.y, cur.z], 0.13, WOOD);
        this.bar([prev.x, prev.y - 0.4, prev.z], [cur.x, cur.y - 0.4, cur.z], 0.1, WOOD);
        this.solidLine([prev.x, prev.z], [cur.x, cur.z], 'Barierka', 0.3);
      } else this.solid(x, z, 0.35, 'Barierka');
      prev = cur;
    }
    yield;
  }
}

// ---------------------------------------------------------------------------------------------
// Cutting along the terrain's triangles
// ---------------------------------------------------------------------------------------------
export interface Bounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export function boundsOf(poly: ReadonlyArray<Pt>, pad = 0): Bounds {
  const b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const [x, z] of poly) {
    b.minX = Math.min(b.minX, x - pad);
    b.maxX = Math.max(b.maxX, x + pad);
    b.minZ = Math.min(b.minZ, z - pad);
    b.maxZ = Math.max(b.maxZ, z + pad);
  }
  return b;
}

/** The terrain mesh's cell (m): TERRAIN_SIZE / TERRAIN_SEGMENTS, the same in the core and outside. */
const T_CELL = 5;

/** The terrain's triangles over `b`, with a null after each row (time to yield). */
function* terrainTriangles(b: Bounds): Generator<[Pt, Pt, Pt] | null> {
  for (let iz = Math.floor(b.minZ / T_CELL); iz * T_CELL < b.maxZ; iz++) {
    const z0 = iz * T_CELL;
    const z1 = z0 + T_CELL;
    for (let ix = Math.floor(b.minX / T_CELL); ix * T_CELL < b.maxX; ix++) {
      const x0 = ix * T_CELL;
      const x1 = x0 + T_CELL;
      yield [[x0, z0], [x1, z0], [x0, z1]];
      yield [[x1, z0], [x1, z1], [x0, z1]];
    }
    yield null;
  }
}

/** Sutherland-Hodgman: `poly` cut to the convex triangle `tri`. */
function clipToTriangle(poly: ReadonlyArray<Pt>, tri: readonly [Pt, Pt, Pt]): Pt[] {
  let out: Pt[] = poly.slice();
  const area = (tri[1][0] - tri[0][0]) * (tri[2][1] - tri[0][1]) - (tri[1][1] - tri[0][1]) * (tri[2][0] - tri[0][0]);
  const sign = area >= 0 ? 1 : -1;
  for (let e = 0; e < 3; e++) {
    const [ax, az] = tri[e];
    const [bx, bz] = tri[(e + 1) % 3];
    const side = (p: Pt): number => sign * ((bx - ax) * (p[1] - az) - (bz - az) * (p[0] - ax));
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const p = src[i];
      const q = src[(i + 1) % src.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    if (out.length < 3) return [];
  }
  // Points that fell together
  return out.filter((p, i) => {
    const q = out[(i + 1) % out.length];
    return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) > 1e-5;
  });
}

/** Cuts a convex polygon with a value at each corner to value >= level (dir 1) or <= level (dir -1). */
function clipLevel(p: V3[], level: number, dir: 1 | -1): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    const sa = (a[2] - level) * dir;
    const sb = (b[2] - level) * dir;
    if (sa >= 0) out.push(a);
    if ((sa > 0 && sb < 0) || (sa < 0 && sb > 0)) {
      const t = sa / (sa - sb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, level]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Areas: built when the mover comes near, hidden past the far plane
// ---------------------------------------------------------------------------------------------
export interface SummitArea {
  id: string;
  box: Bounds;
  build: (p: Parts) => JobStep;
}

/** An area is built when the mover is this near (m): past the camera's far plane (1100 m). */
const BUILD_RANGE = 1500;
/** Drawn up to here from the view (m). */
export const DRAW_RANGE = 1100;

export const rectDist = (b: Bounds, x: number, z: number): number => Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));

interface AreaState {
  area: SummitArea;
  group: THREE.Group | null;
  colliders: ColliderBox[];
  queued: boolean;
}

export class SummitScenery {
  readonly group = new THREE.Group();
  private readonly states: AreaState[];

  constructor(private readonly scheduler: StreamScheduler, areas: readonly SummitArea[]) {
    this.states = areas.map((area) => ({ area, group: null, colliders: [], queued: false }));
    this.group.name = 'summit-scenery';
  }

  /** Meshes, triangles and colliders of every area built so far (debug read-out). */
  stats(): Record<string, { meshes: number; triangles: number; colliders: number; visible: boolean }> {
    const out: Record<string, { meshes: number; triangles: number; colliders: number; visible: boolean }> = {};
    for (const s of this.states) {
      if (!s.group) continue;
      let meshes = 0;
      let triangles = 0;
      s.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        meshes++;
        triangles += (m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3;
      });
      out[s.area.id] = { meshes, triangles, colliders: s.colliders.length, visible: s.group.visible };
    }
    return out;
  }

  update(x: number, z: number, viewX: number, viewZ: number): void {
    for (const s of this.states) {
      if (s.group) {
        s.group.visible = FEATURES.summits && rectDist(s.area.box, viewX, viewZ) < DRAW_RANGE;
      } else if (!s.queued && rectDist(s.area.box, x, z) < BUILD_RANGE) {
        s.queued = true;
        this.scheduler.add({
          id: `summit:${s.area.id}`,
          kind: 'summit',
          event: 'scenery',
          ...s.area.box,
          solid: true,
          rank: 2,
          start: () => this.build(s),
          cancel: () => {
            s.queued = false;
          },
        });
      }
    }
  }

  private *build(s: AreaState): JobStep {
    const parts = new Parts();
    yield* s.area.build(parts);
    const m = summitMaterials();
    const group = new THREE.Group();
    group.name = s.area.id;
    for (const key of Object.keys(parts.batches) as Array<keyof SummitMaterials>) {
      const b = parts.batches[key];
      if (!b.pos.length) continue;
      const mesh = new THREE.Mesh(b.geometry(), m[key]);
      mesh.name = key;
      mesh.castShadow = key === 'body' || key === 'track';
      mesh.receiveShadow = true;
      group.add(mesh);
      yield;
    }
    for (const o of parts.extra) group.add(o);
    warmTextures(group);
    freezeStatic(group);
    s.group = group;
    s.colliders = parts.colliders;
    this.group.add(group);
    // Its lamps and raised strips join the street furniture's (lamp light pool, movers' heights)
    const live: FurnitureBuild = {
      owner: `summit:${s.area.id}`, group, colliders: [], strips: parts.strips, lamps: parts.lamps,
      busStops: [], crossings: [], bumps: [], barriers: [], breakables: [], disposables: [], live: false,
      stats: { pavementM: 0, lamps: parts.lamps.length, crossings: 0, busStops: 0, townSigns: 0, delineators: 0, guardrailM: 0, bumps: 0 },
    };
    goLiveFurniture(live);
  }

  collect(x: number, z: number, pad: number, out: ColliderBox[]): void {
    for (const s of this.states) {
      if (!s.group || rectDist(s.area.box, x, z) > pad) continue;
      for (const c of s.colliders) {
        if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) out.push(c);
      }
    }
  }
}

/** Hidden stand-ins, so the start-up shader prewarm compiles the summits' materials before play. */
export function summitStandIns(...others: THREE.Material[]): THREE.Group {
  const g = new THREE.Group();
  g.name = 'summit-prewarm';
  const plain = new THREE.BoxGeometry(0.01, 0.01, 0.01);
  const coloured = plain.clone();
  coloured.setAttribute('color', new THREE.BufferAttribute(new Float32Array(plain.getAttribute('position').count * 3).fill(1), 3));
  for (const [key, m] of Object.entries(summitMaterials())) {
    const mesh = new THREE.Mesh(m.vertexColors ? coloured : plain, m);
    mesh.castShadow = key === 'body' || key === 'track';
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  for (const m of others) {
    const mesh = new THREE.Mesh(plain, m);
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  g.visible = false;
  return g;
}
