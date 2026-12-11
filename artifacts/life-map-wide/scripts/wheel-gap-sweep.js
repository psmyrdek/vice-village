(async () => {
  const vv = window.__vv;
  const places = [['core-beskidzka', 0, 30], ['core-staszica', -337, 240], ['zywiec-split', 1900, 2149], ['zywiec-janicha', 1323, 2976], ['tresna-dam', 2468, -2984], ['tresna-waska', 2709, -2590], ['oczkow', 3400, -900], ['miedzybrodzie', 1200, -6500], ['corridor-hairpins', -2600, -8300], ['pietrzykowice', 600, 2600]];
  const out = {};
  let worldMax = 0, worst = '';
  for (const [name, x, z] of places) {
    await vv.apply({ pos: [x, z, 0], snap: true, vehicle: 'foot', time: 17, weather: 'clear' });
    await vv.frames(120);
    let mx = 0, n = 0, at = '';
    for (let k = 0; k < 25; k++) {
      await vv.frames(12);
      for (const c of vv.traffic()) {
        n++;
        if (Math.abs(c.wheelGap) > Math.abs(mx)) { mx = c.wheelGap; at = `${c.model} ${Math.round(c.pos[0])},${Math.round(c.pos[2])} ${c.road ?? ''} vis=${c.visible}`; }
      }
    }
    if (Math.abs(mx) > Math.abs(worldMax)) { worldMax = mx; worst = `${name} ${at}`; }
    out[name] = { samples: n, maxGap: +mx.toFixed(3), at };
  }
  return { out, worldMax: +worldMax.toFixed(3), worst, stats: vv.trafficStats().wheelGap, drift: vv.frozen().drift.length };
})()
