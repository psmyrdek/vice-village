// Weather transition soak test, run in the page through `npm run shot -- --eval @<this file>`.
// Options come from window.__WL (set by a one-line prefix, see README):
//   n      transitions (default 60)
//   mode   'natural': the weather picks its own next state through the timed blend
//                     (__vv.weatherTransition, falls back to 'force' on builds without it)
//          'cycle':   all six states in order through the same timed blend
//          'force':   __vv.apply({ weather }) through all six states in order
//   blend  blend seconds for 'natural' (default 3), hold seconds after it (default 1)
//   drive  true: the car drives a loop of positions around the start while it runs
// Per transition it records the longest frame (rAF gap), JS heap, three.js GPU objects and
// programs, scene object count, audio nodes created and DOM nodes.
(async () => {
  const o = Object.assign({ n: 60, mode: 'natural', blend: 3, hold: 1, drive: true }, window.__WL || {});
  const vv = window.__vv;
  const r = vv.renderer;

  // Audio nodes created (the game's AudioContext is created lazily; count every create*)
  const AC = window.BaseAudioContext || window.AudioContext;
  window.__audioCreated = window.__audioCreated || 0;
  if (AC && !AC.prototype.__wlPatched) {
    AC.prototype.__wlPatched = true;
    for (const k of Object.getOwnPropertyNames(AC.prototype)) {
      if (!k.startsWith('create')) continue;
      const fn = AC.prototype[k];
      if (typeof fn !== 'function') continue;
      AC.prototype[k] = function (...a) { window.__audioCreated++; return fn.apply(this, a); };
    }
  }

  // Frame gaps
  let maxGap = 0;
  let last = performance.now();
  let running = true;
  const gaps = [];
  const tick = (t) => {
    const g = t - last;
    last = t;
    if (g > maxGap) maxGap = g;
    gaps.push(g);
    if (running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const sceneCount = () => { let c = 0; vv.scene.traverse(() => c++); return c; };
  const snap = () => ({
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10 : null,
    geo: r.info.memory.geometries,
    tex: r.info.memory.textures,
    prog: r.info.programs ? r.info.programs.length : null,
    objs: sceneCount(),
    audio: window.__audioCreated,
    dom: document.getElementsByTagName('*').length,
    lights: visibleLights(),
  });
  // Lights three.js counts (visible all the way up): the light counts are part of every lit shader
  const visibleLights = () => {
    let p = 0, sp = 0, d = 0;
    vv.scene.traverseVisible((o) => { if (o.isPointLight) p++; else if (o.isSpotLight) sp++; else if (o.isDirectionalLight) d++; });
    return `D${d}P${p}S${sp}`;
  };

  const order = vv.weathers;
  const natural = o.mode !== 'force' && typeof vv.weatherTransition === 'function';
  const start = vv.state();
  const p0 = start.pos;
  const rows = [];
  const base = snap();
  let keysBefore = new Map((r.info.programs || []).map((p) => [p.cacheKey, p]));
  for (let i = 0; i < o.n; i++) {
    if (o.drive && i % 3 === 0) {
      // move around a 60 m circle so the mover, its lights and the streamer keep working
      const a = (i / 3) * 0.9;
      await vv.apply({ pos: [p0[0] + Math.cos(a) * 60, p0[2] + Math.sin(a) * 60], snap: true, settleFrames: 2 });
    }
    maxGap = 0;
    gaps.length = 0;
    const from = vv.state().weather.state;
    if (natural) {
      // 'cycle': all six states in order through the timed blend; 'natural': the game's own pick
      vv.weatherTransition(o.mode === 'cycle' ? order[(order.indexOf(from) + 1) % order.length] : null, o.blend, o.mode === 'cycle' ? 600 : o.hold);
      await sleep((o.blend + o.hold) * 1000 + 300);
    } else {
      const next = order[(order.indexOf(from) + 1) % order.length];
      await vv.apply({ weather: next, settleFrames: 2 });
      await sleep(o.forceWait || 1200);
    }
    const sorted = [...gaps].sort((a, b) => a - b);
    const s = snap();
    // Programs built during this transition: which cache-key fields differ from the nearest old one
    const nowKeys = new Map((r.info.programs || []).map((p) => [p.cacheKey, p]));
    const added = [...nowKeys.keys()].filter((k) => !keysBefore.has(k));
    let newPrograms;
    if (added.length > 3) {
      const fieldCount = {};
      for (const k of added.slice(0, 40)) {
        const a = k.split(',');
        let best = null;
        let bestD = 1e9;
        for (const ok of keysBefore.keys()) {
          const b = ok.split(',');
          if (b.length !== a.length) continue;
          let d = 0;
          for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) d++;
          if (d < bestD) { bestD = d; best = b; }
        }
        if (best) for (let j = 0; j < a.length; j++) if (a[j] !== best[j]) { const f = `#${j}:${best[j]}->${a[j]}`; fieldCount[f] = (fieldCount[f] || 0) + 1; }
      }
      newPrograms = { count: added.length, fieldChanges: fieldCount };
    }
    keysBefore = nowKeys;
    rows.push({
      newPrograms,
      i, from, to: vv.state().weather.state, dark: vv.state().dark,
      maxFrameMs: Math.round(maxGap), p50: Math.round(sorted[sorted.length >> 1] || 0),
      ...s,
    });
  }
  running = false;
  const end = snap();
  const first = rows.slice(0, 6);
  const lastRows = rows.slice(-6);
  const maxOf = (k, rs) => Math.max(...rs.map((x) => x[k]));
  return {
    mode: natural ? o.mode : 'force',
    tier: start.quality ? start.quality.tier : null,
    time: start.time,
    base,
    end,
    worstFrameMs: maxOf('maxFrameMs', rows),
    worstFrameFirst6: maxOf('maxFrameMs', first),
    worstFrameLast6: maxOf('maxFrameMs', lastRows),
    medianFrameMs: rows.map((x) => x.p50).sort((a, b) => a - b)[rows.length >> 1],
    rows,
  };
})()
