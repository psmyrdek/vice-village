// Rule 4 (every state started ends) and the quieter-place case. Run with
//   npm run shot -- --state --vehicle foot --eval @artifacts/villagers-fixes/scripts/states.js
// 1. Night falls in the Zarzecze centre: people start going home (leaving > 0); then the player
//    changes vehicle (they carry on), `villagers('clear')` (nobody leaving afterwards), night
//    falls again and the player jumps to Żywiec (nobody leaving afterwards, the crowd is new).
// 2. A drive from the Zarzecze centre out to the fields west of it in 20 m steps (a debug drive at
//    ~70 km/h): desired falls with the houses, count follows, removals in the picture are counted.
(async () => {
  const vv = window.__vv;
  const leaving = () => vv.villagers(undefined, undefined, 400).near.filter((p) => p.leaving).length;
  const snap = (label) => { const v = vv.villagers(undefined, undefined, 400); return { label, count: v.count, desired: v.desired, leaving: v.near.filter((p) => p.leaving).length, home: v.near.filter((p) => p.mode === 'home').length }; };
  const out = { steps: [] };
  await vv.apply({ vehicle: 'foot', pos: [-12, 14, 200], snap: true, time: 14, weather: 'clear' });
  vv.villagers('clear');
  await vv.frames(300);
  out.steps.push(snap('day'));
  await vv.apply({ time: 22 });
  await vv.frames(60);
  out.steps.push(snap('night +60f'));
  await vv.apply({ vehicle: 'car' });
  await vv.frames(60);
  out.steps.push(snap('in the car +60f'));
  vv.villagers('clear');
  await vv.frames(5);
  out.steps.push(snap('after clear'));
  await vv.apply({ vehicle: 'foot', time: 14 });
  vv.villagers('clear');
  await vv.frames(300);
  await vv.apply({ time: 22 });
  await vv.frames(60);
  out.steps.push(snap('night again +60f'));
  await vv.apply({ pos: [1927, 2366, 187], snap: true });
  await vv.frames(5);
  out.steps.push(snap('after jump to Zywiec'));

  // The drive out to the fields
  await vv.apply({ vehicle: 'car', pos: [-12, 14, 200], snap: true, time: 14, weather: 'clear' });
  vv.villagers('clear');
  await vv.frames(300);
  const r0 = vv.villagers().removed;
  const drive = [];
  const from = [-12, 14], to = [-900, 600];
  const n = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 20);
  for (let k = 0; k <= n; k++) {
    const x = from[0] + ((to[0] - from[0]) * k) / n, z = from[1] + ((to[1] - from[1]) * k) / n;
    await vv.apply({ pos: [x, z] });
    await vv.frames(18);
    if (k % 5 === 0) { const s = snap(`${x.toFixed(0)},${z.toFixed(0)}`); drive.push([s.label, s.count, s.desired, s.leaving]); }
  }
  await vv.frames(900);
  const s = snap('parked in the fields +900f');
  drive.push([s.label, s.count, s.desired, s.leaving]);
  const r1 = vv.villagers().removed;
  out.drive = drive;
  out.driveRemoved = r0 ? Object.fromEntries(Object.keys(r1).map((k) => [k, r1[k] - (r0[k] ?? 0)])) : null;
  return JSON.stringify(out);
})();
