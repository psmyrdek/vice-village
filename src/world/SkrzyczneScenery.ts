import { corridorById, summitPad } from './corridors';
import { getTerrainHeight } from './mapData';
import { SKRZYCZNE_HUT, SKRZYCZNE_MAST } from './summitFootprints';
import type { Parts, SummitArea } from './summitParts';

/** RTON Skrzyczne, OSM node 1163325047. Tapered steel lattice, antenna and warning light. */
function* tower(p: Parts) {
  const { x, z, height } = SKRZYCZNE_MAST;
  const ground = getTerrainHeight(x, z);
  p.at(x, ground, z);
  const radius = (i: number) => 3.2 - i * 0.21;
  const corner = (i: number, k: number): [number, number, number] =>
    [radius(i) * (k % 3 ? 1 : -1), i * 6, radius(i) * (k < 2 ? -1 : 1)];
  for (let k = 0; k < 4; k++) {
    const [dx, , dz] = corner(0, k);
    const base = getTerrainHeight(x + dx, z + dz) - ground - 0.4;
    p.box(1.2, 1 - base, 1.2, dx, (1 + base) / 2, dz, 0x888783);
    p.solid(x + dx, z + dz, 0.6, 'Maszt');
  }
  for (let i = 0; i < 12; i++) {
    const color = (i >> 1) % 2 ? 0xf0f0eb : 0xcb3028;
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      p.bar(corner(i, k), corner(i + 1, k), 0.32, color)
        .bar(corner(i + 1, k), corner(i + 1, n), 0.19, color)
        .bar(corner(i, k), corner(i + 1, n), 0.14, color)
        .bar(corner(i, n), corner(i + 1, k), 0.14, color);
    }
    if (i === 6 || i === 9 || i === 11) {
      p.pole(radius(i) + 1.4, 0.32, 0, i * 6, 0, 0x78797e, 12);
      for (let k = 0; k < 6; k++) {
        const a = k * Math.PI / 3;
        p.box(0.55, 2.4, 0.25, Math.sin(a) * (radius(i) + 1), i * 6 + 1.4, Math.cos(a) * (radius(i) + 1), 0xdadbd8, 'body', 0, a);
      }
    }
    yield;
  }
  p.pole(1, height - 72, 0, 72, 0, 0xe63128, 10, 0.48)
    .pole(0.86, 5, 0, 77, 0, 0xffffff, 10, 0.69)
    .pole(0.55, 0.75, 0, height, 0, 0xffffff, 8, 0.5, 'beacon');
}

/** Timber siding, green sheet roof and skylights after mapa-turystyczna.pl/photo/125526.
 * Heights and openings are approximate. The foundation follows the falling ground. */
function* hut(p: Parts) {
  const x = -10307.5, z = 3868;
  const floor = getTerrainHeight(x, z) + 0.4;
  const bottom = Math.min(...SKRZYCZNE_HUT.map(([a, b]) => getTerrainHeight(a, b))) - floor - 1;
  const wood = 0x593b2d, trim = 0x294934, green = 0x497452;
  p.at(x, floor, z, 0.195);
  p.box(18, 0.5 - bottom, 17.8, 0, (0.5 + bottom) / 2, 0, 0x858074)
    .box(18, 4.7, 17.8, 0, 2.85, 0, wood)
    .solidPolygon(SKRZYCZNE_HUT, 'Schronisko PTTK Skrzyczne', floor + 11);
  const pitch = Math.atan(0.65);
  for (const s of [-1, 1]) {
    const end = s * 9;
    p.tri([end, 5.2, s * 8.9], [end, 5.2, -s * 8.9], [end, 11, 0], wood);
    p.box(19.6, 0.24, 11.6, 0, 7.85, s * 4.85, green, 'body', s * pitch);
    p.box(19, 0.16, 2.2, 0, 3.08, s * 9.75, green, 'body', s * 0.23);
    for (const dx of [-6, -2, 2, 6]) {
      p.box(1.45, 0.16, 1.65, dx, 7.38, s * 5.9, trim, 'body', s * pitch);
      p.box(1.23, 0.13, 1.4, dx, 7.51, s * 5.96, 0x58788b, 'body', s * pitch);
      for (const y of [1.73, 4.25]) {
        p.box(1.7, 1.44, 0.12, dx, y, s * 8.94, trim)
          .box(1.49, 1.24, 0.08, dx, y, s * 9.02, 0xffffff, 'window')
          .box(0.07, 1.25, 0.07, dx, y, s * 9.08, trim);
      }
    }
    for (const dz of [-4, 0, 4]) {
      for (const y of [1.7, 6.72]) {
        if (dz === 0 && y < 2) continue;
        p.box(0.16, 1.6, 1.5, end, y, dz, trim)
          .box(0.12, 1.4, 1.3, end + s * 0.09, y, dz, 0xffffff, 'window')
          .box(0.08, 1.4, 0.07, end + s * 0.18, y, dz, trim);
      }
    }
    p.box(0.15, 2.8, 2, end, 1.27, 0, 0x33231e)
      .box(2.6, 0.18, 18.5, s * 10, 3, 0, green, 'body', 0, 0, -s * 0.22)
      .box(0.67, 3.5, 0.72, s * 5, 10.1, 1.7, 0x8e4733);
    for (const dz of [-8, -2, 2, 8]) {
      const post = p.world(s * 10.95, 0, dz);
      const base = getTerrainHeight(post.x, post.z) - floor - 0.2;
      p.box(0.19, 2.84 - base, 0.19, s * 10.95, (2.84 + base) / 2, dz, wood)
        .solid(post.x, post.z, 0.13, 'Ganek');
    }
    yield;
  }
}

function* summit(p: Parts) {
  const pad = summitPad('skrzyczne');
  const route = corridorById('skrzyczne')?.route;
  if (!pad || !route) return;
  const { x, z, radius } = pad;
  yield* p.roadEnd(pad, route[route.length - 2], (_, bz) => bz > z + 12);
  p.boardSign('skrzyczne', x - radius + 3, z, Math.PI * 0.55, 3.6, 1.6, 'Skrzyczne');
  p.bench(x - 9, z - 11, 0.65);
  p.picnicTable(x - 5, z - 13, 0.35);
  p.lamp(x - 12, z - 8);
  yield;
  yield* tower(p);
  yield* hut(p);
}

export function skrzyczneAreas(): SummitArea[] {
  return corridorById('skrzyczne') ? [
    { id: 'skrzyczne', box: { minX: -10480, maxX: -10290, minZ: 3778, maxZ: 3880 }, build: summit },
  ] : [];
}
