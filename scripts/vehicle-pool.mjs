import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openShot, openShotServer } from './shot.mjs';

// Never borrow a pool from another checkout or a different version of the runner.
const version = createHash('sha256').update(process.cwd());
for (const path of ['vehicle-pool.mjs', 'shot.mjs', 'frames.mjs']) version.update(readFileSync(new URL(path, import.meta.url)));
export const poolVersion = version.digest('hex');

const devices = {
  desktop: {},
  portrait: { mobile: true },
  landscape: { mobile: true, viewport: '844x390' },
};

// This runs in the same game page on every pass. Apply each scene via the
// debug API. Loading a new URL here would discard the entire WebGL world.
async function drivePage(group) {
  const vv = window.__vv;
  const times = { settle: 0, drive: 0 };
  vv.pause(false);
  try {
    const { vehicleDrives } = await import('/scripts/vehicle-drives.js');
    vv.features('traffic=0,villagers=0');
    vv.stream({ budget: 50 });
    const timed = (key, fn) => async (...args) => {
      const t = performance.now();
      const value = await fn(...args);
      times[key] += performance.now() - t;
      return value;
    };
    const rows = await vehicleDrives(['mtb', 'roadbike', 'car'], {
      prepareVehicle: vv.prepareVehicle, rollingStart: vv.rollingStart, ride: vv.ride, brakeHold: vv.brakeHold,
      apply: timed('settle', vv.prepareDrive),
      drive: timed('drive', (control, hz) => vv.drive(control, hz, 12)),
    }, group);
    return { rows, times };
  } finally {
    vv.brakeHold(false);
    vv.pause(true);
  }
}

export function vehiclePool() {
  let server;
  let changed = false;
  const pages = new Map();

  async function worker(device, group, reload) {
    const key = device + group;
    const start = performance.now();
    let session = pages.get(key);
    const cold = !session || reload;
    try {
      if (!session) {
        session = await openShot({ url: server.resolvedUrls.local[0], uncapped: true, quiet: true, fresh: true, timeout: 120_000, ...devices[device] });
        pages.set(key, session);
      } else if (reload) {
        await session.page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
        await session.waitReady();
      }
      const boot = cold ? performance.now() - start : 0;
      const { rows, times } = await session.page.evaluate(drivePage, group);
      if (session.problems.length) throw new Error(session.problems.join('\n'));
      return { rows, times: { boot, ...times, total: performance.now() - start } };
    } catch (error) {
      pages.delete(key);
      await session?.close();
      throw new Error(key + ' ' + error.message);
    }
  }

  return {
    async run() {
      if (!server) {
        server = await openShotServer();
        server.watcher.on('all', (_, path) => {
          if (/\/(src|public)\/|\/(index\.html|vehicle-drives\.js|vite\.config\.ts)$/.test(path)) changed = true;
        });
      }
      const reload = changed;
      changed = false;
      const results = await Promise.all(Object.keys(devices).map(async device => {
        const jobs = await Promise.allSettled([worker(device, 'street', reload), worker(device, 'coast', reload)]);
        const rows = [], timings = [], errors = [];
        for (const job of jobs) {
          if (job.status === 'rejected') errors.push(job.reason.message);
          else {
            rows.push(...job.value.rows);
            timings.push(job.value.times);
          }
        }
        return { device, rows, timings, errors };
      }));
      if (changed) throw new Error('Game files changed during the run');
      return results;
    },
    async close() {
      await Promise.all([...pages.values()].map(page => page.close()));
      pages.clear();
      await server?.close();
      server = undefined;
    },
  };
}
