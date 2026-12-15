(() => {
  // Draw twice within one animation frame. Keep lighting, wind and actors fixed.
  const vv = __vv, r = vv.renderer, T = vv.THREE;
  const previous = r.getRenderTarget();
  const { x, y } = r.getDrawingBufferSize(new T.Vector2());
  const target = new T.WebGLRenderTarget(x, y, { samples: 2 });
  function capture(enabled) {
    vv.features({ chunkCull: enabled });
    r.setRenderTarget(target);
    r.clear();
    r.render(vv.scene, vv.camera);
    r.setRenderTarget(previous);
    const pixels = new Uint8Array(x * y * 4);
    r.readRenderTargetPixels(target, 0, 0, x, y, pixels);
    return pixels;
  }
  try {
    const full = capture(false), culled = capture(true);
    let changed = 0, max = 0;
    for (let i = 0; i < full.length; i += 4) {
      const diff = Math.max(Math.abs(full[i] - culled[i]), Math.abs(full[i+1] - culled[i+1]), Math.abs(full[i+2] - culled[i+2]));
      if (diff) changed++;
      max = Math.max(max, diff);
    }
    const stale = [];
    vv.scene.traverse(o => {
      if (o.name.startsWith('terrain-tile-') && o.geometry.drawRange.count !== Infinity) stale.push(o.name);
    });
    return { x, y, changed, max, stale };
  } finally {
    vv.features({ chunkCull: true });
    r.setRenderTarget(previous);
    target.dispose();
  }
})()
