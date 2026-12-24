// node scripts/bake-gear.mjs with Baku 0.7.5 on PATH. Only the baked mesh ships.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

function build() {
  // Each piece is a stack of horizontal rectangles in game coordinates (mm).
  const seats = [],
    motor = [];
  const ivory = 0xfff6df,
    red = 0xc92230,
    navy = 0x182940,
    steel = 0xbac8cf,
    black = 0x09111a;
  function loft(group, color, x, rings, radius, segments = 2) {
    const mesh = D.meshes.new('Gear');
    const points = [],
      faces = [[0, 1, 2, 3]];
    for (const [y, w, z0, z1] of rings) {
      const i = points.length;
      for (const [u, z] of [
        [-w, z0],
        [w, z0],
        [w, z1],
        [-w, z1],
      ]) {
        points.push([u / 2 / 1000, -z / 1000, y / 1000]);
      }
      if (i)
        for (let j = 0; j < 4; j++) {
          const a = i + j,
            b = i + ((j + 1) % 4);
          faces.push([a - 4, a, b, b - 4]);
        }
    }
    const n = points.length;
    faces.push([n - 1, n - 2, n - 3, n - 4]);
    mesh.from_pydata(points, [], faces);
    const object = D.objects.new('Gear', mesh);
    C.collection.objects.link(object);
    const bevel = object.modifiers.new('Edge radius', 'BEVEL');
    bevel.width = radius / 1000;
    bevel.segments = segments;
    C.view_layer.update();
    const result = D.meshes.new_from_object(object.evaluated_get(C.evaluated_depsgraph_get()));
    result.calc_loop_triangles();
    const positions = [],
      indices = [];
    for (const v of result.vertices) {
      const [u, vv, h] = Array.from(v.co);
      positions.push(...[u, h, -vv].map((t) => Math.round(t * 1000)));
    }
    for (const tri of result.loop_triangles) indices.push(...Array.from(tri.vertices));
    group.push({ color, x, positions, indices });
  }
  function pad(group, color, x, y, z, width, height, depth, r, segments) {
    loft(
      group,
      color,
      x,
      [y - height / 2, y + height / 2].map((h) => [h, width, z - depth / 2, z + depth / 2]),
      r,
      segments,
    );
  }
  for (const x of [-450, 450]) {
    pad(seats, steel, x, 294, 255, 110, 260, 110, 12, 1);
    pad(seats, navy, x, 186, 255, 340, 44, 330, 16, 1);
    pad(seats, red, x, 423, 248, 562, 78, 526, 32);
    pad(seats, ivory, x, 469, 244, 554, 100, 518, 43);
    loft(
      seats,
      red,
      x,
      [
        [454, 548, 410, 522],
        [835, 520, 490, 605],
        [972, 408, 521, 630],
      ],
      47,
      3,
    );
    loft(
      seats,
      ivory,
      x,
      [
        [502, 370, 381, 458],
        [840, 340, 456, 535],
        [921, 294, 478, 558],
      ],
      32,
    );
    for (const side of [-1, 1]) {
      loft(
        seats,
        red,
        x + side * 230,
        [
          [463, 108, 33, 451],
          [546, 105, 72, 476],
          [625, 106, 337, 508],
        ],
        37,
      );
    }
    pad(seats, navy, x, 748, 581, 294, 65, 41, 17);
  }
  pad(seats, ivory, 0, 295, 2140, 1740, 262, 579, 36);
  pad(seats, red, 0, 442, 2140, 1800, 81, 617, 35);
  loft(
    seats,
    red,
    0,
    [
      [465, 1810, 2332, 2470],
      [868, 1760, 2405, 2540],
    ],
    52,
  );
  for (const x of [-582, 0, 582]) {
    pad(seats, ivory, x, 497, 2112, 575, 116, 538, 48);
    loft(
      seats,
      ivory,
      x,
      [
        [544, 573, 2270, 2380],
        [806, 568, 2320, 2430],
      ],
      43,
    );
  }
  loft(
    motor,
    navy,
    0,
    [
      [40, 245, 65, 335],
      [180, 412, 0, 472],
      [520, 496, -20, 558],
      [670, 464, 30, 500],
      [748, 391, 125, 465],
    ],
    58,
    3,
  );
  loft(
    motor,
    red,
    0,
    [
      [372, 481, -18, 535],
      [466, 504, -29, 560],
    ],
    21,
  );
  loft(
    motor,
    steel,
    0,
    [
      [474, 501, -24, 555],
      [495, 505, -24, 559],
    ],
    9,
    1,
  );
  pad(motor, black, 0, 596, 533, 302, 90, 54, 24);
  for (const y of [578, 606]) pad(motor, steel, 0, y, 561, 246, 10, 10, 2, 1);
  loft(
    motor,
    navy,
    0,
    [
      [-690, 79, 123, 296],
      [-490, 107, 103, 309],
      [108, 170, 75, 324],
    ],
    25,
  );
  pad(motor, black, 0, -480, 206, 337, 30, 419, 12, 1);

  // Teak slats over the darker cockpit sole, and a tapered helm pedestal.
  for (let i = -6; i <= 6; i++) pad(seats, i % 2 ? 0xb47c4c : 0xb98050, i * 122, 159, 850, 117, 12, 3298, 2, 1);
  loft(
    seats,
    ivory,
    450,
    [
      [164, 506, -1090, -644],
      [650, 629, -1125, -575],
      [783, 613, -1100, -591],
    ],
    38,
  );
  // MTB hydration pack, relative to the rider's spine.
  const pack = [];
  loft(
    pack,
    navy,
    0,
    [
      [73, 157, 73, 155],
      [193, 225, 77, 188],
      [376, 214, 75, 171],
      [444, 141, 65, 138],
    ],
    28,
  );
  loft(
    pack,
    0x167875,
    0,
    [
      [107, 141, 130, 178],
      [188, 177, 152, 205],
      [306, 167, 146, 194],
    ],
    17,
  );
  pad(pack, black, 0, 269, 197, 149, 12, 12, 3, 1);
  pad(pack, 0xffae35, 56, 253, 206, 12, 40, 11, 3, 1);
  for (const side of [-1, 1]) {
    pad(pack, 0xffae35, side * 97, 205, 176, 21, 32, 24, 6, 1);
    pad(pack, steel, side * 52, 357, 175, 34, 12, 12, 3, 1);
  }
  return { seats, motor, pack };
}

