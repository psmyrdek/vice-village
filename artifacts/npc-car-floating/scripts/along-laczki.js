(async () => {
  // The height queries along ul. Łączki where it passes under the DW 945/946 viaduct, and along
  // the viaduct itself: deck query without a level (what every mover used before the fix) and
  // the wheel surface at the level an NPC car gets from its heading (deckLevelAt).
  const m = await import('/src/world/mapData.ts');
  const lines = {
    laczki: [[641.9, 3111], [639.7, 3103.6], [635.5, 3088.3], [629.5, 3066.8]],
    viaduct: [[860, 3038.2], [580, 3110.9]],
  };
  const rows = [];
  for (const [name, pts] of Object.entries(lines)) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      const L = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / L, dz = (bz - az) / L;
      const step = name === 'viaduct' ? 20 : 2;
      for (let s = 0; s < L; s += step) {
        const x = ax + dx * s, z = az + dz * s;
        const deck = m.getBridgeDeckHeight(x, z);
        if (name === 'laczki' && deck === null && s % 6 !== 0) continue;
        const level = m.deckLevelAt?.(x, z, dx, dz);
        rows.push({ line: name, x: +x.toFixed(1), z: +z.toFixed(1), ground: +window.__vv.ground(x, z).toFixed(2), deckNoLevel: deck === null ? null : +deck.toFixed(2), wheelAtLevel: level === undefined ? null : +m.getWheelSurfaceY(x, z, true, level).toFixed(2) });
      }
    }
  }
  return rows;
})()
