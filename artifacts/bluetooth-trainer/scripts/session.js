// One long ride through everything that can happen to it (needs fake-kickr.js first).
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 30000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) return false; await wait(40); } return true; };
  const T = () => __vv.trainer(), kmh = () => +(__vv.ride().speed * 3.6).toFixed(1);
  const key = (code) => { for (const t of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(t, { code })); };
  const out = {};
  __kickr.cancel = false;
  document.querySelector('.trainer-btn').click();
  out.paired = await until(() => T().state === 'connected' && !__vv.isJumping() && T().guide.active);
  __kickr.watts = 250; __kickr.rpm = 90;
  // ride with traffic for a while, taking exits at random with A and D, and measure
  const ride = async (ms) => {
    const r = { worstOff: 0, worstSide: 0, offRoad: 0, samples: 0, picked: 0, missed: 0, stillMs: 0, km: 0 };
    let seen = '', last = __vv.ride();
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      await wait(50);
      const t = T(), q = __vv.ride();
      r.km += Math.hypot(q.x - last.x, q.z - last.z) / 1000; last = q; r.samples++;
      r.worstOff = Math.max(r.worstOff, Math.abs(t.guide.offLine - Math.abs(t.guide.side)));
      r.worstSide = Math.max(r.worstSide, Math.abs(t.guide.side));
      if (!q.road) r.offRoad++;
      if (q.speed < 0.3) r.stillMs += 50;
      const c = t.choice;
      if (c && JSON.stringify(c.exits) !== seen) {
        seen = JSON.stringify(c.exits);
        const right = Math.random() < 0.5;
        for (let i = 0; i < 4; i++) key(right ? 'KeyD' : 'KeyA');
        await __vv.frames(2);
        const now = T().choice;
        if (now && JSON.stringify(now.exits) === seen) (now.chosen === (right ? c.exits.length - 1 : 0) ? r.picked++ : r.missed++);
      }
    }
    return r;
  };
  out.traffic = await ride(60000);
  // the map open: still riding, still steered
  __vv.map(true); const a = __vv.ride(); await wait(4000); const b = __vv.ride(); __vv.map(false);
  out.mapOpen = { metres: +Math.hypot(a.x - b.x, a.z - b.z).toFixed(1), off: +T().guide.offLine.toFixed(2), kmh: kmh() };
  // a dropped link comes back by itself
  __kickr.drop(); await wait(200); out.dropped = { state: T().state, watts: T().watts };
  out.restored = await until(() => T().state === 'connected' && T().watts === 250, 8000);
  // stopping
  __kickr.watts = 0; __kickr.rpm = 0;
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS' })); await until(() => kmh() < 0.5, 8000);
  await wait(1500); out.braked = kmh(); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS' }));
  key('KeyF'); await wait(500); out.offBike = { vehicle: __vv.state().vehicle, riding: T().riding, data: document.querySelector('.trainer-data').hidden };
  key('KeyF'); await wait(800); out.backOn = { vehicle: __vv.state().vehicle, riding: T().riding };
  // jumps: the guide takes the bike up where it lands
  __vv.mapJump(2270, 1556); await until(() => __vv.isJumping()); await until(() => !__vv.isJumping()); __kickr.watts = 250; __kickr.rpm = 90;
  await wait(5000); out.mapJump = { active: T().guide.active, path: T().guide.path, kmh: kmh() };
  key('Backspace'); await until(() => __vv.isJumping()); await until(() => !__vv.isJumping()); await wait(5000);
  out.backspace = { active: T().guide.active, path: T().guide.path, kmh: kmh(), road: __vv.ride().road };
  // gone for good: the keyboard takes over
  __kickr.refuse = true; __kickr.drop(); out.lost = await until(() => T().state === 'idle', 25000);
  await wait(300); out.toast = document.getElementById('hud-toast').textContent; out.riding = T().riding;
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' })); await wait(3000); out.keyboardKmh = kmh(); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
  // paired again, then let go by hand: the trainer is left on the flat
  __kickr.refuse = false; document.querySelector('.trainer-btn').click(); await until(() => T().state === 'connected'); await wait(3000);
  const grades = () => __kickr.written.filter((w) => w[0] === 0x11).map((w) => new DataView(Uint8Array.from(w).buffer).getInt16(3, true) / 100);
  out.grades = { count: grades().length, min: Math.min(...grades()), max: Math.max(...grades()), first: __kickr.written.slice(0, 2) };
  document.querySelector('.trainer-btn').click(); document.querySelector('.trainer-card > button:last-child').click(); await wait(800);
  out.unpaired = { state: T().state, linked: __kickr.linked(), lastGrade: grades().pop(), overlaps: __kickr.overlaps, panel: document.querySelector('.trainer-status').textContent };
  return out;
})()
