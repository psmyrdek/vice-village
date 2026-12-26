(async () => {
  const start = __vv.state().headingDeg;
  __vv.rollingStart(120 / 3.6);
  await __vv.drive(i => i < 32 ? { steer: 1, handbrake: true, throttle: 0, brake: 0, sprint: false } : null, 60, 6);
  const end = __vv.state();
  return { start, turn: (end.headingDeg - start + 540) % 360 - 180, speed: end.speedKmh, pos: end.pos, road: end.onRoad };
})()
