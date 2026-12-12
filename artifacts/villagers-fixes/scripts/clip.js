// Bug 2: villagers inside or crossing solid colliders. Run with
//   npm run shot -- --state --vehicle foot --eval @artifacts/villagers-fixes/scripts/clip.js
// Per place, about 3 x 40 s on foot: day (14:00), evening (21:00, the spots close and people
// leave them) and a storm at 14:00 (people leave the open-air spots), sampled every 5 frames.
// Every non-seated villager is tested against the static boxes (__vv.colliders: buildings,
// trees, posts, fences, furniture) and the guardrail segments (label `barrier ax,az>bx,bz`):
//   inside   - a sample whose position lies inside a box / within the rail's half thickness
//   crossing - the step since the previous sample enters or passes through a box / a rail
// Seated villagers sit on furniture that is itself a collider and are left out; someone who got
// up from a seat inside a solid (a bus shelter's bench: the shelter is one box) and is still
// inside that same box on the way out is counted apart as `seatExit`, not as a clip.
(async () => {
  const vv = window.__vv;
  const places = [
    ['core-centre', [-12, 14, 200]],
    ['core-staszica', [-337, 240, 37]],
    ['zywiec-sienkiewicza', [1927, 2366, 187]],
    ['pietrzykowice', [-883, 2385, 203]],
    ['tresna', [2869, -2370, 117]],
    ['oczkow', [4158, -597, 126]],
  ];
  const phases = [
    { time: 14, weather: 'clear' },
    { time: 21, weather: 'clear' },
    { time: 14, weather: 'storm' },
  ];
  const SAMPLES = 160; // x 5 frames = 800 frames per phase
  const segHit = (x0, z0, x1, z1, b) => {
    // Liang-Barsky: does the segment touch the box's interior?
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dz = z1 - z0;
    const clip = (p, q) => {
      if (Math.abs(p) < 1e-12) return q > 0;
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
      return true;
    };
    const e = 0.02; // shrink a hair: touching the face is not a crossing
    return clip(-dx, x0 - (b.minX + e)) && clip(dx, b.maxX - e - x0) && clip(-dz, z0 - (b.minZ + e)) && clip(dz, b.maxZ - e - z0) && t0 <= t1;
  };
  const segSeg = (ax, az, bx, bz, cx, cz, dx, dz) => {
    const o = (px, pz, qx, qz, rx, rz) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
    return o(ax, az, bx, bz, cx, cz) !== o(ax, az, bx, bz, dx, dz) && o(cx, cz, dx, dz, ax, az) !== o(cx, cz, dx, dz, bx, bz);
  };
  const ptSeg = (x, z, b) => {
    const dx = b.bx - b.ax, dz = b.bz - b.az;
    const t = Math.max(0, Math.min(1, ((x - b.ax) * dx + (z - b.az) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(x - b.ax - dx * t, z - b.az - dz * t);
  };
  const out = {};
  const total = { samples: 0, inside: 0, crossings: 0, villagersInside: 0 };
  for (const [name, pos] of places) {
    const res = { samples: 0, inside: 0, crossings: 0, seatExit: 0, villagers: 0, byLabel: {}, byMode: {}, examples: [] };
    const bad = new Set();
    const seen = new Set();
    for (const ph of phases) {
      await vv.apply({ vehicle: 'foot', pos, snap: true, time: ph.time, weather: ph.weather });
      vv.villagers('clear');
      await vv.frames(60);
      const st = vv.state();
      const mx = st.pos[0], mz = st.pos[2];
      let boxes = [], rails = [];
      const loadSolids = () => {
        boxes = [];
        rails = [];
        for (const c of vv.colliders(mx, mz, 220)) {
          if (c.label === 'villager' || c.label === 'Traffic') continue;
          const m = /^barrier (-?[\d.]+),(-?[\d.]+)>(-?[\d.]+),(-?[\d.]+)/.exec(c.label);
          if (m) rails.push({ ax: +m[1], az: +m[2], bx: +m[3], bz: +m[4], ht: 0.12 });
          else if (c.maxX - c.minX < 300 && c.maxZ - c.minZ < 300) boxes.push(c);
        }
      };
      loadSolids();
      const prev = new Map();
      const seat = new Map(); // id -> where they sat
      for (let k = 0; k < SAMPLES; k++) {
        await vv.frames(5);
        if (k % 40 === 39) loadSolids();
        const v = vv.villagers(mx, mz, 200);
        for (const p of v.near) {
          seen.add(p.id);
          const x = p.pos[0], z = p.pos[2];
          const last = prev.get(p.id);
          prev.set(p.id, [x, z]);
          if (p.mode === 'sit') {
            seat.set(p.id, [x, z]);
            continue;
          }
          const sat = seat.get(p.id);
          const holds = (b) => sat && sat[0] > b.minX && sat[0] < b.maxX && sat[1] > b.minZ && sat[1] < b.maxZ;
          res.samples++;
          let hitIn = null, hitX = null;
          for (const b of boxes) {
            if (x < b.minX - 3 && (!last || last[0] < b.minX - 3)) continue;
            if (x > b.maxX + 3 && (!last || last[0] > b.maxX + 3)) continue;
            if (z < b.minZ - 3 && (!last || last[1] < b.minZ - 3)) continue;
            if (z > b.maxZ + 3 && (!last || last[1] > b.maxZ + 3)) continue;
            const isIn = x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ;
            const isX = !isIn && last && Math.hypot(x - last[0], z - last[1]) < 3 && segHit(last[0], last[1], x, z, b);
            if ((isIn || isX) && holds(b)) {
              res.seatExit++;
              continue;
            }
            if (isIn) hitIn = hitIn ?? b.label ?? 'box';
            else if (isX) hitX = hitX ?? b.label ?? 'box';
          }
          for (const r of rails) {
            if (ptSeg(x, z, r) < r.ht) hitIn = hitIn ?? 'guardrail';
            else if (last && Math.hypot(x - last[0], z - last[1]) < 3 && segSeg(last[0], last[1], x, z, r.ax, r.az, r.bx, r.bz)) hitX = hitX ?? 'guardrail';
          }
          if (hitIn) res.inside++;
          if (hitX) res.crossings++;
          const lab = hitIn ?? hitX;
          if (lab) {
            bad.add(p.id);
            const key = lab.replace(/^barrier.*/, 'guardrail');
            res.byLabel[key] = (res.byLabel[key] || 0) + 1;
            res.byMode[p.mode] = (res.byMode[p.mode] || 0) + 1;
            if (res.examples.length < 8) res.examples.push({ id: p.id, mode: p.mode, spot: p.spot, pos: [x, z], from: last, what: lab, how: hitIn ? 'inside' : 'crossing', phase: `${ph.time}h ${ph.weather}` });
          }
        }
      }
    }
    res.villagers = seen.size;
    res.villagersInvolved = bad.size;
    out[name] = res;
    total.samples += res.samples;
    total.inside += res.inside;
    total.crossings += res.crossings;
    total.villagersInside += bad.size;
  }
  out.total = total;
  return JSON.stringify(out);
})();