const reply = JSON.parse(
  execFileSync(
    'ba',
    ['--session', 'bake-gear', 'script.run', '--rollback', '--code', `return (${build.toString()})();`],
    { encoding: 'utf8' },
  ),
);
const parts = reply.result ?? JSON.parse(readFileSync(reply.result_file, 'utf8'));
const shapes = [];
const instances = (pieces) =>
  pieces.map(({ x, color, positions, indices }) => {
    // A small bevel can collapse when quantised to millimetres.
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = indices.slice(i, i + 3).map((j) => positions.slice(3 * j, 3 * j + 3));
      const u = b.map((n, k) => n - a[k]);
      const v = c.map((n, k) => n - a[k]);
      assert(
        u.some((n, k) => n * v[(k + 1) % 3] !== v[k] * u[(k + 1) % 3]),
        'Collapsed triangle',
      );
    }
    const key = JSON.stringify({ positions, indices });
    let shape = shapes.indexOf(key);
    if (shape === -1) shape = shapes.push(key) - 1;
    return { shape, x, color };
  });
const seats = instances(parts.seats);
const motor = instances(parts.motor);
const pack = instances(parts.pack);
writeFileSync(
  new URL('../src/vehicle/gear.json', import.meta.url),
  JSON.stringify({ shapes: shapes.map((s) => JSON.parse(s)), seats, motor, pack }) + '\n',
);
