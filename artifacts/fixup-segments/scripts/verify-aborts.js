// Every way a run can end early, through the debug API: each must leave no guidance (lane,
// gates, boards), no finish column, no route on the maps, an "aborted" panel, and NPC traffic
// still driving. Usage: npm run shot -- --state --eval @artifacts/fixup-segments/scripts/verify-aborts.js (round 4's, with positions for the new car, walk and boat routes; the MTB case uses the road bike so it leaves the MTB segment alone)
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await fetch('/artifacts/round-4/scripts/run-to.js').then((r) => r.text()).then((t) => (0, eval)(t));
  const snap = () => {
    const r = vv.runs();
    return { phase: r.phase, panel: r.panel, guide: r.guideShown, finish: r.finishShown, map: r.routeOnMap };
  };
  const cases = [
    ['exit (car → on foot)', 'zywiec', 900, () => vv.apply({ vehicle: 'foot' })],
    ['mover change (road bike → MTB)', 'przegibek', 400, () => vv.apply({ vehicle: 'mtb' })],
    ['map jump', 'zywiec', 900, () => vv.mapJump(-100, 400)],
    ['Backspace', 'przegibek', 500, () => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backspace', key: 'Backspace' }))],
    ['car into the lake', 'zywiec', 300, () => vv.apply({ pos: [900, 1300, 90], settleFrames: 4 })],
    ['off the route', 'zywiec', 1400, () => vv.apply({ pos: [700, 2600, 0], settleFrames: 4 })],
    ['time limit', 'pomost', 200, () => vv.runs({ advance: 10000 })],
    ['standing still 30 s', 'zapora', 600, async () => {
      const t0 = performance.now();
      while (vv.runs().phase === 'running' && performance.now() - t0 < 90000) await sleep(500);
      return Math.round((performance.now() - t0) / 100) / 10;
    }],
  ];
  const out = [];
  for (const [name, id, s, act] of cases) {
    vv.runs('reset');
    await vv.apply({ time: 13, weather: 'clear' });
    await runTo(id, s, 10);
    const before = snap();
    const acted = await act();
    await sleep(1600);
    const after = snap();
    const traffic = vv.traffic();
    out.push({ name, id, before, after, waited: typeof acted === 'number' ? acted : undefined, trafficMoving: traffic.filter((t) => Math.abs(t.speedKmh) > 3).length, trafficTotal: traffic.length,
      ok: before.phase === 'running' && before.guide && before.finish && before.map === id && after.phase !== 'running' && !after.guide && !after.finish && after.map === null && (after.panel === 'aborted' || after.panel === 'hidden') });
    await sleep(2000);
  }
  return out;
})()
