(async () => {
  const vv = __vv, renderer = vv.renderer, draw = renderer.renderBufferDirect;
  const totals = {}, groups = {};
  renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const pass = camera === vv.camera ? 'view' : camera.isOrthographicCamera ? 'ortho' + camera.right : 'other';
    let node = object;
    while (!node.name && node.parent) node = node.parent;
    const key = pass + '/' + (node.name || material.type);
    const before = renderer.info.render.triangles;
    draw.call(this, camera, scene, geometry, material, object, group);
    for (const pair of [totals[pass] ??= [0, 0], groups[key] ??= [0, 0]]) {
      pair[0]++;
      pair[1] += renderer.info.render.triangles - before;
    }
  };
  try { await vv.frames(8); } finally { renderer.renderBufferDirect = draw; }
  const top = index => Object.entries(groups).sort((a,b) => b[1][index] - a[1][index]).slice(0,12);
  return { totals, calls: top(0), triangles: top(1), drift: vv.frozen().drift, nan: vv.nanCheck() };
})()
