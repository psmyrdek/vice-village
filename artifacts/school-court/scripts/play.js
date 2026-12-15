// Plays rounds with real key presses and taps, then leaves one in every way there is.
// node scripts/shot.mjs --state --vehicle foot --pos -498,121 --time 14 --weather clear --eval @artifacts/school-court/scripts/play.js
(async () => {
  const v = window.__vv;
  const h = v.hoops;
  const out = {};
  const key = (code) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
  };
  const until = async (f, n = 900) => {
    for (let i = 0; i < n && !f(); i++) await v.frames(1);
    return f();
  };
  const tap = (s) => document.querySelector(s).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }));
  const round = async (press) => {
    let presses = 0;
    while (!h().phase || h().phase !== 'done') {
      const s = h();
      const m = s.phase === 'aim' ? s.aim : s.phase === 'power' ? s.power : 9;
      if (Math.abs(m) < 0.09) {
        press();
        presses++;
      }
      await v.frames(1);
      if (presses > 25) break;
    }
    const s = h();
    return { presses, shots: s.results.length, made: s.made, best: s.best, record: s.record };
  };
  const calm = () => {
    const s = h();
    return { active: s.active, blend: s.blend, ball: s.ballVisible, vehicle: v.state().vehicle, layer: !document.querySelector('.hoops').hidden, cls: document.documentElement.classList.contains('hoops-on') };
  };

  out.offered = h().offered;
  key('KeyF');
  out.started = h().active;
  out.keys = await round(() => key('Space'));
  await v.frames(60);
  key('Space');
  out.again = { phase: h().phase, shot: h().shot };
  out.taps = await round(() => tap('.hoops'));
  await v.frames(60);
  document.querySelector('.hoop-leave').click();
  await v.frames(60);
  out.left = calm();

  key('KeyF');
  await until(() => h().phase === 'aim');
  key('KeyM');
  await v.frames(3);
  const held = h().aim;
  key('Space');
  await v.frames(30);
  out.mapPauses = h().phase === 'aim' && h().aim === held;
  key('Escape');
  await v.frames(3);
  out.escapeClosesMapOnly = h().active && h().aim !== held;
  key('Escape');
  await v.frames(50);
  out.escape = calm();

  for (const [name, leave] of [
    ['backspace', () => key('Backspace')],
    ['mapJump', () => v.mapJump(300, 300)],
    ['vehicle', () => v.apply({ vehicle: 'mtb' })],
    ['apply', () => v.apply({ pos: [-490, 127, 0] })],
    ['feature', () => v.features('hoops=0')],
  ]) {
    await v.apply({ vehicle: 'foot', pos: [-498, 121, 0] });
    h({ start: true });
    h({ shoot: [0, 0] });
    await until(() => h().phase === 'flight');
    await leave();
    await v.frames(2);
    out[name] = calm();
    await until(() => !v.isJumping());
  }
  v.features('hoops=1');
  return out;
})()
