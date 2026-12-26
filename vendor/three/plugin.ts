import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyPatch } from 'diff';
import { REVISION } from 'three';
import type { Plugin } from 'vite';

// Keep the fork as a reviewable delta against the pinned MIT distribution.
// Load at the original path so examples, the game and postprocessing share one core.
export function threeFork(): Plugin {
  if (REVISION !== '174') {
    throw new Error(`The renderer patch targets Three.js r174. Rebase it before using r${REVISION}.`);
  }
  const patch = fileURLToPath(new URL('./renderer.patch', import.meta.url));
  return {
    name: 'vv-three-fork',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { exclude: ['three'] } }),
    transform(source, id) {
      if (!id.split('?')[0].endsWith('/three/build/three.module.js')) return;
      this.addWatchFile(patch);
      const code = applyPatch(source, readFileSync(patch, 'utf8'));
      if (code === false) this.error('Rebase vendor/three/renderer.patch against the installed Three.js');
      return code;
    },
  };
}
