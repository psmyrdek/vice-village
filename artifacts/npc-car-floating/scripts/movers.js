(async () => {
  // Every mover put down on ul. Łączki under the DW 945/946 viaduct (and on the viaduct over it):
  // its height against the ground, then the NPC cars passing there.
  const vv = window.__vv;
  const spots = { under: [637.1, 3094.0], deck: [700.0, 3080.6] };
  const out = { movers: [], npc: [] };
  for (const [where, [x, z]] of Object.entries(spots)) {
    for (const vehicle of ['car', 'roadbike', 'mtb', 'foot']) {
      await vv.apply({ pos: [x, z], snap: true, vehicle, time: 17, weather: 'clear' });
      await vv.frames(30);
      const s = vv.state();
      out.movers.push({ where, vehicle, pos: s.pos, ground: +vv.ground(s.pos[0], s.pos[2]).toFixed(2), aboveGround: +(s.pos[1] - vv.ground(s.pos[0], s.pos[2])).toFixed(2) });
    }
  }
  // Driven through: every mover along ul. Łączki under the viaduct (and the car along the viaduct),
  // highest height over the drawn ground on the way
  const laczki = [[629.5, 3066.8], [635.5, 3088.3], [639.7, 3103.6], [641.9, 3111], [643.5, 3125.8]];
  const viaduct = [[860, 3038.2], [700, 3080], [580, 3110.9]];
  out.drives = [];
  for (const [route, pts, vehicles] of [['laczki', laczki, ['car', 'roadbike', 'mtb', 'foot']], ['viaduct', viaduct, ['car']]]) {
    for (const vehicle of vehicles) {
      const [sx, sz] = pts[0];
      const h = Math.atan2(-(pts[1][0] - sx), -(pts[1][1] - sz)) * 180 / Math.PI;
      await vv.apply({ pos: [sx, sz, h], vehicle, time: 17, weather: 'clear' });
      await vv.frames(10);
      vv.autopilot({ points: pts, maxKmh: vehicle === 'car' ? 40 : undefined });
      let maxAbove = -Infinity, minAbove = Infinity, frames = 0, at = null;
      while (frames < 1500 && !(vv.pilot()?.done)) {
        await vv.frames(3); frames += 3;
        const s = vv.state();
        const a = s.pos[1] - vv.ground(s.pos[0], s.pos[2]);
        if (a > maxAbove) { maxAbove = a; at = s.pos; }
        minAbove = Math.min(minAbove, a);
      }
      vv.autopilot(null);
      out.drives.push({ route, vehicle, frames, end: vv.state().pos, maxAboveGround: +maxAbove.toFixed(2), minAboveGround: +minAbove.toFixed(2), at });
    }
  }
  // NPC cars near the underpass over ~40 s
  await vv.apply({ pos: [630, 3060], snap: true, vehicle: 'foot', time: 17, weather: 'clear' });
  for (let k = 0; k < 160; k++) {
    await vv.frames(15);
    for (const c of vv.traffic()) {
      if (Math.hypot(c.pos[0] - 637, c.pos[2] - 3094) > 25) continue;
      out.npc.push({ model: c.model, road: c.road, x: +c.pos[0].toFixed(1), y: +c.pos[1].toFixed(2), z: +c.pos[2].toFixed(1), ground: +vv.ground(c.pos[0], c.pos[2]).toFixed(2), wheelGap: c.wheelGap, drawn: c.drawn });
    }
  }
  return out;
})()
