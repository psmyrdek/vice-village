import { createServer } from 'node:http';
import { openShot } from './shot.mjs';
import { loadPhysics } from './physics.mjs';
import { parseScenario, simulate } from './scenario.mjs';
import { vehiclePool, poolVersion } from './vehicle-pool.mjs';
import { vehicleDrives } from './vehicle-drives.js';

const physicsWorld = await loadPhysics();
const pool = vehiclePool();
let running, idle;
let session;
let queue = Promise.resolve();
async function capture(request, png) {
  if (!session) {
    session = await openShot({ viewport: '960x540', uncapped: true });
    // Spend more of each loading frame on streaming. No player is waiting for input.
    await session.page.evaluate(() => window.__vv.stream({ budget: 50 }));
  }
  const { page, problems } = session;
  const result = await page.evaluate(async ({ request, png }) => {
    try {
      return await window.__vv.snapshot(request, png);
    } finally {
      window.__vv.pause(true);
    }
  }, { request, png });
  if (problems.length) throw new Error(problems.splice(0).join('\n'));
  return result;
}

const server = createServer(async (req, res) => {
  const start = performance.now();
  function send(status, value) {
    res.writeHead(status, {
      'Content-Type': Buffer.isBuffer(value) ? 'image/png' : 'application/json',
      'Cache-Control': 'no-store', 'Server-Timing': 'total;dur=' + (performance.now() - start).toFixed(2),
    });
    res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
  }
  if (req.headers.host !== '127.0.0.1:5399') return send(403, 'Local requests only');
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && pathname === '/vehicles.json') {
      if (req.headers['x-vv-pool'] !== poolVersion) return send(409, 'Different test runner');
      if (running) return send(409, 'Busy');
      clearTimeout(idle);
      running = pool.run();
      try {
        return send(200, await running);
      } finally {
        running = undefined;
        // Bound memory use after an iteration session ends.
        idle = setTimeout(() => {
          running = pool.close().finally(() => { running = undefined; });
        }, 600_000);
      }
    }
    if (req.method !== 'GET') return send(405, 'GET only');
    if (pathname === '/tests.json') {
      return send(200, await vehicleDrives(['mtb', 'roadbike', 'car'], physicsWorld()));
    }
    if (!['/physics.json', '/state.json', '/frame.png'].includes(pathname)) return send(404, 'Unknown endpoint');
    let request;
    try {
      request = parseScenario(searchParams);
    } catch (error) {
      return send(400, error.message);
    }
    if (pathname === '/physics.json') return send(200, simulate(physicsWorld(), request));
    // The browser is stateful. Never interleave two camera/vehicle resets.
    const job = queue.then(() => capture(request, pathname === '/frame.png'));
    queue = job.catch(async () => {
      await session?.close();
      session = undefined;
    });
    const { sample, image } = await job;
    if (image) res.setHeader('X-Vehicle-State', JSON.stringify(sample));
    send(200, image ? Buffer.from(image.split(',')[1], 'base64') : { sample });
  } catch (error) {
    console.error(error);
    send(500, error.message);
  }
});
server.listen(5399, '127.0.0.1', () => console.log('http://127.0.0.1:5399/frame.png?vehicle=mtb&speed=22.5&tick=17'));
async function stop() {
  server.close();
  await Promise.allSettled([queue, running]);
  clearTimeout(idle);
  await Promise.all([session?.close(), pool.close()]);
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
