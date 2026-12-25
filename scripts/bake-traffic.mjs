// Baku 0.7.5: put ba on PATH and run node scripts/bake-traffic.mjs.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { wheels } from './traffic-wheels.mjs';

// Runs inside Blender. Build in game metres, rotate to Blender Z-up at the mesh boundary.
function build(s, wheels) {
  const { length: L, width, height: H, clearance: c, beltY: b, noseY: n, wheelRadius: r, id } = s;
  const w = width / 2,
    l = L / 2,
    f = s.frontAxle - l,
    a = s.rearAxle - l;
  const paint = -1,
    black = 0x11151c,
    rubber = 0x232731,
    silver = 0xb6c1cb,
    glass = 0x243b51;
  const head = 0x1fff6db,
    tail = 0x1fa1624;
  const van = id === 'van',
    suv = id === 'suv',
    city = id === 'city',
    estate = id === 'kombi';
  const batches = new Map();
  function mesh(color, points, faces, bevel = 0) {
    const key = color + '/' + bevel;
    if (!batches.has(key)) batches.set(key, { color, bevel, verts: [], polys: [] });
    const { verts, polys } = batches.get(key),
      offset = verts.length;
    for (const [x, y, z] of points) verts.push([x, -z, y]);
    for (const face of faces) polys.push(face.map((i) => i + offset));
  }
  function loft(color, rings, bevel = 0) {
    const m = rings[0].length,
      start = rings[0].map((_, i) => i);
    const faces = [start.slice().reverse(), start.map((i) => i + m * (rings.length - 1))];
    for (let i = 1; i < rings.length; i++)
      for (let j = 0; j < m; j++) {
        const u = i * m + j,
          v = i * m + ((j + 1) % m);
        faces.push([u - m, v - m, v, u]);
      }
    mesh(color, rings.flat(), faces, bevel);
  }
  function pad(color, x, y, z, dx, dy, dz, bevel = 0) {
    loft(
      color,
      [-1, 1].map((t) =>
        [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ].map(([i, j]) => [x + (i * dx) / 2, y + (j * dy) / 2, z + (t * dz) / 2]),
      ),
      bevel,
    );
  }
  // Sweep the body over both axles. Raise its underside around the tyres,
  // leaving a recessed dark liner visible through each wheel opening.
  const R = r + 0.05,
    cuts = [
      [-l, c + 0.075],
      [-l + 0.058, c + 0.018],
      [-l + 0.156, c],
      [-l + 0.264, c],
    ];
  for (const z of [f, a]) {
    cuts.push([z - R - 0.025, c]);
    for (let i = 0; i <= 12; i++)
      cuts.push([z - R * Math.cos((i * Math.PI) / 12), r + R * Math.sin((i * Math.PI) / 12)]);
    cuts.push([z + R + 0.025, c]);
    // Circular inner liner and a rolled arch lip, concentric with the tyre.
    for (const side of [-1, 1]) {
      const path = (x, rad) =>
        Array.from({ length: 13 }, (_, i) => [
          side * x,
          r + rad * Math.sin((i * Math.PI) / 12),
          z - rad * Math.cos((i * Math.PI) / 12),
        ]);
      const inner = path(w - 0.146, R + 0.01);
      mesh(black, inner, [side > 0 ? inner.map((_, i) => i) : inner.map((_, i) => 12 - i)]);
      const lip = path(w + 0.009, R - 0.009),
        outer = path(w + 0.004, R + (suv ? 0.043 : 0.019));
      for (let j = 0; j < 12; j++) {
        quad(black, [inner[j], inner[j + 1], lip[j + 1], lip[j]], side < 0);
        quad(suv ? rubber : paint, [lip[j], outer[j], outer[j + 1], lip[j + 1]], side < 0);
      }
    }
  }
  cuts.push([l - 0.158, c], [l - 0.047, c + 0.018], [l, c + 0.07]);
  loft(
    paint,
    cuts.map(([z, y]) => {
      const d = Math.min(l + z, l - z),
        x = w - 0.138 * Math.max(0, 1 - d / 0.28) ** 2;
      const top =
        b -
        (b - n) * Math.max(0, 1 - (z + l) / s.cabinStart) -
        (b - s.tailY) * Math.max(0, 1 - (l - z) / (L - s.cabinEnd));
      const shoulder = Math.max(y + 0.025, top - 0.084);
      const profile = [
        [x - 0.05, y],
        [x - 0.009, y + 0.021],
        [x - 0.014, mix(y, shoulder, 0.3)],
        [x, shoulder - 0.034],
        [x - 0.008, shoulder],
        [x - 0.039, top - 0.035],
        [x - 0.083, top - 0.011],
        [x - 0.178, top + 0.009],
        [x - 0.211, top],
        [x * 0.45, top + 0.018],
      ];
      return [
        ...profile,
        ...profile
          .slice()
          .reverse()
          .map(([u, v]) => [-u, v]),
      ].map(([u, v]) => [u, v, z]);
    }),
  );
  const F = s.cabinStart - l,
    B = s.cabinEnd - l,
    U = s.roofStart - l,
    V = s.roofEnd - l;
  const base = w - 0.084,
    roof = w - s.roofInset - 0.06,
    h = H - 0.045;
  const ring = (x, y, j, k) => [
    [-x, y, j],
    [x, y, j],
    [x, y, k],
    [-x, y, k],
  ];
  // A tapered greenhouse with rounded A pillars, cant rails and roof edges.
  const cabin = [...ring(base, b - 0.025, F, B), ...ring(roof, h, U, V)];
  mesh(
    paint,
    cabin,
    [
      [0, 1, 2, 3],
      [7, 6, 5, 4],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0],
    ],
    0.045,
  );
  pad(paint, 0, h, (U + V) / 2, roof * 2 - 0.034, 0.085, V - U - 0.018, 0.04);
  function mix(u, v, t) {
    return u + (v - u) * t;
  }
  function quad(color, points, flip) {
    mesh(color, points, [flip ? [3, 2, 1, 0] : [0, 1, 2, 3]]);
  }
  for (const side of [-1, 1]) {
    const sidePoint = (t, q, offset) => [
      side * (mix(base, roof, t) + offset),
      mix(b - 0.025, h, t),
      mix(mix(F, B, q), mix(U, V, q), t),
    ];
    const pane = (color, left, right, bot, top, offset) =>
      quad(
        color,
        [
          sidePoint(bot, left, offset),
          sidePoint(top, left, offset),
          sidePoint(top, right, offset),
          sidePoint(bot, right, offset),
        ],
        side < 0,
      );
    const end = van ? 0.29 : 0.929;
    pane(black, 0.058, end, 0.078, 0.933, 0.004);
    pane(silver, 0.058, end, 0.064, 0.086, 0.005);
    for (const [i, [start, stop]] of s.sideGlass.entries()) {
      const q0 = i === 0 ? 0.077 : start,
        q1 = van ? 0.27 : stop;
      pane(glass, q0, q1, 0.116, 0.881, 0.009);
      const z = mix(F, B, q1) - 0.08;
      if (i < 2) {
        pad(black, side * w, b - 0.125, z, 0.018, 0.046, 0.183, 0.007);
        pad(silver, side * (w + 0.012), b - 0.117, z, 0.021, 0.027, 0.154, 0.007);
      }
    }
    const mid = (f + a) / 2,
      span = a - f - 2 * R - 0.055;
    pad(rubber, side * (w - 0.018), c + 0.039, mid, 0.052, 0.084, span, 0.016);
    pad(silver, side * (w + 0.01), c + 0.075, mid, 0.008, 0.012, span - 0.065);
    const seam = mix(F, B, van ? 0.29 : s.sideGlass[0][1] + 0.022);
    pad(rubber, side * (w - 0.004), (c + b) / 2, seam, 0.024, b - c - 0.17, 0.009);
    const mirror = F + (van ? 0.61 : 0.43);
    pad(black, side * (w - 0.021), b + 0.029, mirror, 0.17, 0.052, 0.071, 0.016);
    pad(paint, side * (w + 0.062), b + 0.086, mirror, 0.143, 0.105, 0.15, 0.035);
    pad(rubber, side * (w + 0.062), b + 0.086, mirror + 0.072, 0.125, 0.082, 0.022, 0.01);
    pad(silver, side * (w + 0.062), b + 0.086, mirror + 0.084, 0.098, 0.053, 0.006);
    if (estate || suv)
      pad(rubber, side * (roof - 0.11), H + 0.016, (U + V) / 2, 0.056, 0.055, V - U - 0.26, 0.023);
    if (van) pane(rubber, 0.32, 0.94, 0.18, 0.2, 0.004);
  }
  for (const dir of [-1, 1]) {
    const front = dir < 0;
    if (front || s.rearGlass) {
      const windshield = (color, inset, t0, t1, offset) => {
        const point = (side, t) => [
          side * (mix(base, roof, t) - inset),
          mix(b - 0.025, h, t),
          mix(front ? F : B, front ? U : V, t) + dir * offset,
        ];
        quad(color, [point(-1, t0), point(-1, t1), point(1, t1), point(1, t0)], !front);
      };
      windshield(black, 0.061, 0.071, 0.929, 0.005);
      windshield(glass, 0.089, 0.125, 0.882, 0.012);
      windshield(0x192939, 0.089, 0.786, 0.882, 0.014);
    }
    const face = (color, x, y, offset, dx, dy, dz, bevel = 0) =>
      pad(color, x, y, dir * (l + offset), dx, dy, dz, bevel);
    const cy = front ? n - 0.131 : s.tailY - 0.129;
    face(suv || van ? rubber : paint, 0, c + 0.107, -0.048, width - 0.148, 0.198, 0.167, 0.055);
    face(black, 0, c + 0.068, 0.034, width - 0.26, 0.065, 0.028, 0.012);
    if (front) {
      const grille = city ? 0.584 : suv ? 0.936 : 0.82;
      face(black, 0, cy, 0.006, grille, 0.163, 0.047, 0.021);
      for (const dy of [-0.045, 0, 0.045])
        face(dy ? rubber : silver, 0, cy + dy, 0.031, grille - 0.044, 0.014, 0.009);
      face(black, 0, c + 0.136, 0.035, width * 0.59, 0.107, 0.018, 0.008);
      if (suv || van) for (let i = -5; i <= 5; i++) face(silver, i * 0.068, cy, 0.033, 0.014, 0.124, 0.013);
      else for (let i = 0; i < 3; i++) face(rubber, 0, c + 0.098 + 0.033 * i, 0.045, width * 0.55, 0.009, 0.009);
    } else {
      face(rubber, 0, cy - 0.103, 0.006, width - 0.34, 0.017, 0.024);
      if (id !== 'sedan' && !van) pad(paint, 0, h, V + 0.047, roof * 1.94, 0.054, 0.181, 0.024);
      if (van) {
        quad(
          rubber,
          [
            [-0.006, b, B + 0.005],
            [0.006, b, B + 0.005],
            [0.006, h, V + 0.005],
            [-0.006, h, V + 0.005],
          ],
          false,
        );
        pad(black, 0.12, b + 0.105, B + 0.005, 0.19, 0.055, 0.028, 0.012);
      }
    }
    face(silver, 0, cy, 0.036, 0.087, 0.069, 0.018, 0.008);
    const py = front ? c + 0.177 : cy - 0.192;
    face(black, 0, py, 0.043, 0.55, 0.137, 0.018);
    face(0xeeeeea, 0, py, 0.054, 0.518, 0.11, 0.008);
    face(0x1944b0, -0.235, py, 0.059, 0.044, 0.11, 0.005);
    // Readable stamped characters even at oblique angles, no texture atlas.
    const plate = 'SZ ' + String(Math.round(L * 1000));
    const glyphs = {
      S: 'acdfg',
      Z: 'abdeg',
      0: 'abcdef',
      1: 'bc',
      2: 'abdeg',
      3: 'abcdg',
      4: 'bcfg',
      5: 'acdfg',
      6: 'acdefg',
      7: 'abc',
      8: 'abcdefg',
      9: 'abcdfg',
    };
    for (let i = 0; i < plate.length; i++) {
      const letters = glyphs[plate[i]] || '';
      for (const line of letters) {
        const j = 'abcdefg'.indexOf(line);
        const horizontal = j === 0 || j === 3 || j === 6;
        const x = (i - 3) * 0.06 + 0.02 + [0, 0.017, 0.017, 0, -0.017, -0.017, 0][j];
        const y = py + [2, 1, -1, -2, -1, 1, 0][j] * 0.017;
        quad(
          black,
          [0, 1, 2, 3].map((_, k) => [
            dir * (x + (k === 0 || k === 3 ? -1 : 1) * (horizontal ? 0.021 : 0.005)),
            y + (k < 2 ? -1 : 1) * (horizontal ? 0.005 : 0.018),
            dir * (l + 0.061),
          ]),
          false,
        );
      }
    }
    const lampWidth = front ? (city ? 0.244 : w - 0.558) : van ? 0.176 : 0.375;
    for (const side of [-1, 1]) {
      const x = side * (w - 0.109 - lampWidth / 2);
      face(front ? black : 0x740819, x, cy, 0.003, lampWidth + 0.028, 0.149, 0.055, 0.024);
      face(front ? 0x88a0b6 : 0xb31220, x, cy, 0.028, lampWidth, 0.101, 0.023, 0.01);
      face(front ? head : tail, x, cy + 0.027, 0.042, lampWidth - 0.015, 0.029, 0.009);
      face(front ? head : tail, x + side * lampWidth * 0.33, cy - 0.01, 0.042, 0.044, 0.064, 0.01);
      face(
        front ? black : 0xa01322,
        side * (w - 0.233),
        c + 0.125,
        0.035,
        0.157,
        front ? 0.089 : 0.029,
        0.015,
        0.006,
      );
      // Carry the lens into the curved corner of the wing.
      const strip = (color, y0, y1, offset) => {
        const run = [
          [w - 0.153, 0.031],
          [w - 0.059, -0.049],
          [w - 0.009, -0.14],
          [w + 0.003, -0.246],
        ];
        for (let i = 1; i < run.length; i++) {
          const pt = (j, t) => [
            side * (run[j][0] + offset),
            mix(y0, y1, t) + j * (city ? 0.032 : 0.013),
            dir * (l + run[j][1] + offset),
          ];
          quad(color, [pt(i - 1, 0), pt(i, 0), pt(i, 1), pt(i - 1, 1)], side !== dir);
        }
      };
      strip(front ? black : 0x840e24, cy - 0.061, cy + 0.053, 0);
      strip(front ? head : tail, cy + 0.009, cy + 0.032, 0.004);
      if (front) {
        face(silver, side * (w - 0.233), c + 0.136, 0.045, 0.112, 0.017, 0.009);
        face(black, side * (w - 0.234), cy - 0.137, 0.008, 0.156, 0.068, 0.018, 0.008);
      }
    }
  }
  wheels(s, mesh);
  const pieces = [];
  for (const { color, bevel, verts, polys } of batches.values()) {
    const data = D.meshes.new('Fleet');
    data.from_pydata(verts, [], polys);
    let result = data;
    if (bevel) {
      const obj = D.objects.new('Coachwork', data);
      C.collection.objects.link(obj);
      const mod = obj.modifiers.new('Rolled edges', 'BEVEL');
      mod.width = bevel;
      mod.segments = bevel >= 0.03 ? 3 : 1;
      C.view_layer.update();
      result = D.meshes.new_from_object(obj.evaluated_get(C.evaluated_depsgraph_get()));
    }
    result.calc_loop_triangles();
    const points = [],
      indices = [];
    for (const v of result.vertices) {
      const [x, y, z] = Array.from(v.co);
      points.push(...[x, z, -y].map((t) => Math.round(t * 1000)));
    }
    for (const tri of result.loop_triangles) indices.push(...Array.from(tri.vertices));
    pieces.push({ color, points, indices });
  }
  return pieces;
}

