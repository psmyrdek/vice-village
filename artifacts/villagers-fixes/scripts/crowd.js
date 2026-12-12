// Bug 1: the crowd when fewer villagers are wanted on the spot (night falls, rain starts, a
// quieter place). Run with
//   npm run shot -- --state --vehicle foot --eval @artifacts/villagers-fixes/scripts/crowd.js
// Per place: a fresh day crowd (14:00, clear, 600 frames), then the hour or the weather is
// changed with no jump and count / desired / leaving are sampled over 1800 frames. `removed`
// is the villager system's removal tally over that time (removed in plain view = popped).
(async () => {
  const vv = window.__vv;
  const places = [
    ['core-centre', [-12, 14, 200]],
    ['zywiec-sienkiewicza', [1927, 2366, 187]],
    ['pietrzykowice', [-883, 2385, 203]],
    ['tresna', [2869, -2370, 117]],
  ];
  const marks = [0, 150, 300, 600, 900, 1200, 1800];
  const snap = () => {
    const v = vv.villagers();
    const modes = {};
    for (const p of v.near) modes[p.mode] = (modes[p.mode] || 0) + 1;
    return { count: v.count, desired: v.desired, leaving: v.near.filter((p) => p.leaving).length, removed: v.removed ?? null, modes };
  };
  const out = {};
  for (const [name, pos] of places) {
    for (const change of ['night', 'rain']) {
      await vv.apply({ vehicle: 'foot', pos, snap: true, time: 14, weather: 'clear' });
      vv.villagers('clear');
      await vv.frames(600);
      const day = snap();
      const r0 = day.removed;
      if (change === 'night') await vv.apply({ time: 22 });
      else await vv.apply({ weather: 'storm' });
      const series = [];
      let done = 0;
      for (const m of marks) {
        await vv.frames(m - done);
        done = m;
        const s = snap();
        series.push([m, s.count, s.desired, s.leaving]);
      }
      const end = snap();
      const removed = end.removed && r0 ? Object.fromEntries(Object.keys(end.removed).map((k) => [k, end.removed[k] - (r0[k] ?? 0)])) : null;
      out[`${name}/${change}`] = { day: [day.count, day.desired], series, endModes: end.modes, removed };
    }
  }
  return JSON.stringify(out);
})();
