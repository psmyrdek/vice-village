// Names the GL call and the object behind every slow draw on two short stretches that hitched.
(async () => {
  const vv = __vv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const gl = vv.renderer.getContext(), log = [];
  let obj = null, mat = null, cam = null;
  const path = (o) => { const n = []; for (let p = o; p && n.length < 4; p = p.parent) n.push(p.name || p.type); return n.join('<'); };
  const proto = Object.getPrototypeOf(gl);
  for (const k of Object.getOwnPropertyNames(proto)) {
    let f; try { f = gl[k]; } catch { continue; }
    if (typeof f !== 'function') continue;
    gl[k] = function (...a) {
      const t = performance.now(), r = f.apply(gl, a), ms = performance.now() - t;
      if (ms > 2 || k === 'linkProgram') log.push({ t: Math.round(t), gl: k, ms: +ms.toFixed(1), obj: obj && path(obj), mat: mat && (mat.name || mat.type), key: mat?.customProgramCacheKey?.().slice(0, 60), geo: obj?.geometry && [obj.geometry.attributes.position?.count, !!obj.isInstancedMesh], cam: cam?.type, x: Math.round(vv.state().pos?.[0] ?? 0) });
      return r;
    };
  }
  const R = vv.renderer, draw = R.renderBufferDirect;
  R.renderBufferDirect = function (c, s, g, m, o, gr) { obj = o; mat = m; cam = c; try { return draw.call(this, c, s, g, m, o, gr); } finally { obj = mat = null; } };
  const r = vv.runRoute('zywiec', 5).points.map((p) => [p[0], p[2]]);
  const at = (p, q) => [p[0], p[1], (Math.atan2(-(q[0] - p[0]), -(q[1] - p[1])) * 180) / Math.PI];
  const out = {};
  const one = async (name, pos, go, ms) => {
    await vv.apply({ vehicle: 'car', pos, weather: 'clear', time: 13 });
    vv.autopilot(go); await wait(500); log.length = 0; vv.hitches({ reset: true });
    await wait(ms); out[name] = { log: log.sort((a, b) => b.ms - a.ms).slice(0, 25), worst: vv.hitches({ top: 5 }).worst, pilot: vv.pilot() }; vv.autopilot(null);
  };
  await one('town', at(r[0], r[2]), { points: r, maxKmh: 90 }, 16000);
  await one('forest', at([3225.5, -5500], [3336.6, -5567.6]), { road: 'zar', from: 1200, maxKmh: 90 }, 14000);
  return out;
})()
