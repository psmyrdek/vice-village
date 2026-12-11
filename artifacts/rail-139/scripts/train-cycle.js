// Runs line 139 for a while and samples the train and the crossings once a second: a train put
// on the line before Pietrzykowice Żywieckie brakes, stands 25 s, leaves, closes the field-road
// crossing, runs out past Żywiec; then the next one enters from the other end.
// Usage: node scripts/shot.mjs --state --scenes <scenes with a foot scene near the halt> \
//          --eval @artifacts/rail-139/scripts/train-cycle.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const seconds = Number(window.__railCycleSeconds ?? 90);
  vv.rail({ spawn: { at: 1650, dir: 1, kmh: 80 } });
  const log = [];
  const t0 = performance.now();
  while (performance.now() - t0 < seconds * 1000) {
    const r = vv.rail();
    const t = r.train;
    log.push([
      Math.round((performance.now() - t0) / 1000),
      t ? Math.round(t.s) : null,
      t ? t.kmh : null,
      t ? t.dwellAt : null,
      r.crossings.map((c) => `${c.phase}${c.need ? '*' : ''}:${c.boom}`).join(' '),
      r.nextTrainInS,
    ]);
    await sleep(1000);
  }
  return log;
})()
