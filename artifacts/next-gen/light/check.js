(() => {
  const v = __vv, s = v.state(), lakes = new Set(), roads = new Set();
  v.scene.traverse(o => {
    const m = o.material;
    if (m?.userData?.lakeSurface) lakes.add(m);
    if (m?.userData?.proceduralAsphalt) roads.add(m.name);
  });
  const expected = 0.18 + 0.42 * s.weather.rain;
  const roughness = [...lakes].map(m => m.roughness);
  const {pixels,badNormals} = v.nanCheck();
  const drift = v.frozen().drift;
  const report = {roughness,expected,roads:[...roads],pixels,badNormals,drift};
  if (lakes.size !== 2 || roughness.some(r=>Math.abs(r-expected)>0.005) ||
      !roads.size || pixels || badNormals || drift.length) throw Error(JSON.stringify(report));
  return report;
})()
