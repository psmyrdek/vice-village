import * as THREE from 'three';
import { warmTextures } from './textureWarm';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CHUNK_SIZE, ColliderBox, getRailBedHeight, getTerrainHeight } from './mapData';
import {
  BOOM_UP,
  BALLAST_H,
  BALLAST_HALF_W,
  BALLAST_TOP_W,
  CONTACT_WIRE_H,
  CROSSING_PANEL_TOP,
  CrossingVisual,
  RAIL_CROSSINGS,
  RAIL_HALF_GAUGE,
  RAIL_PATH,
  RAIL_STOPS,
  RAIL_TOP,
  RailCrossing,
  RailStop,
  barrierLayout,
  crossingBoomAngles,
  crossingDropAt,
  crossingVisuals,
  inCrossingPanel,
  railPointAt,
  railTangentAt,
} from './railLine';
import { freezeStatic, unfreeze } from './sceneGraph';
import type { JobStep, StreamScheduler } from './StreamScheduler';
import { hitchEvent } from '../debug/hitches';

/**
 * Railway line 139 across the whole map, built the same everywhere: ballast on a level bed with
 * its embankment skirt down to the ground, concrete sleepers, twin rails, the 3 kV overhead line
 * (masts, cantilevers, messenger and contact wire with droppers), level crossings (road panel,
 * St Andrew's crosses, signals, barriers by category) and the halts' platforms.
 *
 * Streamed per 800 m cell (the chunk grid) as sliced StreamScheduler jobs, like the terrain tiles
 * and chunks: cells within RAIL_LOAD chunks of the mover are built nearest first, cells beyond
 * RAIL_UNLOAD are dropped. The track is drawn far further than the chunks' content (it is a few
 * draw calls a cell) so a train is never seen running on bare ground. The crossings' state lives
 * in LevelCrossingTrain (it runs whether or not a crossing is built); a mounted crossing only lends
 * it its booms and lamps (crossingVisuals).
 */

const SAMPLE_STEP = 3.0;
const SLEEPER_SPACING = 0.6; // PS-94 concrete sleepers, 1667 a km
const MAST_SPAN = 55;
const MAST_OFFSET = 3.3; // from the track centre
const RAIL_LOAD = 2;
const RAIL_UNLOAD = 3;

// ---------------------------------------------------------------------------------------------
// Shared materials (one set for every cell; the prewarm stand-ins compile them at boot)
// ---------------------------------------------------------------------------------------------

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
    ctx.fillRect(rand() * S, rand() * S, 1.5 + rand() * 3.5, 1.5 + rand() * 3.5);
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
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 34;
  ctx.font = `800 ${size}px sans-serif`;
  while (ctx.measureText(title).width > 470 && size > 18) {
    size -= 2;
    ctx.font = `800 ${size}px sans-serif`;
  }
  ctx.fillText(title, 256, 66);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface RailMaterials {
  ballastTex: THREE.CanvasTexture;
  ballast: THREE.MeshStandardMaterial;
  rail: THREE.MeshStandardMaterial;
  sleeper: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  wire: THREE.MeshStandardMaterial;
  painted: THREE.MeshStandardMaterial;
  panel: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
}
let mats: RailMaterials | null = null;
function materials(): RailMaterials {
  if (mats) return mats;
  const ballastTex = createBallastTexture();
  mats = {
    ballastTex,
    ballast: new THREE.MeshStandardMaterial({
      map: ballastTex,
      vertexColors: true, // the embankment skirt fades to earth and grass
      roughness: 0.96,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
    // Rust-brown web and foot, polished running surface (vertex colours)
    rail: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.7, roughness: 0.38 }),
    sleeper: new THREE.MeshStandardMaterial({ color: 0x7d7973, roughness: 0.92 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x8a9198, metalness: 0.55, roughness: 0.5 }),
    wire: new THREE.MeshStandardMaterial({ color: 0x3a3430, metalness: 0.6, roughness: 0.45, side: THREE.DoubleSide }),
    painted: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.05 }),
    // Crossing panels: drawn over the road's asphalt they lie on (that has its own offset)
    panel: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x93c5fd, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.55 }),
  };
  for (const [k, m] of Object.entries(mats)) if (m instanceof THREE.Material) m.name = `rail-${k}`;
  return mats;
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

