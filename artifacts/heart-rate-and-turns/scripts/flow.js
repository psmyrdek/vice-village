(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 30000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) return false; await wait(50); } return true; };
  const T = () => __vv.trainer(), out = {};
  const [act, heart] = document.querySelectorAll('.trainer-device button'), card = document.querySelector('.trainer-modal');
  const open = () => !card.classList.contains('hidden');
  document.querySelector('.trainer-btn').click();
  out.idle = { open: open(), trainer: T().state, heart: T().heart };
  __strap.failFirst = true; heart.click(); await until(() => T().hr === 142);
  out.heartOnly = { state: T().heart, opens: __strap.opens, live: document.querySelector('.trainer-live').innerText, trainer: T().state };
  act.click(); await until(() => T().state === 'connected');
  out.closedAfterBoth = !open();
  await until(() => !__vv.isJumping() && __vv.state().vehicle === 'roadbike');
  __kickr.watts = 220; __kickr.rpm = 88; await wait(4000);
  out.riding = document.querySelector('.trainer-data').innerText;
  __strap.contact = false; await wait(1200); out.offSkin = T().hr; __strap.contact = true; await wait(1200);
  __strap.off = true; await wait(5600); out.silent = T().hr; __strap.off = false; await wait(1200);
  __strap.refuse = true; __strap.drop(); await wait(3200); out.lost = { state: T().heart, hr: T().hr, trainer: T().state, watts: T().watts };
  __strap.refuse = false; await until(() => T().hr === 142); out.back = T().heart;
  // how long the exits are on offer at each junction: s before it, and how far past it they go
  const seen = []; let cur = null; const end = performance.now() + 100000;
  while (performance.now() < end) { const c = T().choice, v = __vv.ride().speed * 3.6;
    if (c) { const key = c.exits.map((e) => JSON.stringify(e)).join(); if (cur?.key !== key) seen.push(cur = { key, first: +c.dist.toFixed(), kmh: +v.toFixed(1), t0: performance.now() }); cur.last = +c.dist.toFixed(1); cur.s = +((performance.now() - cur.t0) / 1000).toFixed(1); } else cur = null;
    await wait(50); }
  out.junctions = seen.map(({ key, t0, ...r }) => r);
  out.recorded = T().rides[0];
  return out;
})()
