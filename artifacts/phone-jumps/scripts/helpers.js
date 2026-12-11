// Installed once per page by the first scene of scenes.json (window.__pj), used by the others.
// Works on the code before the fix too: `__vv.jump({ freeze })` is ignored there.
(() => {
  const v = window.__vv;
  const shown = (el) => {
    if (!el || el.hidden) return false;
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || e.inert) return false;
    }
    return true;
  };
  window.__pj = {
    // What the touch layer offers right now
    controls() {
      const i = document.getElementById('mobile-interact');
      return {
        interact: shown(i) ? i.textContent : null,
        pedals: shown(document.getElementById('mobile-throttle')),
        steer: shown(document.querySelector('[data-hold="steer-left"]')),
        aux: shown(document.getElementById('mobile-aux')),
        map: shown(document.querySelector('[data-mobile-action="KeyM"]')),
        camera: shown(document.querySelector('[data-mobile-action="KeyC"]')),
        menu: shown(document.getElementById('mobile-more')),
      };
    },
    async until(pred, ms = 12000) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        if (pred(v.jump())) return true;
        await v.frames(1);
      }
      return false;
    },
    // A map jump to (x, z), stopped (frozen, when the API has it) where `pred` first holds
    async jumpTo(x, z, pred, freeze = true) {
      v.mapJump(x, z);
      const ok = await this.until(pred);
      if (freeze) v.jump({ freeze: true });
      await v.frames(3);
      return { reached: ok, jump: v.jump(), controls: this.controls(), vehicle: v.state().vehicle };
    },
    async arrive(ms = 12000) {
      const t0 = performance.now();
      while (v.isJumping() && performance.now() - t0 < ms) await v.frames(1);
      await v.frames(5);
      return { jumping: v.isJumping(), controls: this.controls(), vehicle: v.state().vehicle };
    },
  };
  return undefined;
})()
