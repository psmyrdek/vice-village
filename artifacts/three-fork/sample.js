(async () => {
  const samples = [];
  for (let i = 0; i < 40; i++) {
    await __vv.frames(1);
    const { frame, triangles, calls } = __vv.state().render;
    samples.push([frame, triangles, calls]);
  }
  const mean = col => Math.round(samples.reduce((sum, row) => sum + row[col], 0) / samples.length);
  return { first: samples[0][0], last: samples.at(-1)[0], meanTriangles: mean(1), meanCalls: mean(2) };
})()
