// The exit button of a hoops round and of a match against everything else on screen, on every kind
// of screen: node artifacts/game-exit-button/scripts/overlap.mjs [out-dir for pictures]
import { openShot } from '../../../scripts/shot.mjs';
const dir = process.argv[2];
let bad = 0;
for (const [name, opts] of [
  ['desktop', { viewport: '1440x810' }], ['desktop-small', { viewport: '1024x640' }],
  ['phone', { mobile: true }], ['phone-small', { mobile: true, viewport: '320x568' }],
  ['phone-landscape', { mobile: true, viewport: '844x390' }], ['phone-landscape-small', { mobile: true, viewport: '667x375' }],
]) {
  const s = await openShot(opts);
  for (const game of ['hoops', 'match']) {
    const r = await s.page.evaluate(async (game) => {
      const v = window.__vv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
      if (game === 'hoops') { await v.apply({ vehicle: 'foot', time: 14, weather: 'clear' }); v.hoops({ start: 0 }); }
      else { v.hoops({ leave: true }); await wait(500); v.match({ opponent: 0, seed: 1 }); }
      await wait(5000);
      const x = document.querySelector(game === 'hoops' ? '.hoop-x' : '.mh-leave'), a = x.getBoundingClientRect();
      const root = x.parentElement, hits = [];
      for (const e of document.querySelectorAll('body *')) {
        if (e === x || x.contains(e) || e.contains(x)) continue;
        const c = getComputedStyle(e), b = e.getBoundingClientRect();
        if (e.tagName === 'CANVAS' && b.width >= innerWidth || c.visibility === 'hidden' || +c.opacity === 0 || !b.width || !e.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;
        const seen = e.matches('button, a, canvas, svg, img, input') || c.backgroundColor !== 'rgba(0, 0, 0, 0)' || [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
        if (seen && b.width < innerWidth * 0.95 && b.left < a.right + 2 && b.right > a.left - 2 && b.top < a.bottom + 2 && b.bottom > a.top - 2) hits.push(`${e.tagName.toLowerCase()}#${e.id}.${e.className?.baseVal ?? e.className}`);
      }
      const top = document.elementFromPoint((a.left + a.right) / 2, (a.top + a.bottom) / 2);
      return { shown: !!a.width, inside: a.left >= 0 && a.top >= 0 && a.right <= innerWidth && a.bottom <= innerHeight, pressable: x === top || x.contains(top), hits: [...new Set(hits)], at: [a.left, a.top, a.width, a.height].map(Math.round) };
    }, game);
    const ok = r.shown && r.inside && r.pressable && r.hits.length === 0;
    if (!ok) bad++;
    console.log(ok ? 'ok  ' : 'FAIL', name, game, JSON.stringify(r));
    if (dir) await s.page.screenshot({ path: `${dir}/${name}-${game}.png` });
  }
  await Promise.race([s.close(), new Promise((r) => setTimeout(r, 4000))]);
}
process.exit(bad ? 1 : 0);
