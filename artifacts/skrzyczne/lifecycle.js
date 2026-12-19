// npm run shot -- <file> --pos -10424,3859 --vehicle foot --time 23 --weather storm --eval @artifacts/skrzyczne/lifecycle.js --strict
(async () => {
  const v = window.__vv;
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const key = code => {
    for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { code }));
  };
  const start = v.state();
  check(start.weather.state === 'storm' && start.time === 23, 'Missing storm at night');
  key('KeyF');
  key('Digit2');
  await v.frames(6);
  key('KeyM');
  key('KeyP');
  key('KeyF');
  await v.frames(5);
  const mid = v.state();
  check(mid.weather.state === 'snow' && mid.weather.snowCover === 1 && mid.time === 12, 'Winter lighting or snow lost');
  check(v.winter()?.sport === 'snowboard', 'Unexpected change of mode');
  key('Escape');
  for (let i = 0; i < 250 && (v.winter() || v.jump()); i++) await v.frames(2);
  const back = v.state();
  check(!v.winter() && !v.jump(), 'Still in winter');
  check(back.weather.state === 'storm' && back.weather.snowCover === 0 && back.time === 23, 'Storm not restored');
  check(Math.hypot(back.pos[0] - start.pos[0], back.pos[2] - start.pos[2]) < 0.2, 'Return moved the walker');
  v.weatherTransition('clear', 8, 20);
  await v.frames(12);
  const rain = v.state().weather.rain;
  v.winter('ski');
  await v.frames(8);
  check(v.winter()?.sport === 'ski', 'Could not play again');
  v.winter(false);
  check(v.state().weather.rain === rain, 'Interrupted transition not restored');
  v.winter('ski');
  await v.apply({vehicle:'mtb', pos:[-10410,3916,180], weather:'clear', time:14});
  check(!v.winter() && !document.body.classList.contains('winter-active'), 'Mode change left winter active');
  check(!v.winter('snowboard'), 'Can start on bike');
  await v.apply({vehicle:'foot', pos:[-8473.8,6419.6]});
  check(!v.winter('ski'), 'Can start down in the valley');
  return { start:start.weather, winter:mid.weather, back:back.weather, rain };
})()
