import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ColliderBox, getTerrainHeight, registerRaisedStrip } from './mapData';
import { MatchScreen } from './matchScreen';
import { dustWithSnow } from './SnowCover';

/**
 * The terrace of the marina in Zarzecze: a timber deck on piles over the bank between the end of
 * ul. Plażowa (its pavement leads onto it) and the beach, beside the clubhouse, with tables, a string of bulbs and a screen showing a football match. People come to watch
 * (Villagers.ts takes the places from TERRACE_SEATS and TERRACE_STANDS).
 */
export const TERRACE = { minX: 416.6, maxX: 431.4, minZ: -115.6, maxZ: -101 };
/** The match is on between these hours. */
export const TERRACE_HOURS: readonly [number, number] = [11, 23.5];

/** The deck's top: level with the pavement it is entered from. */
export const TERRACE_Y = (() => {
  let y = -Infinity;
  for (let x = TERRACE.minX; x <= TERRACE.maxX; x += 1) {
    for (let z = TERRACE.minZ; z <= TERRACE.maxZ; z += 1) y = Math.max(y, getTerrainHeight(x, z));
  }
  return y + 0.2;
})();

const CX = (TERRACE.minX + TERRACE.maxX) / 2;
const SCREEN = { w: 6.4, h: 3.6, z: TERRACE.minZ + 0.5, bottom: 1.9 };
const BENCH = { w: 2.4, h: 0.46, dz: 0.78 };
const TABLES: ReadonlyArray<readonly [number, number]> = [
  [CX - 3.2, -109],
  [CX + 3.2, -109],
  [CX - 3.2, -105.2],
  [CX + 3.2, -105.2],
];
/** Seat tops, all facing the screen (heading 0 = north). */
export const TERRACE_SEATS = TABLES.flatMap(([x, z]) => [-0.7, 0.05, 0.8].map((dx) => ({ x: x + dx, y: TERRACE_Y + BENCH.h, z: z + BENCH.dz })));
export const TERRACE_STANDS = [-4.6, -1, 0.4, 4.9].map((dx, i) => ({ x: CX + dx, z: -102.2 + (i % 2) * 0.5 }));

export function isOnMarinaTerrace(x: number, z: number, pad = 0): boolean {
  return x >= TERRACE.minX - pad && x <= TERRACE.maxX + pad && z >= TERRACE.minZ - pad && z <= TERRACE.maxZ + pad;
}

export interface MarinaTerrace {
  group: THREE.Group;
  colliders: ColliderBox[];
  /** Brighten after dark with the windows. */
  lightMaterials: THREE.MeshStandardMaterial[];
  screen: MatchScreen;
}

