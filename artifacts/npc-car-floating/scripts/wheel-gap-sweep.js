(async () => {
  // artifacts/life-map-wide/scripts/wheel-gap-sweep.js plus the map's south edge (ul. Łączki under
  // the DW 945/946 viaduct, Żywiec south) and a second measure that does not trust the deck query:
  // `groundGap`, the body's height over the drawn ground (__vv.ground) at the car's centre, for
  // every car that is not on a deck along its road. wheelGap is measured against getWheelSurfaceY,
  // the same query the pose uses, so a wrong query (a deck where the car passes under it) gives 0.
  const vv = window.__vv;
  const m = await import('/src/world/mapData.ts');
  const places = [['core-beskidzka', 0, 30], ['core-staszica', -337, 240], ['zywiec-split', 1900, 2149], ['zywiec-janicha', 1323, 2976], ['tresna-dam', 2468, -2984], ['tresna-waska', 2709, -2590], ['oczkow', 3400, -900], ['miedzybrodzie', 1200, -6500], ['corridor-hairpins', -2600, -8300], ['pietrzykowice', 600, 2600], ['laczki-viaduct', 630, 3060], ['zywiec-south-edge', 1323, 3100]];
  const out = {};
  let worldMax = 0, worst = '', groundMax = 0, groundWorst = '';
  for (const [name, x, z] of places) {
    await vv.apply({ pos: [x, z, 0], snap: true, vehicle: 'foot', time: 17, weather: 'clear' });
    await vv.frames(120);
    let mx = 0, n = 0, at = '', gmx = 0, gat = '';
    for (let k = 0; k < 25; k++) {
      await vv.frames(12);
      for (const c of vv.traffic()) {
        n++;
        if (Math.abs(c.wheelGap) > Math.abs(mx)) { mx = c.wheelGap; at = `${c.model} ${Math.round(c.pos[0])},${Math.round(c.pos[2])} ${c.road ?? ''} drawn=${c.drawn}`; }
        const h = c.headingDeg * Math.PI / 180;
        if (m.getBridgeDeckAlong(c.pos[0], c.pos[2], -Math.sin(h), -Math.cos(h)) !== null) continue;
        const g = c.pos[1] - vv.ground(c.pos[0], c.pos[2]);
        if (Math.abs(g) > Math.abs(gmx)) { gmx = g; gat = `${c.model} ${Math.round(c.pos[0])},${Math.round(c.pos[2])} ${c.road ?? ''} drawn=${c.drawn}`; }
      }
    }
    if (Math.abs(mx) > Math.abs(worldMax)) { worldMax = mx; worst = `${name} ${at}`; }
    if (Math.abs(gmx) > Math.abs(groundMax)) { groundMax = gmx; groundWorst = `${name} ${gat}`; }
    out[name] = { samples: n, maxGap: +mx.toFixed(3), at, groundGap: +gmx.toFixed(3), groundAt: gat };
  }
  return { out, worldMax: +worldMax.toFixed(3), worst, groundMax: +groundMax.toFixed(3), groundWorst, stats: vv.trafficStats().wheelGap, drift: vv.frozen().drift.length };
})()
