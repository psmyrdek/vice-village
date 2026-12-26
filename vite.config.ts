import { applyPatch } from 'diff';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

// Keep the fork as a reviewable delta against the pinned MIT distribution.
// Load at the original path so examples, the game and postprocessing share one core.
function threeFork(): Plugin {
  const patch = fileURLToPath(new URL('./vendor/three/renderer.patch', import.meta.url));
  return {
    name: 'vv-three-fork',
    enforce: 'pre',
    transform(source, id) {
      if (!id.split('?')[0].endsWith('/three/build/three.module.js')) return;
      this.addWatchFile(patch);
      const code = applyPatch(source, readFileSync(patch, 'utf8'));
      if (code === false) this.error('Rebase vendor/three/renderer.patch against the installed Three.js');
      return code;
    },
  };
}

// A re-run deploys a fresh set of URLs even when the commit hasn't changed.
function deploymentVersion(): string {
  const { GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, GITHUB_SHA } = process.env;
  if (GITHUB_RUN_NUMBER && GITHUB_RUN_ATTEMPT && GITHUB_SHA) {
    return `${GITHUB_RUN_NUMBER}.${GITHUB_RUN_ATTEMPT}-${GITHUB_SHA.slice(0, 7)}`;
  }
  return `local-${Date.now().toString(36)}`;
}

export default defineConfig(({ command }) => {
  const version = command === 'build' ? deploymentVersion() : 'dev';
  return {
    optimizeDeps: { exclude: ['three'] },
    plugins: [threeFork(), hitchLog(), {
      name: 'vv-version',
      transformIndexHtml(html) {
        return html.replaceAll('__VV_VERSION__', version);
      },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) });
      },
    }],
    define: { __VV_VERSION__: JSON.stringify(version) },
    build: {
      assetsDir: `assets/${version}`,
      // Top-level await lets ground data download alongside the game.
      target: ['es2022', 'chrome98', 'edge98', 'firefox94', 'safari15.4'],
    },
  };
});