export function buildMarinaTerrace(): MarinaTerrace {
  const group = new THREE.Group();
  group.name = 'marina-terrace';
  const colliders: ColliderBox[] = [];
  const Y = TERRACE_Y;
  const wood: THREE.BufferGeometry[] = [];
  const dark: THREE.BufferGeometry[] = [];
  const white: THREE.BufferGeometry[] = [];
  const bulbs: THREE.BufferGeometry[] = [];
  const box = (to: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number): void => {
    to.push(new THREE.BoxGeometry(w, h, d).translate(x, y, z));
  };
  const solid = (x: number, z: number, w: number, d: number): void => {
    colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, label: 'Taras' });
  };
  const ground = (x: number, z: number): number => getTerrainHeight(x, z);

  // Deck boards across the view, a few mm apart in height so the joints show
  const { minX, maxX, minZ, maxZ } = TERRACE;
  const boards = Math.round((maxZ - minZ) / 0.3);
  const bd = (maxZ - minZ) / boards;
  for (let i = 0; i < boards; i++) box(wood, CX, Y - 0.04 - (i % 2) * 0.006, minZ + (i + 0.5) * bd, maxX - minX, 0.08, bd - 0.015);
  box(dark, CX, Y - 0.2, minZ + 0.1, maxX - minX, 0.24, 0.12);
  box(dark, CX, Y - 0.2, maxZ - 0.1, maxX - minX, 0.24, 0.12);
  for (const x of [minX + 0.1, CX, maxX - 0.1]) box(dark, x, Y - 0.2, (minZ + maxZ) / 2, 0.12, 0.24, maxZ - minZ);
  // Piles down to the bank where it falls away
  for (let x = minX + 0.4; x <= maxX; x += (maxX - minX - 0.8) / 4) {
    for (let z = minZ + 0.4; z <= maxZ; z += (maxZ - minZ - 0.8) / 4) {
      const h = Y - 0.1 - ground(x, z) + 0.6;
      if (h > 0.75) box(dark, x, Y - 0.1 - h / 2, z, 0.2, h, 0.2);
    }
  }
  registerRaisedStrip(minX, (minZ + maxZ) / 2, maxX, (minZ + maxZ) / 2, (maxZ - minZ) / 2, 0.1, true, true, 'core', {
    y1: Y,
    y2: Y,
    cross: 0,
    nx: 0,
    nz: 1,
  });

  // Railing wherever the deck stands more than a step above the bank
  const rail = (x1: number, z1: number, x2: number, z2: number, ox: number, oz: number): void => {
    const n = Math.round(Math.hypot(x2 - x1, z2 - z1) / 1.5);
    const alongX = x1 !== x2;
    for (let i = 0; i < n; i++) {
      const mx = x1 + ((x2 - x1) * (i + 0.5)) / n;
      const mz = z1 + ((z2 - z1) * (i + 0.5)) / n;
      if (Y - ground(mx + ox, mz + oz) < 0.35) continue;
      const L = Math.hypot(x2 - x1, z2 - z1) / n;
      for (const y of [1.02, 0.55]) box(white, mx, Y + y, mz, alongX ? L : 0.07, 0.07, alongX ? 0.07 : L);
      for (const s of [-0.5, 0.5]) box(white, mx + (alongX ? L * s : 0), Y + 0.5, mz + (alongX ? 0 : L * s), 0.08, 1, 0.08);
      solid(mx, mz, alongX ? L : 0.12, alongX ? 0.12 : L);
    }
  };
  rail(maxX - 0.1, minZ, maxX - 0.1, maxZ, 1, 0);
  rail(minX, maxZ - 0.1, maxX, maxZ - 0.1, 0, 1);

  // Tables with benches on both sides, mugs on top
  for (const [x, z] of TABLES) {
    box(wood, x, Y + 0.75, z, BENCH.w, 0.06, 0.7);
    for (const s of [-1, 1]) {
      box(wood, x, Y + BENCH.h - 0.025, z + s * BENCH.dz, BENCH.w, 0.05, 0.3);
      for (const e of [-0.95, 0.95]) box(dark, x + e, Y + (BENCH.h - 0.05) / 2, z + s * BENCH.dz, 0.07, BENCH.h - 0.05, 0.24);
      box(dark, x + s * 0.95, Y + 0.36, z, 0.07, 0.72, 0.56);
    }
    for (const dx of [-0.62, 0.12, 0.85]) white.push(new THREE.CylinderGeometry(0.045, 0.04, 0.14, 8).translate(x + dx, Y + 0.85, z + 0.18));
    solid(x, z, BENCH.w, 2 * BENCH.dz + 0.3);
  }

  // The screen: two posts, a frame, a small roof against sun and rain
  const sy = Y + SCREEN.bottom + SCREEN.h / 2;
  const top = Y + SCREEN.bottom + SCREEN.h;
  for (const s of [-1, 1]) {
    const x = CX + s * (SCREEN.w / 2 + 0.2);
    const foot = Math.min(Y, ground(x, SCREEN.z)) - 0.5;
    box(dark, x, (top + 0.3 + foot) / 2, SCREEN.z - 0.1, 0.2, top + 0.3 - foot, 0.2);
    solid(x, SCREEN.z - 0.1, 0.3, 0.3);
  }
  box(dark, CX, sy, SCREEN.z - 0.1, SCREEN.w + 0.3, SCREEN.h + 0.3, 0.16);
  box(dark, CX, top + 0.36, SCREEN.z + 0.35, SCREEN.w + 1, 0.08, 1.3);

  // Bulbs strung between four masts
  const masts: Array<[number, number]> = [[minX + 0.3, minZ + 0.6], [maxX - 0.3, minZ + 0.6], [maxX - 0.3, maxZ - 0.3], [minX + 0.3, maxZ - 0.3]];
  for (const [x, z] of masts) {
    box(dark, x, Y + 1.7, z, 0.1, 3.4, 0.1);
    solid(x, z, 0.14, 0.14);
  }
  // Along the sides only: a line across the deck would hang in front of the screen
  for (const [a, b] of [[masts[1], masts[2]], [masts[2], masts[3]], [masts[3], masts[0]]]) {
    const n = 12;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = a[0] + (b[0] - a[0]) * t;
      const z = a[1] + (b[1] - a[1]) * t;
      const y = Y + 3.35 - 4 * t * (1 - t) * 0.5;
      if (i < n) {
        const t2 = (i + 1) / n;
        const y2 = Y + 3.35 - 4 * t2 * (1 - t2) * 0.5;
        const dx = (b[0] - a[0]) / n;
        const dz = (b[1] - a[1]) / n;
        const run = Math.hypot(dx, dz);
        const g = new THREE.BoxGeometry(0.02, 0.02, Math.hypot(run, y2 - y));
        g.rotateX(-Math.atan2(y2 - y, run)).rotateY(Math.atan2(dx, dz));
        dark.push(g.translate(x + dx / 2, (y + y2) / 2, z + dz / 2));
      }
      if (i > 0 && i < n) bulbs.push(new THREE.SphereGeometry(0.045, 6, 5).translate(x, y - 0.07, z));
    }
  }

  const add = (parts: THREE.BufferGeometry[], mat: THREE.MeshStandardMaterial, shadow = true): void => {
    const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
    for (const p of parts) p.dispose();
    mesh.castShadow = shadow;
    mesh.receiveShadow = shadow;
    group.add(mesh);
  };
  const woodMat = new THREE.MeshStandardMaterial({ color: 0xa9784a, roughness: 0.84 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x3b3129, roughness: 0.88 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f4, roughness: 0.6 });
  for (const m of [woodMat, darkMat, whiteMat]) dustWithSnow(m);
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xfff1cf, emissive: 0xffc766, emissiveIntensity: 0.04, roughness: 0.4 });
  add(wood, woodMat);
  add(dark, darkMat);
  add(white, whiteMat);
  add(bulbs, bulbMat, false);

  const screen = new MatchScreen(CX, sy, SCREEN.z);
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), new THREE.MeshBasicMaterial({ map: screen.texture }));
  panel.name = 'match-screen';
  panel.position.set(CX, sy, SCREEN.z);
  group.add(panel);

  return { group, colliders, lightMaterials: [bulbMat], screen };
}
