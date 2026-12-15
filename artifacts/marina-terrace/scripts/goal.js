// Waits for the crowd, then a goal on the screen: who throws their arms up
(async () => {
  for (let i = 0; i < 25; i++) {
    await __vv.frames(30);
    if (__vv.villagers(424, -108, 14).near.filter((v) => v.spot && v.spot.startsWith('terrace')).length >= 6) break;
  }
  __vv.matchGoal();
  await __vv.frames(45);
  return __vv.villagers(424, -108, 14).near.map((v) => [v.spot, v.act]);
})()
