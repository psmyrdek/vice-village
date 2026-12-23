// Shared by the Node physics runner and live game pages. Distances in metres, speeds in m/s.
export async function vehicleDrives(vehicles, __vv, group) {
  const hz = 30;
  const street = [150, -1.1, -85.3]; // Wyszyńskiego, straight towards the lake
  const scenarios = [
    { name: 'straight', pos: street },
    { name: 'wet brake', pos: street, weather: 'storm', time: 22 },
    { name: 'steer', pos: street },
    { name: 'kerb', pos: [150, -1.1, -70] },
    { name: 'handbrake/hop', pos: street },
    // Coast from the same speed on level asphalt and in both directions on Przegibek.
    { name: 'Tresna', pos: [2360, -3099, 84.2], slope: 0 },
    { name: 'uphill', pos: [-2252, -8347.1, 65.29], slope: 1 },
    { name: 'downhill', pos: [-2260.2, -8350.86, -114.71], slope: -1 },
  ];
  // Find the contact in the real drive, then isolate it. Remove pedalling, braking
  // and steering, and approach the same edge with only speed or timestep changed.
  async function probeKerb(scene, edge) {
    const pos = [edge.x + 1.6 * Math.sin(edge.heading), edge.z + 1.6 * Math.cos(edge.heading), scene.pos[2]];
    const probes = [];
    async function cross(speed, rate) {
      await __vv.apply({ ...scene, pos, settleFrames: 2 });
      __vv.rollingStart(speed);
      const trace = [];
      await __vv.drive(step => {
        trace.push(__vv.ride());
        return step >= rate ? null : { throttle: 0, brake: 0, steer: 0, handbrake: false, sprint: false };
      }, rate);
      const hit = trace.findIndex(s => s.pavement);
      const launch = trace.findIndex(s => s.airborne);
      const peak = Math.max(...trace.map(s => s.gap));
      const probe = {
        rate, speed, hit, launch, contactKmh: hit > 0 ? trace[hit].speed * 3.6 : null,
        gapCm: Math.round(100 * peak), jumped: launch >= 0 || peak >= 0.2,
        valid: hit > 0 && trace[0].road && trace.every(s => !s.water && Number.isFinite(s.gap)),
      };
      probes.push(probe);
      return probe;
    }
    const fast = await cross(edge.speed, hz);
    await cross(edge.speed, 60);
    const slow = await cross(3.5, hz);
    // Narrow the observed transition without assuming a specific launch speed.
    if (fast.valid && fast.jumped && slow.valid && !slow.jumped) {
      let lo = slow.speed, hi = fast.speed;
      for (let i = 0; i < 4; i++) {
        const mid = await cross((lo + hi) / 2, hz);
        if (!mid.valid) break;
        if (mid.jumped) hi = mid.speed;
        else lo = mid.speed;
      }
    }
    return { pos, probes };
  }

  const rows = [];
  // Finish all vehicles in one neighbourhood before streaming the next.
  const flatSpeeds = new Map();
  for (const { name, pos, slope, weather = 'clear', time = 14 } of scenarios) {
    const coast = slope !== undefined;
    if (group && group !== (coast ? 'coast' : 'street')) continue;
    for (const vehicle of vehicles) {
      __vv.prepareVehicle?.(vehicle);
      const scene = { vehicle, pos, weather, time };
      if (slope) __vv.brakeHold(true);
      const state = await __vv.apply(scene);
      if (coast) {
        __vv.brakeHold(false);
        __vv.rollingStart(6);
      }
      const failures = [];
      const check = (ok, message) => { if (!ok) failures.push(message); };
      check(state.vehicle === vehicle && state.weather.state === weather, 'scene mismatch');
      if (name === 'wet brake') check(state.dark && state.weather.grip < 1, 'expected wet night');

      const samples = [];
      let action;
      await __vv.drive(step => {
        const s = __vv.ride();
        const d = Math.hypot(s.x - pos[0], s.z - pos[1]);
        samples.push({ ...s, d, step });
        if (![s.x, s.y, s.z, s.heading, s.speed, s.gap].every(Number.isFinite)) {
          failures.push('non-finite motion');
          return null;
        }
        if (step >= 8 * hz) {
          failures.push('drive timed out');
          return null;
        }
        const input = { throttle: +(s.speed < 7), sprint: true, brake: 0, steer: 0, handbrake: false };
        if (coast) return step >= 1.5 * hz ? null : { ...input, throttle: 0, sprint: false };
        if (['straight', 'kerb'].includes(name)) return d >= 23 ? null : input;
        if (!action && s.speed >= 5.5) action = samples.at(-1);
        if (!action) return input;
        const ticks = step - action.step;
        if (name === 'wet brake') {
          if (s.speed < 0.5) return null;
          return { ...input, throttle: 0, brake: 1 };
        }
        if (ticks >= 24) return null;
        if (name === 'steer') return { ...input, steer: 0.35 };
        return { ...input, throttle: 0, handbrake: ticks < 16 };
      }, hz);

      const first = samples[0], last = samples.at(-1);
      const air = samples.filter(s => s.airborne);
      const peak = samples.reduce((a, b) => a.gap > b.gap ? a : b);
      check(first.road && !first.pavement && Math.abs(first.speed - (coast ? 6 : 0)) < 0.5, 'bad road start');
      check(!samples.some(s => s.water), 'entered water');
      check(samples.every(s => s.speed > -0.8), 'unexpected reverse');
      let grade, gravityRatio, kerb;
      if (coast) {
        grade = (last.y - first.y) / last.d;
        check(last.d > 5 && last.step === 1.5 * hz, 'incomplete coast');
        if (slope === 0) {
          check(Math.abs(grade) < 0.015, 'expected level road');
          check(last.speed < first.speed, 'missing rolling resistance');
          flatSpeeds.set(vehicle, last.speed);
        } else {
          check(grade * slope > 0.04, 'expected at least 4% slope');
          // Engine braking can slow the car even downhill. Compare against level coasting.
          // Compare the observed speed difference to g sin(theta) t. Allow for
          // filtered normals, different drag as speed changes, and engine braking.
          const gravityDelta = 9.81 * grade / Math.hypot(1, grade) * last.step / hz;
          gravityRatio = (flatSpeeds.get(vehicle) - last.speed) / gravityDelta;
          check(gravityRatio > 0.4 && gravityRatio < 1.6, 'incorrect slope response');
          if (vehicle !== 'car' && slope < 0) check(last.speed > first.speed, 'no downhill acceleration');
        }
      }
      if (['straight', 'kerb'].includes(name)) {
        const forward = -(last.x - pos[0]) * Math.sin(first.heading) - (last.z - pos[1]) * Math.cos(first.heading);
        check(forward >= 22 && last.speed > 5, 'failed to reach target at speed');
        check(samples.every(s => Math.abs(s.heading - first.heading) < 0.05), 'heading drift');
      }
      if (name === 'kerb') {
        const edge = samples.find(s => s.pavement);
        check(edge && edge.speed > 5 && last.d - edge.d > 4, 'missed kerb at speed');
        if (edge && vehicle === 'mtb') {
          kerb = await probeKerb(scene, edge);
          check(kerb.probes.every(p => p.valid), 'kerb probe missed contact');
          check(!kerb.probes.some(p => p.jumped), 'coasting launch');
          const [normal, high] = kerb.probes;
          check(normal.jumped === high.jumped && Math.abs(normal.gapCm - high.gapCm) <= 10,
            'frame-rate dependent lift');
        }
      } else {
        check(samples.every(s => s.road && !s.pavement), 'left lane surface');
      }
      if (name === 'handbrake/hop' && vehicle === 'mtb') {
        check(action && air[0]?.step === action.step + 1 && peak.gap > 0.2 && peak.gap < 0.8 &&
          !last.airborne && last.gap < 0.1, 'expected hop and landing');
      } else {
        check(!air.length, 'uncommanded launch');
        check(peak.gap < 0.2, 'excess lift');
      }
      if (name === 'wet brake') check(action && Math.hypot(last.x - action.x, last.z - action.z) < 5 &&
        Math.abs(last.speed) < 0.8, 'failed stop');
      if (name === 'handbrake/hop' && vehicle !== 'mtb') check(action && last.speed < 3.5, 'weak handbrake');
      if (name === 'steer') check(action && last.heading - action.heading > 0.05 && last.heading - action.heading < 1.2, 'incorrect turn');
      const url = '/?' + new URLSearchParams({ ...scene, features: 'traffic=0,villagers=0' });
      rows.push({ ...scene, url, name, failures, grade, gravityRatio, kerb, start: first, finish: last, action, metres: +last.d.toFixed(1),
        peakKmh: Math.round(Math.max(...samples.map(s => s.speed)) * 3.6),
        gapCm: Math.round(peak.gap * 100), airMs: Math.round(air.length * 1000 / hz),
        ...(failures.length ? { samples } : {}) });
    }
  }
  return rows;
}
