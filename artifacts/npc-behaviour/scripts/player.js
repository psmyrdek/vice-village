// How NPCs take the player: standing beside people, blocking a lane, riding slowly, on the wrong side, a knock.
(async () => {
  const idle = { throttle: 0, brake: 0, steer: 0, handbrake: true, sprint: false };
  const out = {};
  const st = () => __vv.state();
  const hd = (deg) => { const h = deg * Math.PI / 180; return [-Math.sin(h), -Math.cos(h)]; };
  const OFF = { weather: 'clear', time: 15 };
  // 1. The car beside people
  await __vv.apply({ ...OFF, vehicle: 'car', pos: [-12, 14, 200], snap: true });
  let p = __vv.villagers(undefined, undefined, 38).near.filter((v) => ['chat', 'walk', 'stand', 'sit'].includes(v.mode)).sort((a, b) => (b.mode === 'chat') - (a.mode === 'chat'))[0];
  if (p) await __vv.apply({ pos: [p.pos[0] + 4.5, p.pos[2] + 2, 20] });
  const acts = {}, was = new Map(); let near = 0, n = 0;
  for (let k = 0; k < 3; k++) await __vv.drive((s) => { if (s >= 1500) return null; const v = __vv.villagers(undefined, undefined, 14).near; near += v.length; n++; for (const q of v) { if (q.act && was.get(q.id) !== q.act) acts[q.act] = (acts[q.act] ?? 0) + 1; was.set(q.id, q.act); } return idle; }, 30, 60);
  out.besideCar = { seconds: 150, peopleNear: +(near / n).toFixed(1), acts };
  // 2..5: find a car and meet it on its road
  const lane = async (ahead, vehicle, flip) => {
    for (let t = 0; t < 80; t++) {
      const me = st().pos;
      const c = __vv.traffic().filter((c) => c.speedKmh > 25).map((c) => ({ c, x: c.way[ahead][0], z: c.way[ahead][1], h: c.way[ahead][2] })).find(({ x, z }) => Math.hypot(x - me[0], z - me[2]) < 230);
      if (c) return c;
      await __vv.drive((s) => (s < 30 ? idle : null), 30, 30);
    }
    return null;
  };
  const scenario = async (name, ahead, vehicle, flip, secs, input, speed) => {
    const base = __vv.trafficStats();
    const c = await lane(ahead, vehicle, flip);
    if (!c) { out[name] = 'no car'; return; }
    // Placing the mover far away respawns traffic: stay on this car's road by moving in steps under 250 m
    await __vv.apply({ vehicle, pos: [c.x, c.z, (c.h + (flip ? 180 : 0)) % 360], settleFrames: 1 });
    if (speed) __vv.rollingStart(speed);
    const r = { minGap: 99, minBehindSpeed: 99, maxDecel: 0, passing: 0, hazards: 0, passedBy: 0, firstHonk: null, trace: [] }; const prev = new Map(); const side = new Map(); const h0 = __vv.trafficStats().honks;
    await __vv.drive((s) => {
      if (s >= secs * 30) return null;
      const me = __vv.snapshot ? st() : st(); const px = me.pos[0], pz = me.pos[2];
      const ts = __vv.trafficStats(); r.passing = Math.max(r.passing, ts.passing); r.hazards = Math.max(r.hazards, ts.hazards); if (ts.honks > h0 && r.firstHonk === null) r.firstHonk = +(s / 30).toFixed(1);
      const f = hd(me.headingDeg);
      __vv.traffic().forEach((o) => {
        const dx = o.pos[0] - px, dz = o.pos[2] - pz, d = Math.hypot(dx, dz), key = o.model; if (d > 30) return;
        const of = hd(o.headingDeg), a = -(dx * of[0] + dz * of[1]), l = Math.abs(-dx * -of[1] + -dz * of[0]);
        if (a > 0 && l < 1.8) { r.minGap = Math.min(r.minGap, a - 2.2 - (vehicle === 'car' ? 2.2 : 0.9)); r.minBehindSpeed = Math.min(r.minBehindSpeed, o.speedKmh); }
        const was = side.get(key); if (was > 0 && a < -2) r.passedBy++; side.set(key, a);
      });
      if (s % 45 === 0) { const b = __vv.traffic().map((o) => { const of = hd(o.headingDeg), dx = px - o.pos[0], dz = pz - o.pos[2]; return { a: dx * of[0] + dz * of[1], l: dx * -of[1] + dz * of[0], v: o.speedKmh }; }).filter((o) => Math.abs(o.l) < 5 && o.a > -12 && o.a < 60).sort((x, y) => x.a - y.a)[0]; r.trace.push(b ? `${b.a.toFixed(1)}/${b.l.toFixed(1)}/${b.v.toFixed(0)}` : '-'); }
      return input;
    }, 30, 30);
    r.trace = r.trace.join(' ');
    r.honks = __vv.trafficStats().honks - h0; for (const k of ['minGap', 'minBehindSpeed']) r[k] = +r[k].toFixed(1);
    out[name] = r;
  };
  await scenario('standingInLane', 1, 'car', false, 40, idle);
  await scenario('standingOnFoot', 2, 'foot', false, 30, { ...idle, handbrake: false });
  await scenario('slowBike', 1, 'roadbike', false, 25, { throttle: 0.25, brake: 0, steer: 0, handbrake: false, sprint: false }, 4);
  await scenario('headOn', 2, 'car', true, 6, { throttle: 0.3, brake: 0, steer: 0, handbrake: false, sprint: false }, 8);
  return out;
})()
