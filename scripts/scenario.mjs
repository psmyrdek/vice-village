// Canonical wire format. Distances are metres, heading degrees, starting speed km/h.
export function parseScenario(query) {
  const values = new Map();
  for (const [key, value] of query) {
    if (values.has(key) || !value.trim()) throw new Error('Invalid parameter ' + key);
    values.set(key, value);
  }
  function take(key, fallback) {
    const value = values.get(key) ?? fallback;
    values.delete(key);
    return value;
  }
  function choice(key, options) {
    const v = take(key, options[0]);
    if (!options.includes(v)) throw new Error('Invalid ' + key);
    return v;
  }
  function num(key, fallback, min, max) {
    const n = Number(take(key, fallback));
    if (!(n >= min && n <= max)) throw new Error('Invalid ' + key);
    return n;
  }
  function triple(key, fallback) {
    const parts = take(key, fallback)?.split(',');
    if (parts?.length !== 3 || parts.some(p => !p.trim() || !(Math.abs(Number(p)) <= 20000))) {
      throw new Error('Expected three coordinates for ' + key);
    }
    return parts.map(Number);
  }
  const scene = {
    vehicle: choice('vehicle', ['mtb', 'roadbike', 'car']),
    pos: triple('pos', '165.475,-6.733,-70'),
    time: num('time', 14, 0, 24),
    weather: choice('weather', ['clear', 'cloudy', 'overcast', 'lightRain', 'storm', 'fog', 'snow']),
    fov: num('fov', 38, 10, 120),
  };
  const camera = choice('camera', ['side', 'chase', 'fixed']);
  if (camera === 'fixed') {
    scene.cam = triple('cam');
    scene.look = triple('look');
  }
  const tick = num('tick', 0, 0, 600);
  if (!Number.isInteger(tick)) throw new Error('Expected an integer tick');
  const speed = num('speed', 0, 0, 240);
  const hz = num('hz', 30, 20, 120);
  const input = {
    throttle: num('throttle', 0, 0, 1), brake: num('brake', 0, 0, 1), steer: num('steer', 0, -1, 1),
    handbrake: choice('handbrake', ['0', '1']) === '1', sprint: choice('sprint', ['0', '1']) === '1',
    pitch: num('pitch', 0, -1, 1),
  };
  if (values.size) throw new Error('Unknown parameter ' + values.keys().next().value);
  return { scene, camera, tick, hz, speed, input };
}

export function simulate(world, { scene, tick, hz, speed, input }) {
  world.apply(scene);
  world.rollingStart(speed / 3.6);
  const samples = [];
  world.drive(step => {
    samples.push(world.ride());
    return step === tick ? null : input;
  }, hz);
  return { sample: samples.at(-1), samples };
}
