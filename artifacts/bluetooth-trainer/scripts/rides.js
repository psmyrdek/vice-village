// A ride recorded, stopped, downloaded, cut off by a reload and gone on with (needs fake-kickr.js first).
// The reload is a second copy of the game in a frame: same origin, same stored rides.
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 40000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) return false; await wait(50); } return true; };
  const out = {};
  const files = [];
  const grab = (w) => {
    const make = w.URL.createObjectURL.bind(w.URL);
    w.URL.createObjectURL = (b) => { if (b.name?.endsWith('.fit')) files.push(b); return make(b); };
    w.HTMLAnchorElement.prototype.click = function () { out.lastName = this.download; };
  };
  grab(window);
  const $ = (s, d = document) => d.querySelector(s);
  const rides = (w = window) => w.__vv.trainer().rides.map((r) => ({ ...r }));
  out.before = { rides: rides().length, button: $('.rides-btn').getClientRects().length };
  __kickr.cancel = false;
  $('.trainer-btn').click();
  await until(() => __vv.trainer().guide.active && !__vv.isJumping());
  await wait(3000); out.notPedalling = rides().length;
  __kickr.watts = 240; __kickr.rpm = 90; await wait(14000);
  out.riding = rides()[0];
  __kickr.watts = 0; __kickr.rpm = 0;
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS' })); await until(() => __vv.ride().speed < 0.1); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyS' }));
  await wait(9000); out.stopped = rides()[0];
  __kickr.watts = 200; __kickr.rpm = 85; await wait(7000);
  // Cut off
  const left = rides()[0]; __vv.trainer(null); await wait(1500);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:99999';
  frame.src = location.href; document.body.append(frame);
  await until(() => frame.contentWindow?.__vv?.trainer && frame.contentWindow.__vv.trainer().rides?.length > 0, 90000);
  const w = frame.contentWindow; out.left = left; out.reloaded = rides(w);
  grab(w);
  await wait(6000);
  w.__vv.trainer({ watts: 180, cadence: 80 }); await until(() => w.__vv.trainer().guide.active && !w.__vv.isJumping()); await wait(9000);
  out.resumed = rides(w);
  $('.rides-btn', w.document).click(); await wait(200);
  $('.trainer-card > button:not(.trainer-close)', w.document).click(); await wait(800);
  out.finished = rides(w);
  $('.trainer-rides li button', w.document).click(); await until(() => files.length > 0);
  out.fit = btoa(String.fromCharCode(...new Uint8Array(await files[0].arrayBuffer())));
  w.__vv.trainer({ watts: 180, cadence: 80 }); await wait(7000); out.another = rides(w).map((r) => r.done);
  $('.rides-btn', w.document).click(); await wait(1200);
  out.row = $('.trainer-rides', w.document).innerText;
  return out;
})()
