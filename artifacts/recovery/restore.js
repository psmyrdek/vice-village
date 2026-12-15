(async () => {
  const vv = window.__vv, gl = vv.renderer.getContext(), ext = gl.getExtension('WEBGL_lose_context');
  if (!ext) throw Error('WEBGL_lose_context unavailable');
  const event = name => new Promise(resolve => gl.canvas.addEventListener(name, () => resolve(true), { once: true }));
  const lost = event('webglcontextlost'), restored = event('webglcontextrestored');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  ext.loseContext();
  await lost;
  await wait(150);
  const stopped = vv.state().render.frame;
  ext.restoreContext();
  await restored;
  await wait(3000);
  return { stopped, frame: vv.state().render.frame, lost: gl.isContextLost(), dialog: !!document.querySelector('#vv-crash') };
})()
