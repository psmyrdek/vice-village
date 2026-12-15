// npcPose('photo' | 'angry' | 'wave', night): the car beside someone, who makes the gesture.
// npcLane('queue' | 'knock'): an NPC car meets the player standing in its lane, or is run into.
window.npcPose = async (act, night) => {
  const idle = { throttle: 0, brake: 0, steer: 0, handbrake: true, sprint: false };
  await __vv.apply({ vehicle: 'car', pos: [-12, 14, 200], snap: true, time: night ? 17.8 : 15, weather: 'clear', ui: false });
  for (let k = 0; k < 25 && !__vv.villagers(undefined, undefined, 38).near.some((v) => v.mode === 'chat' || v.mode === 'walk'); k++) await __vv.drive((s) => (s < 60 ? idle : null), 30, 60);
  const p = __vv.villagers(undefined, undefined, 38).near.filter((v) => v.mode === 'chat' || v.mode === 'walk').sort((a, b) => (b.mode === 'chat') - (a.mode === 'chat'))[0];
  const c = __vv.state().pos, d = Math.hypot(c[0] - p.pos[0], c[2] - p.pos[2]);
  await __vv.apply({ pos: [p.pos[0] + (c[0] - p.pos[0]) / d * 4, p.pos[2] + (c[2] - p.pos[2]) / d * 4, 20], ui: false });
  const id = __vv.villagerReact(act);
  const m = __vv.state().pos, v = __vv.villagers().near.find((q) => q.id === id);
  const dx = m[0] - v.pos[0], dz = m[2] - v.pos[2], l = Math.hypot(dx, dz), ux = dx / l, uz = dz / l;
  await __vv.apply({ cam: [v.pos[0] + ux * 2.6 - uz * 1.7, v.pos[1] + 1.75, v.pos[2] + uz * 2.6 + ux * 1.7], look: [v.pos[0], v.pos[1] + 1.1, v.pos[2]], fov: 45, ui: false, settleFrames: 1 });
  __vv.villagerReact(act);
  let t = 0;
  await __vv.drive((s) => { if (night) return s < 75 && !(t = __vv.scene.getObjectByName('villagers').children.some((c) => c.isSprite && c.visible)) ? idle : null; return s < 45 ? idle : null; }, 30, 1);
  __vv.pause(true);
  return __vv.villagers(undefined, undefined, 12).near.map((q) => [q.mode, q.act]);
};
window.npcLane = async (what) => {
  const idle = { throttle: 0, brake: 0, steer: 0, handbrake: true, sprint: false };
  const knock = what === 'knock', k = knock ? 0 : 1;
  let c = null;
  for (let t = 0; t < 80 && !c; t++) {
    const me = __vv.state().pos;
    c = __vv.traffic().find((c) => c.speedKmh > 25 && Math.hypot(c.way[k][0] - me[0], c.way[k][1] - me[2]) < 230);
    if (!c) await __vv.drive((s) => (s < 30 ? idle : null), 30, 30);
  }
  await __vv.apply({ vehicle: 'car', pos: [c.way[k][0], c.way[k][1], (c.way[k][2] + (knock ? 180 : 0)) % 360], settleFrames: 1, ui: false });
  if (knock) __vv.rollingStart(15);
  const on = () => __vv.trafficStats().hazards > 0;
  let hit = 0;
  // knock: drive straight at whoever is nearest until someone has been hit
  const chase = () => {
    const m = __vv.state(), n = __vv.traffic().map((q) => [Math.hypot(q.pos[0] - m.pos[0], q.pos[2] - m.pos[2]), q]).sort((p, q) => p[0] - q[0])[0];
    if (!n) return idle;
    let e = Math.atan2(-(n[1].pos[0] - m.pos[0]), -(n[1].pos[2] - m.pos[2])) - m.headingDeg * Math.PI / 180;
    e = Math.atan2(Math.sin(e), Math.cos(e));
    return { throttle: m.speedKmh < 55 ? 1 : 0, brake: 0, steer: Math.max(-1, Math.min(1, e * 2.5)), handbrake: false, sprint: false };
  };
  await __vv.drive((s) => { if (on()) hit++; return s < (knock ? 1700 : 170) && hit < 30 ? (knock && !hit ? chase() : idle) : null; }, 30, 10);
  const m = __vv.state(), o = __vv.traffic().sort((a, b) => Math.hypot(a.pos[0] - m.pos[0], a.pos[2] - m.pos[2]) - Math.hypot(b.pos[0] - m.pos[0], b.pos[2] - m.pos[2]))[0];
  const h = o.headingDeg * Math.PI / 180, f = [-Math.sin(h), -Math.cos(h)], r = [-f[1], f[0]], b = knock ? 6 : -7;
  await __vv.apply({ cam: [o.pos[0] + f[0] * b - r[0] * 4, o.pos[1] + 2.4, o.pos[2] + f[1] * b - r[1] * 4], look: [o.pos[0] + f[0] * 2, o.pos[1] + 0.7, o.pos[2] + f[1] * 2], fov: 50, ui: false, settleFrames: 1 });
  await __vv.drive((s) => { const lit = __vv.scene.getObjectsByProperty('isSprite', true).some((x) => x.visible && x.material.color.r > 0.9 && x.material.color.b < 0.1 && x.material.color.g > 0.1 && x.parent.visible); return s < 40 && !(knock && lit) ? idle : null; }, 30, 1);
  __vv.pause(true);
  return { stats: __vv.trafficStats(), car: o.speedKmh };
};
