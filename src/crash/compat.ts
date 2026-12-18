/**
 * Canvas 2D methods the game draws with that older browsers the build still targets
 * (vite.config.ts: safari15.4) lack. Installed by bootstrap.ts before the game module loads.
 *
 *  - roundRect: Safari 16, Chrome 99, Firefox 112. Without it the car's contact shadow
 *    (NissanSkyline.ts) threw at boot on iOS 15 (Sentry VICE-VILLAGE-4).
 */
type RoundRect = (x: number, y: number, w: number, h: number, radii?: number | DOMPointInit | Iterable<number | DOMPointInit>) => void;

function radiusOf(radii: number | DOMPointInit | Iterable<number | DOMPointInit> | undefined): number {
  if (radii === undefined) return 0;
  if (typeof radii === 'number') return radii;
  if (Symbol.iterator in Object(radii)) {
    const first = (radii as Iterable<number | DOMPointInit>)[Symbol.iterator]().next().value;
    return radiusOf(first);
  }
  return (radii as DOMPointInit).x ?? 0;
}

/** One radius for every corner (all the game's callers pass one), clamped to the box. */
const roundRect: RoundRect = function (this: CanvasPath, x, y, w, h, radii) {
  const r = Math.max(0, Math.min(radiusOf(radii), Math.abs(w) / 2, Math.abs(h) / 2));
  this.moveTo(x + r, y);
  this.lineTo(x + w - r, y);
  this.arcTo(x + w, y, x + w, y + r, r);
  this.lineTo(x + w, y + h - r);
  this.arcTo(x + w, y + h, x + w - r, y + h, r);
  this.lineTo(x + r, y + h);
  this.arcTo(x, y + h, x, y + h - r, r);
  this.lineTo(x, y + r);
  this.arcTo(x, y, x + r, y, r);
  this.closePath();
};

export function installCanvasCompat(): void {
  const targets = [
    typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null,
    typeof OffscreenCanvasRenderingContext2D !== 'undefined' ? OffscreenCanvasRenderingContext2D.prototype : null,
    typeof Path2D !== 'undefined' ? Path2D.prototype : null,
  ];
  for (const proto of targets) {
    if (proto && typeof (proto as { roundRect?: unknown }).roundRect !== 'function') {
      Object.defineProperty(proto, 'roundRect', { value: roundRect, configurable: true, writable: true });
    }
  }
}
