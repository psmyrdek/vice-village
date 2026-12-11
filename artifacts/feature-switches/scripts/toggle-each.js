// Turns each feature switch off and on again and reports draw calls, triangles and frame JS
// time with it off, and whether the scene comes back to the same numbers.
// Usage: npm run shot -- --state --pos -418,700 --snap --time 21.5 --weather lightRain --eval @artifacts/feature-switches/scripts/toggle-each.js
(async () => {
  const vv = window.__vv;
  const sample = async () => {
    await vv.frames(40);
    const s = vv.state();
    return { calls: s.render.calls, tris: Math.round(s.render.triangles / 1000), js: s.render.jsMs, programs: vv.renderer.info.programs.length };
  };
  const base = await sample();
  const out = { base, features: {} };
  for (const f of vv.features().list) {
    vv.features(`${f.name}=0`);
    const off = await sample();
    vv.features(`${f.name}=1`);
    const on = await sample();
    out.features[f.name] = { off: `${off.calls} calls ${off.tris}k tris js ${off.js}`, back: `${on.calls} calls ${on.tris}k tris`, ...(f.unavailable ? { unavailable: f.unavailable } : {}) };
  }
  out.end = await sample();
  out.offAtEnd = vv.features().off;
  return out;
})()
