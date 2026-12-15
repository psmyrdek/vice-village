// On foot from the end of ul. Plażowa onto the terrace with the real controls; then a goal
(async () => {
  const pts = [[412, -103.4], [416, -103.4], [420, -103.4], [429, -103.4]];
  const log = [];
  const run = __vv.autopilot({ points: pts });
  for (let i = 0; i < 60; i++) { await __vv.frames(10); const p = __vv.state().pos; log.push(p); if (p[0] > 428) break; }
  __vv.autopilot(null);
  return log.filter((_, i, a) => i % 4 === 0 || i === a.length - 1);
})()
