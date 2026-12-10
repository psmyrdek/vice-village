// Drives every mover across both core road bridges in both directions with the real controls
// and physics (__vv.autopilot), and drops each mover into the river beside the bridge.
// npm run shot -- --state --pos -720,590 --eval @artifacts/fix-core-bridges/drive.js
(async () => {
  const md = await import('/src/world/mapData.ts');
  const r2 = (v) => Math.round(v * 100) / 100;
  const bridges = md.ZARZECZE_BRIDGES.filter((b) => b.kind === 'road');
  const speeds = { car: 60, roadbike: 35, mtb: 30, foot: 20 };
  const out = { drives: {}, river: {} };
  for (const b of bridges) {
    const p0 = b.points[0], p1 = b.points[b.points.length - 1];
    const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const u = [(p1[0] - p0[0]) / L, (p1[1] - p0[1]) / L];
    for (const dir of [1, -1]) {
      const a = dir > 0 ? p0 : p1, c = dir > 0 ? p1 : p0, ud = [u[0] * dir, u[1] * dir];
      // Keep right (Poland): 1.8 m right of the centreline
      const rgt = [-ud[1], ud[0]];
      const off = (p, s) => [p[0] + ud[0] * s + rgt[0] * 1.8, p[1] + ud[1] * s + rgt[1] * 1.8];
      const pts = [off(a, -60), off(a, -30), off(a, 0), off(c, 0), off(c, 30), off(c, 45)];
      const hd = (Math.atan2(-ud[0], -ud[1]) * 180) / Math.PI;
      for (const vehicle of ['car', 'roadbike', 'mtb', 'foot']) {
        await __vv.apply({ vehicle, pos: [pts[0][0], pts[0][1], hd], settleFrames: 10 });
        __vv.autopilot({ points: pts, maxKmh: speeds[vehicle], offset: 0 });
        let maxAbove = -Infinity, maxBelow = -Infinity, vmax = 0, n = 0, onDeck = 0;
        const t0 = performance.now();
        while (!__vv.pilot().done && performance.now() - t0 < 40000) {
          await __vv.frames(1);
          const st = __vv.state();
          const [x, y, z] = st.pos;
          const surf = md.getRoadSurfaceHeight(x, z) + md.getRaisedSurfaceLift(x, z);
          const deck = md.getBridgeDeckHeight(x, z);
          if (deck !== null) onDeck++;
          maxAbove = Math.max(maxAbove, y - surf);
          maxBelow = Math.max(maxBelow, surf - y);
          vmax = Math.max(vmax, st.speedKmh);
          n++;
        }
        __vv.autopilot(null);
        out.drives[`${b.name} ${dir > 0 ? 'A->B' : 'B->A'} ${vehicle}`] = { frames: n, onDeckFrames: onDeck, done: __vv.pilot().done ?? null, maxKmh: r2(vmax), maxAboveSurface: r2(maxAbove), maxBelowSurface: r2(maxBelow) };
      }
    }
  }
  // Into the river: 14 m upstream/downstream of each bridge's crossing, in the channel
  for (const b of md.ZARZECZE_BRIDGES) {
    const p0 = b.points[0], p1 = b.points[b.points.length - 1];
    for (const river of md.BASIN_RIVERS) {
      const rp = river.points;
      for (let r = 0; r < rp.length - 1; r++) {
        const [cx, cz] = rp[r]; const ex = rp[r + 1][0] - cx, ez = rp[r + 1][1] - cz;
        const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
        const den = dx * ez - dz * ex; if (Math.abs(den) < 1e-9) continue;
        const t = ((cx - p0[0]) * ez - (cz - p0[1]) * ex) / den, uu = ((cx - p0[0]) * dz - (cz - p0[1]) * dx) / den;
        if (t < 0 || t > 1 || uu < 0 || uu > 1) continue;
        const el = Math.hypot(ex, ez);
        const x = p0[0] + dx * t + (ex / el) * 14, z = p0[1] + dz * t + (ez / el) * 14;
        const water = md.riverWaterSurfaceY(x, z, -ez / el, ex / el, md.riverWaterHalfWidth(river));
        for (const vehicle of ['car', 'roadbike', 'mtb', 'foot', 'boat']) {
          let st;
          try {
            st = await __vv.apply({ vehicle, pos: [x, z, 0], settleFrames: 30 });
          } catch (e) {
            out.river[`${b.name} / ${river.name} ${vehicle}`] = { refused: String(e.message ?? e) };
            continue;
          }
          out.river[`${b.name} / ${river.name} ${vehicle}`] = { asked: [r2(x), r2(z)], got: [st.pos[0], st.pos[2]], y: st.pos[1], bed: r2(md.getTerrainHeight(x, z)), water: r2(water), inWater: st.inWater, inLake: st.inLake, pose: st.pose, onRoad: st.onRoad, vehicleNow: st.vehicle };
        }
      }
    }
  }
  return out;
})()
