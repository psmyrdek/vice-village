(async () => {
  // Every place where a road crosses a bridge it is not on: under a road deck's footprint
  // (crossing it, not along it), or through a road or rail bridge's guard rail. For each, the
  // height of the deck / rail foot over the ground the road lies on.
  const m = await import('/src/world/mapData.ts');
  const idx = (await import('/src/world/basinRoadIndex.json')).default;
  const roads = [
    ...m.OSM_POLYLINES.map((r) => ({ name: r.name, pts: r.points })),
    ...idx.map((r) => ({ name: r[0], pts: r[2] })),
  ];
  const decks = new Map(), rails = new Map();
  for (const r of roads) {
    const P = r.pts;
    for (let i = 0; i + 1 < P.length; i++) {
      const [ax, az] = P[i], [bx, bz] = P[i + 1];
      const L = Math.hypot(bx - ax, bz - az); if (L < 0.01) continue;
      const dx = (bx - ax) / L, dz = (bz - az) / L;
      for (let s = 0; s <= L; s += 1) {
        const x = ax + dx * s, z = az + dz * s, g = m.getTerrainHeight(x, z);
        const deck = m.getBridgeDeckHeight(x, z);
        if (deck !== null && m.getBridgeDeckAlong(x, z, dx, dz) === null) {
          const w = decks.get(r.name); if (!w || deck - g > w.dy) decks.set(r.name, { road: r.name, x: +x.toFixed(1), z: +z.toFixed(1), dy: +(deck - g).toFixed(2) });
        }
        for (const bar of m.BRIDGE_BARRIERS) {
          if (!bar.footY || x < bar.minX || x > bar.maxX || z < bar.minZ || z > bar.maxZ) continue;
          const bdx = bar.bx - bar.ax, bdz = bar.bz - bar.az, l2 = bdx * bdx + bdz * bdz || 1;
          const t = Math.max(0, Math.min(1, ((x - bar.ax) * bdx + (z - bar.az) * bdz) / l2));
          if (Math.hypot(x - bar.ax - t * bdx, z - bar.az - t * bdz) > 0.5) continue;
          if (Math.abs((bdx * dx + bdz * dz) / Math.sqrt(l2)) > 0.7) continue; // running beside the rail
          const key = `${r.name}@${Math.round(x)},${Math.round(z)}`;
          const dy = bar.footY(t) - g;
          if (![...rails.values()].some((v) => v.road === r.name && Math.hypot(v.x - x, v.z - z) < 15)) rails.set(key, { road: r.name, x: +x.toFixed(1), z: +z.toFixed(1), footOverGround: +dy.toFixed(2), passesUnder: dy > m.DECK_UNDER_CLEARANCE });
        }
      }
    }
  }
  return { underDecks: [...decks.values()], throughRails: [...rails.values()] };
})()
