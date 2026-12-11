// Map jumps out of the Zarzecze core and back, and across the map, recording for each jump the
// textures that reached the GPU for the first time in a DRAWN frame (summary.textureUploads,
// src/debug/hitches.ts) and the hitches from the jump to 3 s after control came back.
// Usage: node scripts/shot.mjs out/ --pos -418,700 --snap --vehicle car --time 13 --weather clear \
//          --hitches --eval @artifacts/jump-texture-warm/scripts/jump-seq.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const targets = window.JUMPS ?? [
    ['zywiec', 2600, 2400],
    ['core-245-246', -245, 246],
    ['p1644--1624', 1644, -1624],
    ['tresna-dam', 2468, -2984],
    ['przegibek-pass', -3288, -8215],
    ['core-245-246-again', -245, 246],
    ['trails', null, null],
    ['oczkow', 4200, -800],
    ['core-245-246-third', -245, 246],
  ];
  const out = [];
  for (const [name, x, z] of targets) {
    const h0 = vv.hitches({ top: 0 });
    const upBefore = h0.textureUploads.length;
    const hitchesBefore = h0.hitches;
    const t0 = performance.now();
    if (x === null) vv.trailJump();
    else vv.mapJump(x, z);
    await sleep(50);
    while (vv.isJumping() && performance.now() - t0 < 30000) await sleep(16);
    const controlMs = Math.round(performance.now() - t0);
    while (vv.state().streaming && performance.now() - t0 < 40000) await sleep(50);
    const settledMs = Math.round(performance.now() - t0);
    await sleep(Math.max(0, controlMs + 3000 - (performance.now() - t0)));
    const h = vv.hitches({ top: 200 });
    const s = vv.state();
    const newHitches = h.hitches - hitchesBefore;
    out.push({
      name,
      controlMs,
      settledMs,
      pos: s.pos,
      drawnTextureUploads: h.textureUploads.slice(upBefore),
      maskedTextureUploadsTotal: h.masked.textureUploads,
      hitches: newHitches,
      textureHitches: h.worst.filter((w) => / texture-upload /.test(w) || /texture /.test(w)).length,
    });
    await sleep(500);
  }
  const s = vv.hitches({ top: 40 });
  const mem = vv.memory(0);
  return { warm: mem.textureWarm ?? null, gpu: mem.gpu, jumps: out, frameMs: s.frameMs, over: s.over, hitches: s.hitches, byCause: s.byCause, masked: s.masked, textureUploads: s.textureUploads, worst: s.worst };
})()
