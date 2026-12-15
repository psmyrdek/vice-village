(async () => {
  const log = []; const f = (n) => __vv.frames(n);
  // the menu's way back, per mover
  const label = async () => { document.getElementById('mobile-more').click(); await f(2); const t = document.querySelector('#mobile-menu [data-mobile-action="Backspace"]').textContent; document.getElementById('mobile-menu-close').click(); await f(2); return t; };
  for (const v of ['car','foot','mtb','boat']) { await __vv.apply({ vehicle: v }); log.push([v, await label()]); }
  await __vv.apply({ vehicle: 'mtb', pos: [1335,-7569] }); log.push(['mtb at the trailhead', await label()]);
  await __vv.apply({ vehicle: 'car', pos: [-35,205,90] });
  __vv.map(true, 0.45); await f(20);
  const c = document.querySelector('.map-canvas'), r = c.getBoundingClientRect(); c.setPointerCapture = () => {};
  const hud = __vv.mapView?.(); const txt = () => document.querySelector('.map-scale-text').textContent;
  const ev = (t, id, x, y) => c.dispatchEvent(new PointerEvent(t, { pointerId: id, pointerType: 'touch', isPrimary: id===1, clientX: x, clientY: y, buttons: 1, bubbles: true, cancelable: true }));
  const cx = r.left + r.width/2, cy = r.top + r.height*0.4;
  const pinch = async (a, b) => { ev('pointerdown',1,cx-a,cy); ev('pointerdown',2,cx+a,cy); for (let i=1;i<=12;i++){ const d=a+(b-a)*i/12; ev('pointermove',1,cx-d,cy); ev('pointermove',2,cx+d,cy); await f(1);} ev('pointerup',1,cx-b,cy); ev('pointerup',2,cx+b,cy); await f(20); };
  log.push(['scale', txt()]); await pinch(40, 120); log.push(['spread', txt()]); await pinch(120, 30); log.push(['pinched', txt()]); await pinch(30, 90);
  log.push(['no jump asked', document.querySelector('.map-teleport-confirm').classList.contains('hidden')]);
  return log;
})()
