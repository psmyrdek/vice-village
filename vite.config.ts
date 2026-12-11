import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * Dev server only: `POST /__vv/hitches` stores the hitch telemetry of a debug session
 * (src/debug/hitches.ts, sent by `__vv.saveHitches()` and every 10 s by itself) in
 * `.vv-debug/hitches/<session>.json` and `.vv-debug/hitches/latest.json` (gitignored), so an
 * agent can read what a scripted drive hitched on after the browser is gone.
 */
function hitchLog(): Plugin {
  const dir = fileURLToPath(new URL('./.vv-debug/hitches', import.meta.url));
  return {
    name: 'vv-hitch-log',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__vv/hitches', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            const doc = JSON.parse(text) as { session?: string; records?: unknown[] };
            const session = String(doc.session ?? 'unknown').replace(/[^\w.-]/g, '_');
            mkdirSync(dir, { recursive: true });
            const file = join(dir, `${session}.json`);
            const pretty = JSON.stringify({ savedAt: new Date().toISOString(), ...doc }, null, 1);
            writeFileSync(file, pretty);
            writeFileSync(join(dir, 'latest.json'), pretty);
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ file, hitches: doc.records?.length ?? 0 }));
          } catch (err) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [hitchLog()],
  // The browsers the game runs on at all (three r174 needs WebGL2; structuredClone): top-level
  // await lets the bundle download alongside the preloaded ground data (src/world/terrainData.ts)
  build: { target: ['es2022', 'chrome98', 'edge98', 'firefox94', 'safari15.4'] },
});
