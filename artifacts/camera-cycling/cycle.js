// npm run shot -- <dir>/ --scenes artifacts/camera-cycling/scenes.json --hitches --eval @artifacts/camera-cycling/cycle.js
(async () => {
  const v = window.__vv;
  const start = v.state();
  const button = document.querySelector('[data-mobile-action="KeyC"]');
  const times = [];
  v.rollingStart(18);
  for (let i = 0; i < (start.camera.mode === 'chase' ? 15 : 16); i++) {
    const t = performance.now();
    if (document.documentElement.classList.contains('touch-ui')) button.click();
    else {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyC' }));
    }
    await v.frames(4);
    const s = v.state();
    times.push([s.camera.mode, Math.round(performance.now() - t), s.speedKmh]);
  }
  const metrics = v.hitches({ phase: 'play' });
  if (new Set(times.map(t => t[0])).size !== 4) throw Error('Missing camera mode');
  // Return to the same position for a comparable still regardless of frame time.
  const [x, , z] = start.pos;
  await v.apply({ pos: [x, z, start.headingDeg], settleFrames: 40 });
  return { times, frameMs: metrics.frameMs, worst: metrics.worst.slice(0, 3) };
})()
