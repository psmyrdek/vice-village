// Behaviour check for the villagers (src/world/Villagers.ts). Run with
//   npm run shot -- --state --eval @artifacts/village-life/scripts/check.js
// Phase 1: on foot in the village centre for 25 s: nobody in the water, nobody inside an NPC car,
// modes seen, crossings. Phase 2: the car driven at ~45 km/h down ul. Beskidzka through them:
// closest approach of any villager to the car's centre, dodges seen. Then frozen-matrix drift.
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { foot: {}, drive: {} };

  await vv.apply({ vehicle: 'foot', pos: [-12, 14, 200], snap: true, time: 11, weather: 'clear' });
  const modes = {};
  let inWater = 0, inCar = 0, samples = 0, crossing = 0, minCount = 1e9, maxCount = 0, offPavementOnPavementStreet = 0;
  const crossers = new Set();
  const t0 = performance.now();
  while (performance.now() - t0 < 25000) {
    const v = vv.villagers(-12, 14, 250);
    const cars = vv.traffic();
    minCount = Math.min(minCount, v.count);
    maxCount = Math.max(maxCount, v.count);
    for (const p of v.near) {
      samples++;
      modes[p.mode] = (modes[p.mode] || 0) + 1;
      if (p.water) inWater++;
      if (p.mode === 'cross') crossers.add(p.id);
      for (const c of cars) if (Math.hypot(c.pos[0] - p.pos[0], c.pos[2] - p.pos[2]) < 1.0) inCar++;
    }
    await sleep(250);
  }
  out.foot = { minCount, maxCount, samples, modes, inWater, insideNpcCar: inCar, crossersSeen: crossers.size };

  // Drive through
  await vv.apply({ vehicle: 'car', pos: [6, -12, 0], snap: true });
  await sleep(500);
  vv.autopilot({ points: [[0, 0], [61, -122], [123, -244.6]], maxKmh: 45 });
  let minD = 1e9, dodges = new Set(), startled = 0;
  const t1 = performance.now();
  while (performance.now() - t1 < 22000) {
    const s = vv.state();
    const v = vv.villagers(s.pos[0], s.pos[2], 30);
    for (const p of v.near) {
      if (p.mode === 'sit') continue;
      minD = Math.min(minD, Math.hypot(p.pos[0] - s.pos[0], p.pos[2] - s.pos[2]));
      if (p.mode === 'dodge') dodges.add(p.id);
    }
    if (vv.pilot().done) break;
    await sleep(100);
  }
  vv.autopilot(null);
  out.drive = { closestToCarCentre: Math.round(minD * 100) / 100, dodgers: dodges.size, pilot: vv.pilot() };
  out.frozen = vv.frozen().drift;
  out.state = vv.state().villagers;
  return JSON.stringify(out);
})();
