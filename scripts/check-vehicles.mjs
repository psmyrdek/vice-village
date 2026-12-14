import { mkdirSync, writeFileSync } from 'node:fs';
import { poolVersion, vehiclePool } from './vehicle-pool.mjs';

const started = performance.now();
const elapsed = () => ((performance.now() - started) / 1000).toFixed(1);
mkdirSync('.vv-debug', { recursive: true });

async function browserChecks() {
  let response;
  try {
    response = await fetch('http://127.0.0.1:5399/vehicles.json', {
      method: 'POST', headers: { 'X-VV-Pool': poolVersion }, signal: AbortSignal.timeout(150_000),
    });
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw error;
  }
  if (response?.ok) return response.json();
  if (response && ![404, 405, 409].includes(response.status)) throw new Error(await response.text());

  // A standalone run (including CI) still owns and closes everything it starts.
  const pool = vehiclePool();
  try {
    return await pool.run();
  } finally {
    await pool.close();
  }
}

const [{ drives }, results] = await Promise.all([import('./check-physics.mjs'), browserChecks()]);
for (const { device, rows, timings, errors } of results) {
  if (errors.length || rows.length !== drives.length ||
      drives.some(d => !rows.some(r => r.vehicle === d.vehicle && r.name === d.name))) {
    console.error(device, 'Incomplete run', errors);
    process.exitCode = 1;
  }
  writeFileSync(`.vv-debug/vehicles-${device}.json`, JSON.stringify(rows, null, 2) + '\n');
  const passed = rows.filter(r => !r.failures.length).length;
  const slowest = timings.sort((a, b) => b.total - a.total)[0];
  const detail = slowest ? ['boot', 'settle', 'drive'].map(key =>
    `${key} ${(slowest[key] / 1000).toFixed(1)}s`).join('  ') : '';
  console.log(`${device}  ${passed}/24 passed  ${detail}`);
}

// Group identical failures while preserving the device and full traces for diagnosis.
const failures = new Map();
for (const { device, rows } of results) {
  for (const row of rows) {
    const fast = drives.find(d => d.vehicle === row.vehicle && d.name === row.name);
    if (!fast || JSON.stringify(fast.failures) !== JSON.stringify(row.failures)) {
      console.error('Physics/browser disagreement', device, row.vehicle, row.name);
      process.exitCode = 1;
    }
    if (!row.failures.length) continue;
    const metric = row.grade == null
      ? `gap ${row.gapCm} cm, air ${row.airMs} ms`
      : `${(row.grade * 100).toFixed(1)}% grade, ${(row.start.speed * 3.6).toFixed(1)} → ${(row.finish.speed * 3.6).toFixed(1)} km/h`;
    const issue = `${row.vehicle} ${row.name} — ${row.failures.join(', ')} (${metric})`;
    if (!failures.has(issue)) failures.set(issue, []);
    failures.get(issue).push(device);
  }
}
for (const [issue, devices] of failures) console.error('FAIL', issue, devices.join(', '));
// Show the measured transition on each device, even when the primary drive passes.
for (const { device, rows } of results) {
  const probes = rows.find(r => r.kerb)?.kerb.probes;
  if (!probes?.every(p => p.valid)) continue;
  const [normal, high] = probes;
  const speeds = probes.filter(p => p.rate === normal.rate).sort((a, b) => a.contactKmh - b.contactKmh);
  const firstJump = speeds.findIndex(p => p.jumped);
  const transition = firstJump > 0
    ? `  grounded at ${speeds[firstJump - 1].contactKmh.toFixed(1)}, launched at ${speeds[firstJump].contactKmh.toFixed(1)} km/h`
    : '';
  console.log(`${device} MTB kerb  ${normal.gapCm} cm at 30 Hz, ${high.gapCm} cm at 60 Hz${transition}`);
}
if (failures.size) process.exitCode = 1;
console.log(`Total ${elapsed()}s  Reports in .vv-debug/vehicles-*.json`);