const code = buildSync({
  stdin: {
    contents: "export { TRAFFIC_CAR_SPECS } from './src/world/TrafficCarModels.ts'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'cjs',
  write: false,
}).outputFiles[0].text;
const specs = Function('module', code + ';return module.exports.TRAFFIC_CAR_SPECS')({});
const output = [];
for (const s of specs) {
  const reply = JSON.parse(
    execFileSync(
      'ba',
      [
        '--session',
        'bake-traffic',
        'script.run',
        '--rollback',
        '--code',
        `return (${build})(${JSON.stringify(s)},${wheels});`,
      ],
      { encoding: 'utf8', maxBuffer: 8000000 },
    ),
  );
  const parts = reply.result ?? JSON.parse(readFileSync(reply.result_file, 'utf8'));
  const groups = [[], [], []];
  for (const { color, points, indices } of parts) {
    const group = groups[color < 0 ? 0 : color > 0xffffff ? 2 : 1];
    for (let i = 0; i < indices.length; i += 3) {
      const tri = indices.slice(i, i + 3).map((j) => points.slice(3 * j, 3 * j + 3));
      const [p, q, t] = tri;
      const u = q.map((v, k) => v - p[k]),
        v = t.map((x, k) => x - p[k]);
      if (!u.some((x, k) => x * v[(k + 1) % 3] !== v[k] * u[(k + 1) % 3])) continue;
      for (const xyz of tri) {
        assert(
          xyz.every(Number.isInteger) &&
            xyz[1] >= 0 &&
            Math.abs(xyz[0]) <= s.width * 500 + 140 &&
            Math.abs(xyz[2]) <= s.length * 500 + 80,
        );
        group.push([...xyz, color]);
      }
    }
  }
  console.log(
    s.id,
    groups.map((g) => g.length / 3),
  );
  for (const group of groups) {
    const unique = new Map();
    const ids = group.map((v) => {
      const key = v.join(',');
      if (!unique.has(key)) unique.set(key, unique.size);
      return unique.get(key);
    });
    assert(unique.size < 65536 && ids.length < 65536);
    output.push(unique.size, ids.length);
    for (const key of unique.keys()) {
      const [x, y, z, color] = key.split(',').map(Number);
      output.push(x, y, z, color & 65535, (color >> 16) & 255);
    }
    output.push(...ids);
  }
}
writeFileSync('src/world/traffic.bin', new Uint16Array(output));
