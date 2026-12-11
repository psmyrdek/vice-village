// A sequence of map jumps across the basin and up to the pass, the way a player uses the full map.
// For each jump: ms until the player has control again (`controlMs`), whether the world was still
// streaming at that moment, ms until it stopped streaming (`settledMs`), and the hitches recorded
// from the jump to 3 s after control came back.
// Usage: node scripts/shot.mjs out/ --pos -418,700 --snap --vehicle car --time 13 --weather clear \
//          --hitches --eval @artifacts/smart-streaming/scripts/teleport-seq.js
(async () => {
  const vv = window.__vv;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jumping = () => (typeof vv.isJumping === 'function' ? vv.isJumping() : false);
  const targets = window.JUMPS ?? [
    ['zywiec', 2600, 2400],
    ['dam', 2468, -2984],
    ['oczkow', 4200, -800],
    ['trails', null, null],
    ['zarzecze', -418, 700],
    ['pietrzykowice', 1500, 3000],
    ['tresna', 1700, -1900],
  ];
  const out = [];
  for (const [name, x, z] of targets) {
    const before = vv.hitches().hitches;
    const t0 = performance.now();
    if (x === null) vv.trailJump();
    else vv.mapJump(x, z);
    await sleep(50);
    while (jumping() && performance.now() - t0 < 30000) await sleep(16);
    const controlMs = Math.round(performance.now() - t0);
    const streamingAtControl = vv.state().streaming;
    while (vv.state().streaming && performance.now() - t0 < 40000) await sleep(50);
    const settledMs = Math.round(performance.now() - t0);
    await sleep(Math.max(0, controlMs + 3000 - (performance.now() - t0)));
    const h = vv.hitches({ top: 40 });
    const s = vv.state();
    out.push({ name, controlMs, streamingAtControl, settledMs, hitches: h.hitches - before, pos: s.pos, vehicle: s.vehicle, onRoad: s.onRoad, terrainY: s.terrainY });
    await sleep(500);
  }
  const s = vv.hitches({ top: 30 });
  return { jumps: out, frameMs: s.frameMs, over: s.over, hitches: s.hitches, byCause: s.byCause, worst: s.worst };
})()
