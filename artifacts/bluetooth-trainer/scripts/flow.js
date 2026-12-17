(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 20000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) return false; await wait(50); } return true; };
  const out = {};
  const T = () => __vv.trainer();
  const btn = document.querySelector('.trainer-btn'), act = document.querySelector('.trainer-device button'), card = document.querySelector('.trainer-modal');
  // PARUJ shows the three steps first; their button opens the browser's list
  const pair = () => { act.click(); document.querySelector('.trainer-steps button').click(); };
  // closing the browser's list is not an error
  __kickr.cancel = true; btn.click(); pair(); out.choosing = T().state; await until(() => T().state === 'idle');
  out.cancelled = { state: T().state, error: T().error, button: act.textContent, open: !card.classList.contains('hidden') };
  __kickr.cancel = false; __kickr.refuse = true; pair(); await until(() => T().state === 'idle' && T().error);
  out.refused = T().error;
  __kickr.refuse = false; pair(); await until(() => T().state === 'connected');
  out.paired = { name: T().name, controllable: T().controllable, open: !card.classList.contains('hidden') };
  await until(() => !__vv.isJumping() && __vv.state().vehicle === 'roadbike');
  await wait(500);
  const st = () => { const r = __vv.ride(); return { v: +(r.speed * 3.6).toFixed(1), x: +r.x.toFixed(1), z: +r.z.toFixed(1), road: r.road }; };
  out.start = { vehicle: __vv.state().vehicle, ...st(), guide: T().guide };
  await wait(1500); out.noPedalling = st();
  __kickr.watts = 220; __kickr.rpm = 88; await wait(8000);
  out.pedalling = { ...st(), watts: T().watts, cadence: T().cadence, shown: document.querySelector('.trainer-data').textContent };
  return out;
})()
