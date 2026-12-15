// The player's car stands by the street for 2.5 minutes: who does what beside it.
(async () => {
  const acts = {}, seen = new Map(); let near = 0, n = 0, flashes = 0;
  for (let run = 0; run < 3; run++) await __vv.drive((step) => {
    if (step >= 1500) return null;
    const v = __vv.villagers(undefined, undefined, 18).near; near += v.length; n++;
    for (const p of v) { if (p.act && seen.get(p.id) !== p.act) acts[p.act] = (acts[p.act] ?? 0) + 1; seen.set(p.id, p.act); }
    return { throttle: 0, brake: 0, steer: 0, handbrake: true, sprint: false };
  }, 30, 30);
  return { acts, peopleNear: Math.round(near / n * 10) / 10, honkingBlocked: __vv.trafficStats().waiting };
})()
