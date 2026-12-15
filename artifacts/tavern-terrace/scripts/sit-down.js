(async () => {
  const w = (u, v) => [477.3 + u*Math.cos(.227) + v*Math.sin(.227), 31 - u*Math.sin(.227) + v*Math.cos(.227)];
  const key = (code) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })); window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })); };
  const log = [];
  const prompt = () => __vv.state().touch?.interact ?? document.querySelector('#interaction-prompt, .prompt, #prompt')?.textContent;
  __vv.autopilot({ points: [w(0.1,-12), w(0.1,-9), w(0,-6), w(0,-3.4), w(0,-1.9)] });
  for (let i = 0; i < 80; i++) { await __vv.frames(6); const p = __vv.state().pos; if (i%8==0) log.push(p.map((n)=>+n.toFixed(2))); const t = w(0,-2.2); if (Math.hypot(p[0]-t[0], p[2]-t[1]) < 0.5) break; }
  __vv.autopilot(null); await __vv.frames(30);
  log.push(['at', __vv.state().pos, prompt()]);
  key('KeyF'); await __vv.frames(70);
  log.push(['sat', __vv.state().pos, prompt(), __vv.camera.fov.toFixed(1), __vv.camera.position.toArray().map(n=>+n.toFixed(2))]);
  return log;
})()
