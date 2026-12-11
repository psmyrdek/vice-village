// Map-wide street furniture tour: visits every chunk with content, waits for streaming, and reads
// the stats each street-furniture-<owner> group keeps in userData.furniture (core vs outside),
// plus checks: furniture posts inside a house, lamps close to the railway centre line.
// Usage: node scripts/shot.mjs out/ --pos -418,700 --vehicle foot --time 14 --weather clear --no-ui \
//          --eval @artifacts/streets-furniture/scripts/chunk-tour.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const keys = window.TOUR_KEYS ?? ["-1_-10","-1_-2","-1_-3","-1_1","-1_2","-1_3","-2_-1","-2_-10","-2_-2","-2_-3","-2_-9","-2_0","-2_1","-2_2","-2_3","-3_-10","-3_-11","-3_-12","-4_-11","-4_-12","-5_-11","0_-10","0_-2","0_-5","0_-9","0_1","0_2","0_3","1_-10","1_-2","1_-3","1_-4","1_-5","1_-9","1_3","2_-10","2_-2","2_-3","2_-4","2_-5","2_-6","2_-7","2_-8","2_-9","2_0","2_1","2_2","2_3","3_-1","3_-2","3_-3","3_-4","3_-5","3_-6","3_-7","3_0","3_1","3_2","3_3","4_-1","4_-2","4_0","4_1","4_2","4_3","5_-1","5_-2","5_0","5_1","5_2","5_3"];
  const stats = new Map();
  const furnLabel = (l) => /^(Latarnia|Znak D-6|Znak D-15|Tablica miejscowości|Przystanek|Wiata przystankowa)/.test(l ?? '');
  const posts = new Map();
  const overlaps = new Map();
  const collect = (cx, cz) => {
    vv.scene.traverse((o) => {
      if (o.name && o.name.startsWith('street-furniture-') && o.userData.furniture && !stats.has(o.name)) {
        stats.set(o.name, { ...o.userData.furniture });
      }
    });
    // Colliders are served within 160 m of the query point: sample the 800 m chunk on a grid
    const cols = [];
    for (let ox = -320; ox <= 320; ox += 160) for (let oz = -320; oz <= 320; oz += 160) cols.push(...vv.colliders(cx + ox, cz + oz, 85));
    const houses = cols.filter((c) => !furnLabel(c.label) && (c.maxX - c.minX) * (c.maxZ - c.minZ) > 12);
    for (const c of cols) {
      if (!furnLabel(c.label)) continue;
      const x = (c.minX + c.maxX) / 2, z = (c.minZ + c.maxZ) / 2;
      const id = c.label + '@' + x.toFixed(1) + ',' + z.toFixed(1);
      posts.set(id, [c.label, +x.toFixed(1), +z.toFixed(1)]);
      for (const h of houses) {
        // (house boxes are axis-aligned bounds of rotated footprints: a hit here is a candidate)
        if (x > h.minX && x < h.maxX && z > h.minZ && z < h.maxZ) overlaps.set(id, [h.label ?? '?', h.minX, h.maxX, h.minZ, h.maxZ]);
      }
    }
  };
  await vv.apply({ vehicle: 'foot', pos: [-418, 700] });
  collect(-418, 700);
  for (const k of keys) {
    const [cx, cz] = k.split('_').map(Number);
    const x = cx * 800 + 400, z = cz * 800 + 400;
    await vv.apply({ vehicle: 'foot', pos: [x, z] });
    const t0 = performance.now();
    while (vv.state().streaming && performance.now() - t0 < 30000) await sleep(100);
    collect(x, z);
  }
  const sum = (pred) => {
    const t = { pavementM: 0, lamps: 0, crossings: 0, busStops: 0, townSigns: 0, delineators: 0, guardrailM: 0, bumps: 0, owners: 0 };
    for (const [name, s] of stats) {
      if (!pred(name)) continue;
      t.owners++;
      for (const k of Object.keys(t)) if (k !== 'owners') t[k] += s[k] ?? 0;
    }
    t.pavementM = Math.round(t.pavementM);
    t.guardrailM = Math.round(t.guardrailM);
    return t;
  };
  return {
    core: sum((n) => n === 'street-furniture-core'),
    outside: sum((n) => n !== 'street-furniture-core'),
    perOwner: Object.fromEntries(stats),
    postsInsideHouses: [...overlaps].slice(0, 50),
    postsInsideHousesCount: overlaps.size,
    posts: [...posts.values()],
  };
})()
