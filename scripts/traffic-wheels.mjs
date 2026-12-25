// Inlined in the Baku script. Spin a tyre cross-section about X, then add a
// dished alloy face. The wheel centre and contact patch match the distant mesh.
export function wheels(spec, mesh) {
  // Rim radius / tyre radius, spoke count, half-width at the rim, sweep (radians).
  const [rim, spokes, width, sweep] = {
    hatchback: [0.66, 5, 0.14, 0.13],
    sedan: [0.69, 10, 0.07, 0.05],
    kombi: [0.65, 7, 0.11, 0],
    suv: [0.66, 6, 0.17, 0.08],
    city: [0.61, 4, 0.23, -0.12],
    van: [0.56, 8, 0.23, 0],
  }[spec.id];
  const r = spec.wheelRadius;
  const alloy = spec.id === 'van' ? 0x92989c : spec.id === 'suv' ? 0xb7c0ca : 0xe2e6e9;
  const shadow = 0x3e454c;
  const pieces = new Map();
  for (const axle of [spec.frontAxle, spec.rearAxle]) {
    for (const sign of [-1, 1]) {
      const point = (offset, radius, angle) => [
        sign * (spec.width / 2 - 0.0875 + offset),
        r * (1 + radius * Math.cos(angle)),
        axle - spec.length / 2 + r * radius * Math.sin(angle),
      ];
      function add(color, points, faces) {
        if (!pieces.has(color)) pieces.set(color, { points: [], faces: [] });
        const part = pieces.get(color);
        const base = part.points.length;
        part.points.push(...points);
        for (const face of faces) {
          const indices = face.map((n) => n + base);
          part.faces.push(sign > 0 ? indices : indices.reverse());
        }
      }
      function turn(steps, profile, back, front) {
        const circle = Array.from({ length: steps }, (_, i) => i);
        let last;
        for (const [offset, radius, color] of profile) {
          const ring = circle.map((i) => point(offset, radius, (i * 2 * Math.PI) / steps));
          if (last) {
            add(
              color,
              last.concat(ring),
              circle.map((i) => {
                const next = (i + 1) % steps;
                return [i, next, next + steps, i + steps];
              }),
            );
          } else if (back) add(back, ring, [circle.slice().reverse()]);
          last = ring;
        }
        add(front, last, [circle]);
      }
      turn(
        20,
        [
          [-0.103, 0.92],
          [-0.08, 1, 0x202126],
          [0.078, 1, 0x17181a],
          [0.099, 0.93, 0x292a2c],
          [0.106, rim + 0.08, 0x202125],
          [0.099, rim, 0x17181a],
          [0.098, rim - 0.055, alloy],
          [0.064, rim - 0.08, shadow],
        ],
        0x141619,
        0x262b30,
      );
      for (let i = 0; i < spokes; i++) {
        const a = (i * 2 * Math.PI) / spokes;
        const root = (Math.PI * 0.77) / spokes;
        const corners = [
          [0.16, a - root],
          [rim - 0.032, a + sweep - width],
          [rim - 0.032, a + sweep + width],
          [0.16, a + root],
        ];
        const top = corners.map(([rad, angle]) => point(rad < rim / 2 ? 0.089 : 0.1, rad, angle));
        const base = corners.map(([rad, angle]) => point(0.063, rad, angle));
        add(alloy, top, [[0, 1, 2, 3]]);
        add(shadow, top.concat(base), [
          [0, 4, 5, 1],
          [2, 6, 7, 3],
        ]);
      }
      turn(
        12,
        [
          [0.063, 0.2],
          [0.091, 0.2, shadow],
          [0.101, 0.16, alloy],
          [0.101, 0.094, 0x868f98],
        ],
        null,
        0x1d2127,
      );
    }
  }
  for (const [color, part] of pieces) mesh(color, part.points, part.faces);
}
