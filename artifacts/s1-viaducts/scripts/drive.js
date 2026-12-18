// Body of the page script (make-drives.mjs wraps it with DRIVES and PLACES): the car is driven by
// the debug autopilot over and under each crossing, then NPC cars and villagers are sampled at each place.
const vv = window.__vv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (v) => Math.round(v * 10) / 10;
const drives = [];
for (const d of DRIVES) {
  const [a, b] = d.points;
  const heading = (Math.atan2(-(b[0] - a[0]), -(b[1] - a[1])) * 180) / Math.PI;
  await vv.apply({ vehicle: 'car', pos: [a[0], a[1], heading], time: 13, weather: 'clear' });
  vv.autopilot({ points: d.points, maxKmh: 70 });
  const track = [];
  const t0 = performance.now();
  let p = vv.pilot();
  while (!p.done && performance.now() - t0 < 90000) {
    const s = vv.state();
    track.push([r1(s.pos[0]), r1(s.pos[2]), r1(s.pos[1]), r1(s.terrainY), Math.round(s.speedKmh)]);
    await sleep(250);
    p = vv.pilot();
  }
  vv.autopilot(null);
  drives.push({ name: d.name, level: d.level, done: !!p.done, unsticks: p.unsticks ?? 0, seconds: Math.round((performance.now() - t0) / 1000), track });
}
const places = [];
for (const pl of PLACES) {
  // The watcher stands off every road: traffic stops for someone on the carriageway
  let stand = null;
  for (const [ox, oz] of [[60, 60], [85, 15], [15, 85], [-70, 60], [60, -70], [-80, -20], [100, 100]]) {
    await vv.apply({ vehicle: 'foot', pos: [pl.x + ox, pl.z + oz], time: 13, weather: 'clear' });
    const s = vv.state();
    if (!s.onRoad && s.pos[1] - s.terrainY < 1) { stand = [s.pos[0], s.pos[2]]; break; }
  }
  const cars = [];
  const people = [];
  for (let i = 0; i < 80; i++) {
    await sleep(500);
    for (const c of vv.traffic()) {
      if (Math.hypot(c.pos[0] - pl.x, c.pos[2] - pl.z) < 90) cars.push([i, r1(c.pos[0]), r1(c.pos[2]), r1(c.pos[1]), Math.round(c.speedKmh), c.waiting ? 1 : 0, c.road]);
    }
    if (i % 2 === 0) for (const v of vv.villagers(pl.x, pl.z, 200).near) people.push([i, r1(v.pos[0]), r1(v.pos[2]), r1(v.pos[1]), v.mode]);
  }
  places.push({ name: pl.name, stand, x: pl.x, z: pl.z, cars, people, villagers: vv.villagers(pl.x, pl.z, 200).count });
}
return { drives, places, nan: vv.nanCheck(), frozen: vv.frozen().drift };
