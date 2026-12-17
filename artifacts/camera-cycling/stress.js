// Run through shot.mjs --eval. Record every change, including the first cabin view.
(async () => {
  const v = window.__vv;
  const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));
  const rows = [];
  v.rollingStart(14);
  key('KeyW', true);
  for (let i = 0; i < 64; i++) {
    const t = performance.now();
    key('KeyC', true);
    key('KeyC', false);
    await v.frames(1);
    const first = Math.round(performance.now() - t);
    const s = v.state();
    await v.frames(3);
    rows.push([i, s.camera.mode, first, Math.round(performance.now() - t), s.speedKmh, s.pos, v.renderer.info.programs.length]);
    if (s.speedKmh < 4 && i > 4) {
      await v.apply({ pos: [-808, 678, 315] });
      v.rollingStart(14);
      key('KeyW', true);
    }
  }
  key('KeyW', false);
  return rows;
})()
