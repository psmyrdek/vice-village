// npm run shot -- ... --eval @artifacts/traffic-blender/follow.js
(async () => {
  const v = window.__vv;
  const [px, , pz] = v.state().pos;
  const distance = c => Math.hypot(c.pos[0] - px, c.pos[2] - pz);
  const cars = () => v.traffic().filter(c => c.model !== 'cyclist' && c.drawn);
  const target = cars().filter(c => c.speedKmh > 2).sort((a, b) => distance(a) - distance(b))[0];
  if (!target) throw new Error('No moving car');
  const [x, y, z] = target.pos;
  const a = (target.headingDeg + 36) * Math.PI / 180;
  await v.apply({ cam: [x + 6 * Math.sin(a), y + 1.5, z + 6 * Math.cos(a)], look: [x, y + .7, z], fov: 38, settleFrames: 1 });
  v.pause(true);
  function sample(enabled) {
    v.features({ trafficDetail: enabled });
    v.advance(3, 60);
    const car = cars().find(c => c.model === target.model && Math.hypot(c.pos[0] - x, c.pos[2] - z) < 6);
    if (!car || car.detailed !== enabled) throw new Error('Traffic LOD mismatch');
    return [car.model, car.speedKmh, car.detailed, car.wheelGap];
  }
  return { far: sample(false), near: sample(true), nan: v.nanCheck(), drift: v.frozen().drift };
})()
