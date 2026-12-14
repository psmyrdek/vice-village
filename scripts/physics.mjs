import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadPhysics() {
  const dir = mkdtempSync(join(tmpdir(), 'vv-physics-'));
  const outfile = join(dir, 'world.mjs');
  try {
    await build({
      entryPoints: ['scripts/physics-world.mjs'], bundle: true, platform: 'node',
      format: 'esm', outfile, loader: { '.png': 'empty' },
    });
    return (await import(pathToFileURL(outfile))).physicsWorld;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
