(async () => {
  const rows = [];
  __vv.rollingStart(5);
  await __vv.drive(i => {
    const {calls, triangles, jsMs} = __vv.state().render;
    if (i >= 5) rows.push([calls, triangles, jsMs]);
    return i < 36 ? {cruise:5, throttle:0, brake:0, steer:0, handbrake:false, sprint:false} : null;
  }, 60);
  return {rows, pose:__vv.state().pos, drift:__vv.frozen().drift, nan:__vv.nanCheck(), trees:__vv.treeCheck(0,0,1700).all};
})()
