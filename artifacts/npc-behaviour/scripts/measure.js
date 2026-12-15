// How NPCs get on with each other: 3 x 55 s of the street round the player's standing vehicle.
// node scripts/shot.mjs <out>/ --scenes artifacts/npc-behaviour/measure.json --eval @artifacts/npc-behaviour/scripts/measure.js
(async () => {
  const HZ = 30, L = 2.15, W = 0.88;
  const m = { carSeconds: 0, speedSum: 0, standing: 0, hardBrakes: 0, maxDecel: 0, maxAccel: 0, carOverlapS: 0, carOnPersonS: 0, waits: 0, crossed: 0, gaveUp: 0, bodyOverlapS: 0, personSeconds: 0, modes: {} };
  let prev = [], prevMode = new Map();
  const corners = (c) => { const h = c.headingDeg * Math.PI / 180, f = [-Math.sin(h), -Math.cos(h)], r = [Math.cos(h), -Math.sin(h)]; return { x: c.pos[0], z: c.pos[2], y: c.pos[1], f, r }; };
  const hit = (a, b) => { // separating axes of two boxes
    for (const ax of [a.f, a.r, b.f, b.r]) {
      const d = Math.abs((b.x - a.x) * ax[0] + (b.z - a.z) * ax[1]);
      const e = (o) => L * Math.abs(o.f[0] * ax[0] + o.f[1] * ax[1]) + W * Math.abs(o.r[0] * ax[0] + o.r[1] * ax[1]);
      if (d > e(a) + e(b)) return false;
    }
    return true;
  };
  for (let run = 0; run < 3; run++) {
    prev = [];
    await __vv.drive((step) => {
      if (step >= 55 * HZ) return null;
      const cars = __vv.traffic(), vs = __vv.villagers().near;
      if (step > 5 * HZ) {
        for (const c of cars) {
          m.carSeconds += 1 / HZ; m.speedSum += c.speedKmh / HZ; if (c.speedKmh < 1) m.standing += 1 / HZ;
          const p = prev.find((q) => q.model === c.model && Math.hypot(q.pos[0] - c.pos[0], q.pos[2] - c.pos[2]) < 1);
          if (p) { const a = (c.speedKmh - p.speedKmh) / 3.6 * HZ; if (a < -7) m.hardBrakes++; m.maxDecel = Math.min(m.maxDecel, a); m.maxAccel = Math.max(m.maxAccel, a); }
        }
        const bs = cars.map(corners);
        for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) if (Math.abs(bs[i].x - bs[j].x) < 6 && Math.abs(bs[i].z - bs[j].z) < 6 && Math.abs(bs[i].y - bs[j].y) < 2 && hit(bs[i], bs[j])) m.carOverlapS += 1 / HZ;
        for (const v of vs) {
          m.personSeconds += 1 / HZ; m.modes[v.mode] = (m.modes[v.mode] ?? 0) + 1 / HZ;
          const was = prevMode.get(v.id);
          if (v.mode === 'waitCross' && was !== 'waitCross') m.waits++;
          if (was === 'waitCross' && v.mode === 'cross') m.crossed++;
          if (was === 'waitCross' && v.mode === 'walk') m.gaveUp++;
          for (const b of bs) { const dx = v.pos[0] - b.x, dz = v.pos[2] - b.z; if (Math.abs(dx * b.f[0] + dz * b.f[1]) < L && Math.abs(dx * b.r[0] + dz * b.r[1]) < W && Math.abs(v.pos[1] - b.y) < 2) m.carOnPersonS += 1 / HZ; }
          for (const o of vs) if (o.id > v.id && Math.hypot(o.pos[0] - v.pos[0], o.pos[2] - v.pos[2]) < 0.3) m.bodyOverlapS += 1 / HZ;
        }
      }
      prevMode = new Map(vs.map((v) => [v.id, v.mode]));
      prev = cars;
      return { throttle: 0, brake: 0, steer: 0, handbrake: true, sprint: false };
    }, HZ, 30);
  }
  const r = (x) => Math.round(x * 100) / 100;
  for (const k of Object.keys(m)) if (typeof m[k] === 'number') m[k] = r(m[k]);
  for (const k of Object.keys(m.modes)) m.modes[k] = r(m.modes[k]);
  return { ...m, meanKmh: r(m.speedSum / m.carSeconds), standingShare: r(m.standing / m.carSeconds), stats: __vv.trafficStats(), };
})()
