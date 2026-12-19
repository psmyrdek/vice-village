// Run from scripts/shot.mjs via scenes.json. The two runs start at the summit.
// Drive with key events so the test exercises gameplay, solids and the finish HUD.
(async sport => {
  const v = window.__vv;
  const key = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));
  key('KeyF', true);
  key('KeyF', false);
  if (v.winter()?.phase !== 'choose') throw new Error('No winter selection');
  document.querySelector(sport === 'ski' ? '[data-key="Digit1"]' : '[data-key="Digit2"]').click();
  if (v.winter()?.sport !== sport) throw new Error('Wrong equipment');
  let held = '';
  await v.drive(() => {
    const run = v.winter();
    if (!run || ['finish', 'crash'].includes(run.phase)) return null;
    const aim = run.next?.offset ?? 0;
    const code = aim < 0 ? 'KeyA' : aim > 0 ? 'KeyD' : '';
    if (held !== code) {
      if (held) key(held, false);
      if (code) key(code, true);
      held = code;
    }
    return { throttle: 0, brake: 0, steer: 0 };
  }, 30, 6);
  if (held) key(held, false);
  await v.frames(6);
  const result = v.winter();
  if (result?.phase !== 'finish' || result.missed !== 0 || result.gates < 10 || result.best !== result.score) {
    throw new Error('Incomplete descent ' + JSON.stringify(result));
  }
  return result;
})
(window.winterSport)
