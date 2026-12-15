// Runs the scene until people have come to the terrace, then reports who is there
(async () => {
  for (let i = 0; i < 25; i++) {
    await __vv.frames(30);
    const on = __vv.villagers(424, -108, 14).near.filter((v) => v.spot && v.spot.startsWith('terrace'));
    if (on.length >= 7) break;
  }
  return __vv.villagers(424, -108, 14).near.map((v) => [v.mode, v.spot, v.pos.map((n) => +n.toFixed(2)), v.act]);
})()
