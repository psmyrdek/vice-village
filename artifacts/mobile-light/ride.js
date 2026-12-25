(async () => {
  const rows = [];
  __vv.rollingStart(5);
  await __vv.drive(i => {
    const {calls, triangles, textures} = __vv.state().render;
    if (i >= 12) rows.push([performance.now(), calls, triangles, textures]);
    return i < 108 ? {cruise:5,throttle:0,brake:0,steer:0,handbrake:false,sprint:false} : null;
  }, 60);
  const ms = rows.slice(1).map((r,i) => r[0]-rows[i][0]).sort((a,b) => a-b);
  const mean = col => rows.reduce((s,r) => s+r[col],0)/rows.length;
  return {median:ms[48],p90:ms[86],calls:mean(1),triangles:mean(2),textures:mean(3),pos:__vv.state().pos};
})()
