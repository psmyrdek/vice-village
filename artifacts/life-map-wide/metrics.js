(async () => {
  await __vv.frames(30);
  const s = __vv.state();
  const p = s.pos || s.player?.pos || s.mover?.pos;
  const x = Array.isArray(p) ? p[0] : (p?.x ?? 0), z = Array.isArray(p) ? p[2] : (p?.z ?? 0);
  const R = 150;
  const cols = __vv.colliders(x, z, R);
  const cls = { house: 0, tree: 0, post: 0, other: 0 };
  for (const c of cols) {
    const w = c.maxX - c.minX, d = c.maxZ - c.minZ, a = w * d;
    if (a > 25) cls.house++; else if (w > 0.6 && w < 1.6 && d > 0.6 && d < 1.6) cls.tree++; else if (a < 0.4) cls.post++; else cls.other++;
  }
  // scan instanced/regular meshes with world positions inside R (by object name)
  const T = __vv.THREE, m = new T.Matrix4(), v = new T.Vector3();
  const inst = {};
  __vv.scene.traverse((o) => {
    if (!o.visible) return;
    if (o.isInstancedMesh) {
      let n = 0;
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m); v.setFromMatrixPosition(m).applyMatrix4(o.matrixWorld);
        if (Math.hypot(v.x - x, v.z - z) < R) n++;
      }
      if (n) { const k = o.name || (o.material?.name) || o.geometry.type; inst[k] = (inst[k] || 0) + n; }
    }
  });
  const lights = [];
  __vv.scene.traverse((o) => { if (o.isPointLight || o.isSpotLight) { o.getWorldPosition(v); if (Math.hypot(v.x - x, v.z - z) < R) lights.push(1); } });
  const traffic = (__vv.traffic() || []).filter((t) => Math.hypot(t.pos[0] - x, t.pos[2] - z) < 400).length;
  const vill = __vv.villagers(x, z, R);
  const signs = __vv.signs ? __vv.signs(x, z, R) : null;
  return { x: +x.toFixed(0), z: +z.toFixed(0), loc: __vv.locate(x, z), colliders: cols.length, cls, inst, pointLights: lights.length, trafficWithin400: traffic, villagers: vill?.count, signs: Array.isArray(signs) ? signs.length : (signs?.count ?? signs), render: s.render };
})()