const tmpColor = new THREE.Color();
/** A box with a flat vertex colour, placed by `m` (for merging into one painted mesh). */
function paintedBox(w: number, h: number, d: number, color: number, m: THREE.Matrix4): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.applyMatrix4(m);
  tmpColor.setHex(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = tmpColor.r;
    col[i * 3 + 1] = tmpColor.g;
    col[i * 3 + 2] = tmpColor.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  return g;
}
function paintedCylinder(rt: number, rb: number, h: number, seg: number, color: number, m: THREE.Matrix4): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.applyMatrix4(m);
  tmpColor.setHex(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([tmpColor.r, tmpColor.g, tmpColor.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  return g;
}
const M = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(1, 1, 1));

/** One sample of the track: centre, unit tangent, level bed (m) and the sink at a crossing. */
interface TrackSample {
  s: number;
  x: number;
  z: number;
  tx: number;
  tz: number;
  /** Bed under the ballast, level across the track (never under the ground at either shoulder). */
  bed: number;
  /** How far the track is sunk here to lie flush with a crossing's panel. */
  drop: number;
}

function sampleTrack(s: number): TrackSample {
  const [x, z] = railPointAt(s);
  const [tx, tz] = railTangentAt(s);
  const nx = -tz;
  const nz = tx;
  const centre = getRailBedHeight(x, z);
  // Level across the track: as high as the ground at either shoulder, so the ballast never
  // disappears into a side slope; the low side gets an embankment skirt
  const onBridge = Math.abs(centre - getTerrainHeight(x, z)) > 0.01;
  const bed = onBridge
    ? centre
    : Math.max(
        centre,
        getRailBedHeight(x + nx * BALLAST_TOP_W, z + nz * BALLAST_TOP_W),
        getRailBedHeight(x - nx * BALLAST_TOP_W, z - nz * BALLAST_TOP_W)
      );
  const drop = crossingDropAt(s, bed, getTerrainHeight(x, z));
  return { s, x, z, tx, tz, bed, drop };
}

/** Ballast ribbon: skirt foot, toe, shoulder | shoulder, toe, skirt foot (6 profile points). */
function buildBallastGeometry(samples: TrackSample[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const ballastTone = [1, 1, 1];
  const earthTone = [0.62, 0.6, 0.48];
  for (let i = 0; i < samples.length; i++) {
    const sm = samples[i];
    const nx = -sm.tz;
    const nz = sm.tx;
    const top = sm.bed - sm.drop + BALLAST_H;
    const toeY = sm.bed - sm.drop - 0.04;
    const row: Array<{ off: number; y: number; u: number; tone: number[] }> = [];
    for (const side of [-1, 1]) {
      const toeX = sm.x + nx * BALLAST_HALF_W * side;
      const toeZ = sm.z + nz * BALLAST_HALF_W * side;
      const ground = getTerrainHeight(toeX, toeZ);
      // Embankment at 1:1.5 down to the ground where the bed stands above it (max 7 m out);
      // where the ground is higher the toe simply meets it (a shallow cutting)
      const fall = Math.max(0, toeY - ground);
      const reach = Math.min(7, fall * 1.5);
      const footX = sm.x + nx * (BALLAST_HALF_W + reach) * side;
      const footZ = sm.z + nz * (BALLAST_HALF_W + reach) * side;
      const footY = reach > 0.05 ? Math.min(toeY, getTerrainHeight(footX, footZ) - 0.05) : toeY;
      const pts = [
        { off: (BALLAST_HALF_W + reach) * side, y: footY, u: side < 0 ? -0.3 : 1.3, tone: earthTone },
        { off: BALLAST_HALF_W * side, y: Math.max(toeY, Math.min(top - 0.02, ground - 0.02)), u: side < 0 ? 0 : 1, tone: ballastTone },
        { off: BALLAST_TOP_W * side, y: top, u: side < 0 ? 0.2 : 0.8, tone: ballastTone },
      ];
      if (side < 0) row.push(...pts);
      else row.push(...pts.reverse());
    }
    for (const p of row) {
      positions.push(sm.x + nx * p.off, p.y, sm.z + nz * p.off);
      uvs.push(p.u, sm.s * 0.25);
      colors.push(p.tone[0], p.tone[1], p.tone[2]);
    }
    if (i > 0) {
      const a = (i - 1) * 6;
      const b = i * 6;
      for (let k = 0; k < 5; k++) indices.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Both rails (head, web and foot as a 6-point profile) of a run of samples, in one geometry. */
function buildRailsGeometry(samples: TrackSample[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  // Profile (lateral offset from the rail's axis, height above the bed): foot, web, head
  const prof: Array<[number, number]> = [
    [-0.075, BALLAST_H + 0.03],
    [-0.035, BALLAST_H + 0.105],
    [-0.036, RAIL_TOP],
    [0.036, RAIL_TOP],
    [0.035, BALLAST_H + 0.105],
    [0.075, BALLAST_H + 0.03],
  ];
  const rust = new THREE.Color(0x5b4535);
  const shine = new THREE.Color(0xc3c7cc);
  let base = 0;
  for (const lat of [-RAIL_HALF_GAUGE, RAIL_HALF_GAUGE]) {
    for (let i = 0; i < samples.length; i++) {
      const sm = samples[i];
      const nx = -sm.tz;
      const nz = sm.tx;
      for (let k = 0; k < prof.length; k++) {
        const [o, h] = prof[k];
        positions.push(sm.x + nx * (lat + o), sm.bed - sm.drop + h, sm.z + nz * (lat + o));
        const c = k === 2 || k === 3 ? shine : rust;
        colors.push(c.r, c.g, c.b);
      }
      if (i > 0) {
        const a = base + (i - 1) * prof.length;
        const b = base + i * prof.length;
        for (let k = 0; k < prof.length - 1; k++) indices.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
      }
    }
    base += samples.length * prof.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** A thin three-sided tube along `pts` (wires), appended to `pos` / `idx`. */
function addTube(pts: THREE.Vector3[], r: number, pos: number[], idx: number[]): void {
  const base = pos.length / 3;
  const dir = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    dir.subVectors(b, a).normalize();
    side.crossVectors(dir, Y);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    up.crossVectors(side, dir).normalize();
    for (let k = 0; k < 3; k++) {
      const ang = (k / 3) * Math.PI * 2 + Math.PI / 2;
      const c = Math.cos(ang) * r;
      const s = Math.sin(ang) * r;
      pos.push(pts[i].x + side.x * c + up.x * s, pts[i].y + side.y * c + up.y * s, pts[i].z + side.z * c + up.z * s);
    }
    if (i > 0) {
      const p = base + (i - 1) * 3;
      const q = base + i * 3;
      for (let k = 0; k < 3; k++) {
        const k1 = (k + 1) % 3;
        idx.push(p + k, p + k1, q + k, p + k1, q + k1, q + k);
      }
    }
  }
}

/** Mast with its cantilever, in the mast's frame: +X points at the track, y = 0 is rail-top level. */
function buildMastGeometry(): THREE.BufferGeometry {
  const steel = 0x8f969c;
  const parts: THREE.BufferGeometry[] = [];
  const wireY = CONTACT_WIRE_H;
  // H-section steel pole, from a concrete foot well below the bed to above the messenger
  parts.push(paintedBox(0.28, 11.6, 0.3, steel, M(0, wireY + 1.75 - 5.8, 0)));
  parts.push(paintedBox(0.62, 0.7, 0.62, 0x9a968f, M(0, -0.8, 0)));
  // Cantilever: upper tie to the messenger, lower tube to the contact wire's register arm,
  // a diagonal strut between them
  const reach = MAST_OFFSET + 0.35;
  parts.push(paintedBox(reach, 0.07, 0.07, steel, M(reach / 2, wireY + 1.3, 0)));
  parts.push(paintedBox(reach, 0.08, 0.08, steel, M(reach / 2, wireY + 0.35, 0)));
  const strutLen = Math.hypot(reach * 0.75, 0.95);
  parts.push(paintedBox(strutLen, 0.06, 0.06, steel, M(reach * 0.375, wireY + 0.82, 0, 0, 0, Math.atan2(0.95, reach * 0.75))));
  // Insulators (brown porcelain) at the pole end of both arms
  parts.push(paintedCylinder(0.07, 0.07, 0.38, 6, 0x6b3a22, M(0.35, wireY + 1.3, 0, 0, 0, Math.PI / 2)));
  parts.push(paintedCylinder(0.07, 0.07, 0.38, 6, 0x6b3a22, M(0.35, wireY + 0.35, 0, 0, 0, Math.PI / 2)));
  // Register arm hanging down to the contact wire
  parts.push(paintedBox(0.05, 0.35, 0.05, steel, M(reach - 0.35, wireY + 0.17, 0)));
  const g = mergeGeometries(parts)!;
  g.userData.shared = true;
  return g;
}
let mastGeo: THREE.BufferGeometry | null = null;
let sleeperGeo: THREE.BufferGeometry | null = null;

// ---------------------------------------------------------------------------------------------
// Crossings and halts
// ---------------------------------------------------------------------------------------------

/** Polish G-3 St Andrew's cross on a striped post, with a B-20 STOP below on a crossing without lights. */
function buildStAndrewsCross(withStop: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paintedCylinder(0.055, 0.065, 3.1, 6, 0x94a3b8, M(0, 1.45, 0)));
  for (const ang of [Math.PI / 5, -Math.PI / 5]) {
    const arm = new THREE.Matrix4().compose(new THREE.Vector3(0, 2.55, 0.08), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), ang), new THREE.Vector3(1, 1, 1));
    parts.push(paintedBox(1.15, 0.16, 0.04, 0xf8fafc, arm));
    for (const sx of [-0.46, 0.46]) parts.push(paintedBox(0.28, 0.165, 0.045, 0xdc2626, arm.clone().multiply(M(sx))));
  }
  for (let i = 0; i < 4; i++) parts.push(paintedCylinder(0.066, 0.066, 0.24, 6, i % 2 === 0 ? 0xdc2626 : 0xf8fafc, M(0, 0.65 + i * 0.24)));
  if (withStop) {
    // Octagon: white rim, red face
    parts.push(paintedCylinder(0.36, 0.36, 0.03, 8, 0xf8fafc, M(0, 1.75, 0.09, Math.PI / 2, 0, Math.PI / 8)));
    parts.push(paintedCylinder(0.32, 0.32, 0.035, 8, 0xc81e1e, M(0, 1.75, 0.1, Math.PI / 2, 0, Math.PI / 8)));
  }
  return mergeGeometries(parts)!;
}

interface BuiltCrossing {
  statics: THREE.Object3D[];
  moving: THREE.Object3D[];
  visual: CrossingVisual;
  colliders: ColliderBox[];
}

/** Road panel, signs, signals and barriers of one crossing (as its category has them). */
function buildCrossing(c: RailCrossing): BuiltCrossing {
  const m = materials();
  const statics: THREE.Object3D[] = [];
  const moving: THREE.Object3D[] = [];
  const colliders: ColliderBox[] = [];
  const visual: CrossingVisual = { booms: [], lampPairs: [] };

  // Concrete crossing panels between and beside the rails, flush with the road (draped)
  {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const nx = -c.railDirZ;
    const nz = c.railDirX;
    const len = c.panelHalf * 2;
    const steps = Math.max(2, Math.ceil(len / 1.5));
    // Strips across the track, each its own colour: concrete outside the rails and between
    // them, black rubber flangeways along each rail (the rail heads show through them)
    const strips: Array<[number, number, number]> = [
      [-1.7, -RAIL_HALF_GAUGE - 0.13, 0x9a968e],
      [-RAIL_HALF_GAUGE - 0.13, -RAIL_HALF_GAUGE + 0.12, 0x2a2a2d],
      [-RAIL_HALF_GAUGE + 0.12, RAIL_HALF_GAUGE - 0.12, 0xa29e96],
      [RAIL_HALF_GAUGE - 0.12, RAIL_HALF_GAUGE + 0.13, 0x2a2a2d],
      [RAIL_HALF_GAUGE + 0.13, 1.7, 0x9a968e],
    ];
    const cc = new THREE.Color();
    for (const [o0, o1, hex] of strips) {
      cc.setHex(hex);
      const base = pos.length / 3;
      for (let i = 0; i <= steps; i++) {
        const a = -c.panelHalf + (len * i) / steps;
        for (const o of [o0, o1]) {
          const x = c.x + c.railDirX * a + nx * o;
          const z = c.z + c.railDirZ * a + nz * o;
          pos.push(x, getTerrainHeight(x, z) + CROSSING_PANEL_TOP, z);
          col.push(cc.r, cc.g, cc.b);
        }
        if (i > 0) {
          const p = base + (i - 1) * 2;
          const q = base + i * 2;
          idx.push(p, p + 1, q, p + 1, q + 1, q);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const panel = new THREE.Mesh(g, m.panel);
    panel.receiveShadow = true;
    panel.name = 'rail-crossing-panel';
    statics.push(panel);
  }

  const dx = c.roadDirX;
  const dz = c.roadDirZ;
  const rx = -dz;
  const rz = dx;
  const lit = c.kind !== 'signs';

  // St Andrew's crosses on the right of each approach (STOP below where there are no lights)
  const crossGeo = buildStAndrewsCross(!lit);
  for (const side of [-1, 1]) {
    const roadOff = c.roadWidth / 2 + 1.8;
    const sx = c.x + dx * 5.6 * side - rx * roadOff * side;
    const sz = c.z + dz * 5.6 * side - rz * roadOff * side;
    const sign = new THREE.Mesh(side < 0 ? crossGeo : crossGeo.clone(), m.painted);
    sign.position.set(sx, getTerrainHeight(sx, sz), sz);
    // Faces the driver approaching from this side
    sign.rotation.y = Math.atan2(dx * side, dz * side);
    sign.castShadow = true;
    statics.push(sign);
    colliders.push({ minX: sx - 0.2, maxX: sx + 0.2, minZ: sz - 0.2, maxZ: sz + 0.2, label: 'G-3' });
  }

  if (!lit) return { statics, moving, visual, colliders };

  // Two red lamps flash alternately; every signal head of the crossing in step
  const lampA = new THREE.MeshStandardMaterial({ color: 0x4a0d0d, emissive: 0xff1010, emissiveIntensity: 0.02 });
  const lampB = lampA.clone();
  lampA.name = 'rail-lamp';
  lampB.name = 'rail-lamp';
  visual.lampPairs.push([lampA, lampB]);
  const lampGeo = new THREE.CylinderGeometry(0.13, 0.13, 0.05, 14);
  lampGeo.rotateX(Math.PI / 2);

  for (const side of [-1, 1]) {
    const b = barrierLayout(c, side);
    const y = getTerrainHeight(b.px, b.pz);
    // Signal: mast, black backboard with a white border, two red lamps facing the approach
    const sxp = b.px - b.bx * 0.9;
    const szp = b.pz - b.bz * 0.9;
    const signal = new THREE.Group();
    signal.position.set(sxp, getTerrainHeight(sxp, szp), szp);
    signal.rotation.y = Math.atan2(dx * side, dz * side);
    const sg = mergeGeometries([
      paintedCylinder(0.06, 0.07, 2.9, 8, 0x9aa3ad, M(0, 1.45, 0)),
      paintedBox(1.05, 0.6, 0.05, 0xf5f6f7, M(0, 2.55, 0.03)),
      paintedBox(0.95, 0.5, 0.06, 0x14161a, M(0, 2.55, 0.05)),
      paintedBox(0.7, 0.22, 0.04, 0xf5f6f7, M(0, 3.05, 0.05)), // white bar above the lamps
    ])!;
    const sm = new THREE.Mesh(sg, m.painted);
    sm.castShadow = true;
    signal.add(sm);
    for (const [lx, mat] of [[-0.24, lampA], [0.24, lampB]] as const) {
      const lamp = new THREE.Mesh(lampGeo, mat);
      lamp.position.set(lx, 2.55, 0.1);
      signal.add(lamp);
    }
    statics.push(signal);
    colliders.push({ minX: sxp - 0.25, maxX: sxp + 0.25, minZ: szp - 0.25, maxZ: szp + 0.25, label: 'crossing signal' });

    if (c.kind !== 'half' && c.kind !== 'full') continue;
    // Barrier drive, and its boom pivoting about the drive (rotation.z: 0 down)
    const stand = new THREE.Group();
    stand.position.set(b.px, y, b.pz);
    // Object3D.rotation.y = a maps local +X to (cos a, -sin a) in (x, z)
    stand.rotation.y = Math.atan2(-b.bz, b.bx);
    const drive = new THREE.Mesh(paintedBox(0.5, 1.15, 0.45, 0x9aa3ad, M(0, 0.575, 0)), m.painted);
    drive.castShadow = true;
    stand.add(drive);
    statics.push(stand);
    colliders.push({ minX: b.px - 0.35, maxX: b.px + 0.35, minZ: b.pz - 0.35, maxZ: b.pz + 0.35, label: 'barrier drive' });

    const boom = new THREE.Group();
    boom.name = 'rail-barrier-boom';
    // The pivot sits in the stand's frame: place it in world space so it is not frozen with it
    const pivot = new THREE.Vector3(0, 1.0, 0.3).applyAxisAngle(new THREE.Vector3(0, 1, 0), stand.rotation.y);
    boom.position.set(b.px + pivot.x, y + pivot.y, b.pz + pivot.z);
    boom.rotation.order = 'YXZ';
    boom.rotation.y = stand.rotation.y;
    // Where the controller has it now (a cell built while a train passes starts with booms down)
    boom.rotation.z = crossingBoomAngles.get(c.id) ?? BOOM_UP;
    const stripes = Math.max(2, Math.round(b.len / 0.6));
    const stripeLen = b.len / stripes;
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < stripes; i++) parts.push(paintedBox(stripeLen, 0.11, 0.07, i % 2 === 0 ? 0xd62828 : 0xf5f6f7, M((i + 0.5) * stripeLen)));
    parts.push(paintedBox(0.9, 0.22, 0.16, 0x14161a, M(-0.45))); // counterweight
    const boomMesh = new THREE.Mesh(mergeGeometries(parts)!, m.painted);
    boomMesh.castShadow = true;
    boom.add(boomMesh);
    visual.booms.push(boom);
    moving.push(boom);
  }
  return { statics, moving, visual, colliders };
}

/** Platform, shelter and nameboard of a halt, on its side of the track. */
function buildHalt(st: RailStop, colliders: ColliderBox[]): THREE.Group {
  const m = materials();
  const [x, z] = railPointAt(st.s);
  const [tx, tz] = railTangentAt(st.s);
  const nx = -tz * st.side;
  const nz = tx * st.side;
  const off = 3.4;
  const px = x + nx * off;
  const pz = z + nz * off;
  const railTop = sampleTrack(st.s);
  const py = railTop.bed - railTop.drop;
  const g = new THREE.Group();
  g.name = `rail-halt-${st.name}`;
  g.position.set(px, py, pz);
  // Local +Z along the track, local −X towards it
  g.rotation.y = Math.atan2(tx, tz) + (st.side > 0 ? Math.PI : 0);
  const L = st.length;
  // Platform top 0.55 m above the rail top (PKP regional standard)
  const T = RAIL_TOP + 0.55;
  const parts: THREE.BufferGeometry[] = [
    paintedBox(3.2, T + 0.6, L, 0xb0b7bf, M(0, (T - 0.6) / 2, 0)),
    paintedBox(0.16, 0.02, L - 0.6, 0xfacc15, M(-1.35, T + 0.01, 0)), // yellow safety line
  ];
  // Passenger shelter: posts, roof, bench
  for (const sz of [-3.15, 0, 3.15]) parts.push(paintedBox(0.1, 2.35, 0.1, 0x1e293b, M(1.1, T + 1.175, sz)));
  parts.push(paintedBox(1.9, 0.14, 6.8, 0x334155, M(0.3, T + 2.35, 0)));
  parts.push(paintedBox(0.45, 0.08, 4.4, 0x854d0e, M(0.75, T + 0.48, 0)));
  // Lamp posts along the platform
  for (let s = -L / 2 + 8; s < L / 2; s += 16) {
    parts.push(paintedCylinder(0.05, 0.06, 3.6, 6, 0x475569, M(1.3, T + 1.8, s)));
    parts.push(paintedBox(0.5, 0.1, 0.2, 0x1e293b, M(1.05, T + 3.6, s)));
  }
  for (const sz of [L * 0.18 - 1.4, L * 0.18 + 1.4]) parts.push(paintedCylinder(0.05, 0.05, 2.6, 6, 0x1e293b, M(1.3, T + 1.3, sz)));
  const platform = new THREE.Mesh(mergeGeometries(parts)!, m.painted);
  platform.castShadow = true;
  platform.receiveShadow = true;
  g.add(platform);
  // Glass walls of the shelter
  const glass = new THREE.Mesh(
    mergeGeometries([
      new THREE.BoxGeometry(0.08, 2.3, 6.4).translate(1.1, T + 1.15, 0),
      new THREE.BoxGeometry(1.5, 2.3, 0.08).translate(0.4, T + 1.15, -3.2),
      new THREE.BoxGeometry(1.5, 2.3, 0.08).translate(0.4, T + 1.15, 3.2),
    ])!,
    m.glass
  );
  g.add(glass);
  // Blue PKP nameboard
  const sign = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.72, 3.4),
    new THREE.MeshStandardMaterial({ map: createStationSignTexture(st.name.toUpperCase()), roughness: 0.4 })
  );
  sign.position.set(1.3, T + 2.75, L * 0.18);
  g.add(sign);

  // Solid: the platform's edge (a long box along the track) and the shelter
  for (let s = -L / 2; s < L / 2; s += 3) {
    const a = s + 1.5;
    const cx = px + tx * a;
    const cz = pz + tz * a;
    colliders.push({ minX: cx - 1.6, maxX: cx + 1.6, minZ: cz - 1.6, maxZ: cz + 1.6, label: st.name });
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------------------------

interface CellPlan {
  key: string;
  cx: number;
  cz: number;
  /** Runs of samples (inclusive index ranges; each run ends on the next cell's first sample). */
  runs: Array<[number, number]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface RailCell {
  key: string;
  group: THREE.Group;
  colliders: ColliderBox[];
  crossings: string[];
}

export interface RailStreamStats {
  cells: number;
  loaded: string[];
  pending: number;
  sleepers: number;
  masts: number;
  crossings: Array<{ id: string; kind: string; mounted: boolean }>;
  stops: string[];
  lengthM: number;
}

export class RailTrackStreamer {
  public readonly group = new THREE.Group();
  /** Hidden stand-ins for every material the cells use (compile() walks hidden objects). */
  private readonly prewarm = new THREE.Group();
  private readonly plans = new Map<string, CellPlan>();
  private readonly cells = new Map<string, RailCell>();
  private readonly queued = new Set<string>();
  private readonly s: number[] = [];
  private lastCx = Number.NaN;
  private lastCz = Number.NaN;
  private sleeperCount = 0;
  private mastCount = 0;

  constructor(private readonly scheduler: StreamScheduler) {
    this.group.name = 'railway-139';
    const L = RAIL_PATH.length;
    if (L > 0) {
      const n = Math.max(1, Math.ceil(L / SAMPLE_STEP));
      for (let i = 0; i <= n; i++) this.s.push((L * i) / n);
      // Runs of samples per 800 m cell
      let cur: { key: string; i0: number } | null = null;
      const close = (i1: number) => {
        if (!cur) return;
        const [cx, cz] = cur.key.split('_').map(Number);
        let plan = this.plans.get(cur.key);
        if (!plan) {
          plan = { key: cur.key, cx, cz, runs: [], minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
          this.plans.set(cur.key, plan);
        }
        plan.runs.push([cur.i0, i1]);
        for (let i = cur.i0; i <= i1; i++) {
          const [x, z] = railPointAt(this.s[i]);
          plan.minX = Math.min(plan.minX, x - 12);
          plan.maxX = Math.max(plan.maxX, x + 12);
          plan.minZ = Math.min(plan.minZ, z - 12);
          plan.maxZ = Math.max(plan.maxZ, z + 12);
        }
      };
      for (let i = 0; i < this.s.length; i++) {
        const [x, z] = railPointAt(this.s[i]);
        const key = `${Math.floor(x / CHUNK_SIZE)}_${Math.floor(z / CHUNK_SIZE)}`;
        if (!cur || cur.key !== key) {
          close(i);
          cur = { key, i0: i };
        }
      }
      close(this.s.length - 1);
    }

    // Stand-ins: each material, plain and instanced, with and without shadows received
    const m = materials();
    const tiny = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    const colored = paintedBox(0.01, 0.01, 0.01, 0xffffff, new THREE.Matrix4());
    const stand = (mesh: THREE.Mesh): void => {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.prewarm.add(mesh);
      const plain = mesh.clone();
      plain.receiveShadow = false;
      this.prewarm.add(plain);
    };
    stand(new THREE.Mesh(colored, m.ballast));
    stand(new THREE.Mesh(colored, m.rail));
    stand(new THREE.Mesh(colored, m.painted));
    stand(new THREE.Mesh(colored, m.panel));
    stand(new THREE.InstancedMesh(colored, m.painted, 1));
    stand(new THREE.InstancedMesh(tiny, m.sleeper, 1));
    stand(new THREE.Mesh(tiny, m.wire));
    stand(new THREE.Mesh(tiny, m.glass));
    stand(new THREE.Mesh(tiny, new THREE.MeshStandardMaterial({ color: 0x4a0d0d, emissive: 0xff1010, emissiveIntensity: 0.02 })));
    stand(new THREE.Mesh(tiny, new THREE.MeshStandardMaterial({ map: m.ballastTex, roughness: 0.4 })));
    this.prewarm.visible = false;
    this.prewarm.name = 'rail-prewarm';
    this.group.add(this.prewarm);
  }

  /** Canvas textures the cells use (main.ts uploads them at load: no first-draw stall). */
  public get textures(): THREE.Texture[] {
    return [materials().ballastTex];
  }

  /** Plans the cells the mover at (x, z) needs and drops those it left behind. */
  public update(x: number, z: number): void {
    const pcx = Math.floor(x / CHUNK_SIZE);
    const pcz = Math.floor(z / CHUNK_SIZE);
    if (pcx === this.lastCx && pcz === this.lastCz) return;
    this.lastCx = pcx;
    this.lastCz = pcz;
    const cheb = (p: CellPlan) => Math.max(Math.abs(p.cx - pcx), Math.abs(p.cz - pcz));
    for (const [key, cell] of this.cells) {
      const plan = this.plans.get(key)!;
      if (cheb(plan) > RAIL_UNLOAD) this.unmount(cell);
    }
    this.scheduler.cancelWhere((job) => job.kind === 'rail' && cheb(this.plans.get(job.id.slice(5))!) > RAIL_UNLOAD);
    for (const plan of this.plans.values()) {
      if (cheb(plan) > RAIL_LOAD || this.cells.has(plan.key) || this.scheduler.has(`rail:${plan.key}`)) continue;
      this.queue(plan);
    }
  }

  /** Solid parts near (x, z): masts, signals, barrier drives, crosses, platforms. */
  public collect(x: number, z: number, pad: number, out: ColliderBox[]): void {
    for (const cell of this.cells.values()) {
      for (const c of cell.colliders) {
        if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) out.push(c);
      }
    }
  }

  public stats(): RailStreamStats {
    return {
      cells: this.plans.size,
      loaded: [...this.cells.keys()].sort(),
      pending: [...this.plans.keys()].filter((k) => this.scheduler.has(`rail:${k}`)).length,
      sleepers: this.sleeperCount,
      masts: this.mastCount,
      crossings: RAIL_CROSSINGS.map((c) => ({ id: c.id, kind: c.kind, mounted: crossingVisuals.has(c.id) })),
      stops: RAIL_STOPS.map((s) => s.name),
      lengthM: Math.round(RAIL_PATH.length),
    };
  }

  private queue(plan: CellPlan): void {
    const built: { cell: RailCell | null } = { cell: null };
    this.scheduler.add({
      id: `rail:${plan.key}`,
      kind: 'rail',
      event: 'scenery',
      minX: plan.minX,
      minZ: plan.minZ,
      maxX: plan.maxX,
      maxZ: plan.maxZ,
      solid: true, // masts, signals, platforms
      rank: 1,
      start: () => this.cellJob(plan, built),
      cancel: () => {
        if (built.cell) this.dispose(built.cell.group);
      },
    });
  }

  private *cellJob(plan: CellPlan, built: { cell: RailCell | null }): JobStep {
    const t0 = performance.now();
    yield* this.buildCell(plan, built);
    const cell = built.cell!;
    // A halt's nameboard reaches the GPU in a step of its own, before the cell is seen
    if (warmTextures(cell.group) > 0) yield;
    const old = this.cells.get(plan.key);
    if (old) this.unmount(old);
    for (const child of cell.group.children) {
      if (child.name !== 'rail-moving') freezeStatic(child);
    }
    this.group.add(cell.group);
    this.cells.set(plan.key, cell);
    hitchEvent('chunk', `rail ${plan.key} mounted`, performance.now() - t0);
  }

  private *buildCell(plan: CellPlan, built: { cell: RailCell | null }): JobStep {
    const m = materials();
    const group = new THREE.Group();
    group.name = `rail-cell-${plan.key}`;
    const moving = new THREE.Group();
    moving.name = 'rail-moving';
    group.add(moving);
    const colliders: ColliderBox[] = [];
    const cell: RailCell = { key: plan.key, group, colliders, crossings: [] };
    built.cell = cell;

    const sleepers: THREE.Matrix4[] = [];
    const masts: THREE.Matrix4[] = [];
    const wirePos: number[] = [];
    const wireIdx: number[] = [];
    const mastSide = -(RAIL_STOPS[0]?.side ?? 1);
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const Y = new THREE.Vector3(0, 1, 0);

    for (const [i0, i1] of plan.runs) {
      const samples: TrackSample[] = [];
      for (let i = i0; i <= i1; i++) samples.push(sampleTrack(this.s[i]));
      yield;
      const ballast = new THREE.Mesh(buildBallastGeometry(samples), m.ballast);
      ballast.receiveShadow = true;
      ballast.name = 'rail-ballast';
      group.add(ballast);
      const rails = new THREE.Mesh(buildRailsGeometry(samples), m.rail);
      rails.receiveShadow = true;
      rails.name = 'rail-rails';
      group.add(rails);
      yield;

      // Sleepers: every 0.6 m of the run, none under a crossing's panel
      const s0 = this.s[i0];
      const s1 = this.s[i1];
      const first = Math.ceil(s0 / SLEEPER_SPACING);
      for (let k = first; k * SLEEPER_SPACING < s1; k++) {
        const s = k * SLEEPER_SPACING;
        if (inCrossingPanel(s, 0.2)) continue;
        // Interpolate the bed between the samples (cheap: no new height queries)
        const f = (s - s0) / SAMPLE_STEP;
        const j = Math.min(samples.length - 2, Math.max(0, Math.floor(f)));
        const t = f - j;
        const a = samples[j];
        const b = samples[j + 1];
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const y = a.bed - a.drop + (b.bed - b.drop - a.bed + a.drop) * t + BALLAST_H + 0.02;
        const yaw = Math.atan2(a.tx + (b.tx - a.tx) * t, a.tz + (b.tz - a.tz) * t);
        q.setFromAxisAngle(Y, yaw);
        sleepers.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, one));
        if (sleepers.length % 400 === 0) yield;
      }
      yield;

      // Overhead line: a mast every MAST_SPAN m of the whole line (shifted off crossings and
      // bridges), wires from each mast of this run to the next
      const mastS: number[] = [];
      for (let k = Math.ceil((s0 - MAST_SPAN) / MAST_SPAN); k * MAST_SPAN <= s1 + MAST_SPAN; k++) {
        let s = k * MAST_SPAN + 20;
        for (let tries = 0; tries < 4 && (inCrossingPanel(s, 9) || this.onBridge(s)); tries++) s += 9;
        mastS.push(s);
      }
      for (let k = 0; k < mastS.length; k++) {
        const s = mastS[k];
        const inRun = s >= s0 && s < s1;
        const sm = sampleTrack(s);
        const nx = -sm.tz * mastSide;
        const nz = sm.tx * mastSide;
        const railTop = sm.bed + RAIL_TOP; // the wire does not dip at a crossing
        if (inRun && s > 1 && s < RAIL_PATH.length - 1) {
          const mx = sm.x + nx * MAST_OFFSET;
          const mz = sm.z + nz * MAST_OFFSET;
          // Mast frame: +X towards the track
          q.setFromAxisAngle(Y, Math.atan2(nz, -nx));
          masts.push(new THREE.Matrix4().compose(new THREE.Vector3(mx, railTop, mz), q, one));
          colliders.push({ minX: mx - 0.3, maxX: mx + 0.3, minZ: mz - 0.3, maxZ: mz + 0.3, label: 'catenary mast' });
        }
        // Span to the next mast, owned by the run its first mast falls in
        if (!inRun || k + 1 >= mastS.length) continue;
        const sb = mastS[k + 1];
        const contact: THREE.Vector3[] = [];
        const messenger: THREE.Vector3[] = [];
        const steps = Math.max(4, Math.ceil((sb - s) / 4.5));
        // Zig-zag: ±0.2 m about the centre, alternating mast to mast (k parity of the whole line)
        const zz = (Math.round(s / MAST_SPAN) % 2 === 0 ? 1 : -1) * 0.2;
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const ss = s + (sb - s) * u;
          const p = i === 0 ? sm : sampleTrack(ss);
          const pnx = -p.tz;
          const pnz = p.tx;
          const lat = zz * (1 - 2 * u);
          const wireY = p.bed + RAIL_TOP + CONTACT_WIRE_H;
          contact.push(new THREE.Vector3(p.x + pnx * lat, wireY, p.z + pnz * lat));
          const sag = 0.35 + 0.95 * (2 * u - 1) ** 2;
          messenger.push(new THREE.Vector3(p.x + pnx * lat * 0.3, wireY + sag, p.z + pnz * lat * 0.3));
          if (i > 0 && i < steps) {
            addTube([contact[i], messenger[i]], 0.012, wirePos, wireIdx);
          }
        }
        addTube(contact, 0.028, wirePos, wireIdx);
        addTube(messenger, 0.024, wirePos, wireIdx);
      }
      yield;
    }

    if (sleepers.length > 0) {
      sleeperGeo ??= (() => {
        const g = new THREE.BoxGeometry(2.6, 0.16, 0.26);
        g.userData.shared = true;
        return g;
      })();
      const inst = new THREE.InstancedMesh(sleeperGeo, m.sleeper, sleepers.length);
      sleepers.forEach((mt, i) => inst.setMatrixAt(i, mt));
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.receiveShadow = true;
      inst.name = 'rail-sleepers';
      group.add(inst);
      this.sleeperCount += sleepers.length;
    }
    if (masts.length > 0) {
      mastGeo ??= buildMastGeometry();
      const inst = new THREE.InstancedMesh(mastGeo, m.painted, masts.length);
      masts.forEach((mt, i) => inst.setMatrixAt(i, mt));
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.castShadow = true;
      inst.name = 'rail-masts';
      group.add(inst);
      this.mastCount += masts.length;
    }
    if (wirePos.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(wirePos, 3));
      g.setIndex(wireIdx);
      g.computeVertexNormals();
      const wires = new THREE.Mesh(g, m.wire);
      wires.name = 'rail-wires';
      group.add(wires);
    }
    yield;

    // Crossings and halts whose middle lies in this cell
    const inCell = (s: number) => {
      const [x, z] = railPointAt(s);
      return `${Math.floor(x / CHUNK_SIZE)}_${Math.floor(z / CHUNK_SIZE)}` === plan.key;
    };
    for (const c of RAIL_CROSSINGS) {
      if (!inCell(c.s)) continue;
      const b = buildCrossing(c);
      for (const o of b.statics) group.add(o);
      for (const o of b.moving) moving.add(o);
      colliders.push(...b.colliders);
      cell.crossings.push(c.id);
      crossingVisuals.set(c.id, b.visual);
      yield;
    }
    for (const st of RAIL_STOPS) {
      if (!inCell(st.s)) continue;
      group.add(buildHalt(st, colliders));
      yield;
    }
  }

  private onBridge(s: number): boolean {
    const [x, z] = railPointAt(s);
    return getRailBedHeight(x, z) - getTerrainHeight(x, z) > 1.5;
  }

  private unmount(cell: RailCell): void {
    this.group.remove(cell.group);
    unfreeze(cell.group);
    this.dispose(cell.group);
    // A crossing whose cell is gone keeps its state in the controller; only its visuals go
    for (const id of cell.crossings) crossingVisuals.delete(id);
    this.cells.delete(cell.key);
  }

  private dispose(group: THREE.Object3D): void {
    group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      if (obj instanceof THREE.Mesh && !obj.geometry.userData.shared) obj.geometry.dispose();
    });
  }
}
