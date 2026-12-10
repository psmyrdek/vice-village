// Numbers at every core bridge (npm run shot -- --state --eval @artifacts/fix-core-bridges/probe.js)
(async () => {
  const md = await import('/src/world/mapData.ts');
  const T = __vv.THREE;
  const rc = new T.Raycaster();
  rc.camera = __vv.camera;
  const r2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
  // Topmost rendered surface straight down at (x, z), skipping the mover and sprites
  const top = (x, z) => {
    rc.set(new T.Vector3(x, 300, z), new T.Vector3(0, -1, 0));
    const hs = rc.intersectObjects(__vv.scene.children, true).filter((h) => h.object.visible !== false && h.object.isMesh && !h.object.isInstancedMesh);
    return hs.slice(0, 3).map((h) => `${h.point.y.toFixed(2)}:${h.object.geometry?.type ?? ''}${h.object.material?.transparent ? '/water' : ''}`);
  };
  const out = {};
  for (const b of md.ZARZECZE_BRIDGES) {
    const p0 = b.points[0];
    const p1 = b.points[b.points.length - 1];
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len;
    // River crossing on the axis
    let cross = null;
    for (const river of md.BASIN_RIVERS) {
      const rp = river.points;
      for (let r = 0; r < rp.length - 1; r++) {
        const [cx, cz] = rp[r];
        const ex = rp[r + 1][0] - cx, ez = rp[r + 1][1] - cz;
        const den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((cx - p0[0]) * ez - (cz - p0[1]) * ex) / den;
        const u = ((cx - p0[0]) * dz - (cz - p0[1]) * dx) / den;
        if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        const el = Math.hypot(ex, ez);
        const x = p0[0] + dx * t, z = p0[1] + dz * t;
        const water = md.riverWaterSurfaceY(x, z, -ez / el, ex / el, md.riverWaterHalfWidth(river));
        const deck = b.kind === 'road' ? md.getBridgeDeckHeight(x, z) : null;
        cross = { river: river.name, t: r2(t), x: r2(x), z: r2(z), channelFloor: r2(md.getTerrainHeight(x, z)), water: r2(water), deck: r2(deck), clearance: deck === null ? null : r2(deck - water), top: top(x, z) };
      }
    }
    const along = [];
    for (let s = -12; s <= len + 12.01; s += len / 8 > 3 ? len / 8 : 3) {
      const x = p0[0] + ux * s, z = p0[1] + uz * s;
      along.push({ s: r2(s), x: r2(x), z: r2(z), terrain: r2(md.getTerrainHeight(x, z)), ground: r2(__vv.ground(x, z)), deck: r2(md.getBridgeDeckHeight(x, z)), road: r2(md.getRoadSurfaceHeight(x, z)), top: top(x, z) });
    }
    out[`${b.name} (${b.kind}) ${b.id}`] = { len: r2(len), headingDeg: r2((Math.atan2(-ux, -uz) * 180) / Math.PI), cross, along };
  }
  // Movers standing on each road bridge: start, middle, end of the deck
  const movers = {};
  for (const vehicle of ['car', 'roadbike', 'mtb', 'foot']) {
    for (const b of md.ZARZECZE_BRIDGES.filter((q) => q.kind === 'road')) {
      const p0 = b.points[0];
      const p1 = b.points[b.points.length - 1];
      const hd = (Math.atan2(-(p1[0] - p0[0]), -(p1[1] - p0[1])) * 180) / Math.PI;
      const row = [];
      for (const t of [0.1, 0.5, 0.9]) {
        const x = p0[0] + (p1[0] - p0[0]) * t, z = p0[1] + (p1[1] - p0[1]) * t;
        const st = await __vv.apply({ vehicle, pos: [x, z, hd], settleFrames: 20 });
        const deck = md.getBridgeDeckHeight(st.pos[0], st.pos[2]);
        row.push({ t, y: st.pos[1], deck: r2(deck), yMinusDeck: r2(st.pos[1] - deck), inWater: st.inWater });
      }
      movers[`${vehicle} @ ${b.name}`] = row;
    }
  }
  out.movers = movers;
  out.frozen = __vv.frozen();
  out.signAudit = await __vv.signAudit();
  return out;
})()
