// Drives the car straight at the people chatting outside the Mini Market (40 km/h): they must
// jump out of the way (mode 'dodge'), never end up under the car, and never land in water.
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await vv.apply({ vehicle: 'foot', pos: [-12, 14, 200], snap: true, time: 11, weather: 'clear' });
  await sleep(800);
  const group = vv.villagers(-12, 14, 60).near.filter((p) => p.spot && p.spot.startsWith('chat:node-10101447332'));
  if (!group.length) return JSON.stringify({ error: 'no group', list: vv.villagers(-12, 14, 60).near.map((p) => p.spot) });
  const gx = group.reduce((a, p) => a + p.pos[0], 0) / group.length;
  const gz = group.reduce((a, p) => a + p.pos[2], 0) / group.length;
  // Start on the street ~30 m away, aim through the group and beyond
  await vv.apply({ vehicle: 'car', pos: [gx + 22, gz - 20], snap: true });
  await sleep(300);
  const sx = vv.state().pos[0], sz = vv.state().pos[2];
  const ids = new Set(group.map((p) => p.id));
  vv.autopilot({ points: [[sx, sz], [gx, gz], [gx + (gx - sx), gz + (gz - sz)]], maxKmh: 40, lookScale: 0.5 });
  let minD = 1e9, dodged = new Set(), water = 0, maxKmh = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < 9000) {
    const s = vv.state();
    maxKmh = Math.max(maxKmh, s.speedKmh);
    for (const p of vv.villagers(s.pos[0], s.pos[2], 40).near) {
      if (!ids.has(p.id)) continue;
      minD = Math.min(minD, p.d);
      if (p.mode === 'dodge') dodged.add(p.id);
      if (p.water) water++;
    }
    await sleep(60);
  }
  vv.autopilot(null);
  return JSON.stringify({ start: [Math.round(sx), Math.round(sz)], target: [Math.round(gx), Math.round(gz)], end: vv.state().pos, group: group.length, dodged: dodged.size, closestToCarCentre: Math.round(minD * 100) / 100, water, maxKmh: Math.round(maxKmh) });
})();
