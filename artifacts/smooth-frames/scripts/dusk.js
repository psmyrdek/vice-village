// The street lamps coming on (16:20) and the headlights (17:25), standing in Zarzecze and turning day to night.
(async () => {
  const vv = __vv, wait = (ms) => new Promise((r) => setTimeout(r, ms)), out = {};
  for (const [name, time] of [['lamps', 16.0], ['headlights', 17.2]]) {
    await vv.apply({ vehicle: 'car', pos: [-35, 205, 180], snap: true, weather: 'clear', time });
    await wait(500);
    vv.apply({ time: null }); await wait(300);
    vv.stream({ reset: true }); vv.hitches({ reset: true });
    await wait(14000);
    out[name] = { hitches: vv.hitches(), stream: vv.stream(), time: vv.state().time };
  }
  return out;
})()
