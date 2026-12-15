(async () => {
  const key = (code, up=true) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })); if(up) window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })); };
  const snap = (n) => [n, __vv.state().pos.map(v=>+v.toFixed(2)), __vv.camera.fov.toFixed(1), __vv.state().touch?.interact, __vv.state().touch?.drive];
  const log=[]; const t=w=>__vv.frames(w);
  key('KeyF'); await t(70); log.push(snap('F up'));
  key('KeyF'); await t(70); log.push(snap('F sit'));
  key('KeyW',false); await t(20); window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW',bubbles:true})); await t(60); log.push(snap('W up'));
  key('KeyF'); await t(70); log.push(snap('sit again'));
  __vv.mapJump(0, 0); await t(400); log.push(snap('jumped'));
  log.push(__vv.nanCheck(), __vv.frozen());
  return log;
})()
