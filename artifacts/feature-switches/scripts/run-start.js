// Puts the mover in an Odcinek's start gate, waits for the countdown to start the run, drives
// 4 s of it with the autopilot, and returns the hitches of that stretch (window.RUN_ID, default zywiec).
// Usage: node scripts/shot.mjs --state --hitches [--features …] --eval @artifacts/feature-switches/scripts/run-start.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const id = window.RUN_ID ?? 'zywiec';
  const g = vv.runs().gates.find((x) => x.id === id);
  await vv.apply({ vehicle: g.mover, pos: [g.x, g.z, (g.h * 180) / Math.PI], weather: 'clear', time: 13 });
  await sleep(1500);
  vv.hitches({ reset: true });
  const t0 = performance.now();
  while (vv.runs().phase !== 'running' && performance.now() - t0 < 20000) await sleep(50);
  const startedAt = Math.round(performance.now());
  vv.autopilot({ run: id });
  await sleep(4000);
  vv.autopilot(null);
  const h = vv.hitches({ top: 5 });
  return { startedAt, phase: vv.runs().phase, hitches: h.hitches, worst: h.worst };
})()
