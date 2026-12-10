/**
 * Pictograms for the five movers, as SVG path data on a 24 x 24 grid (stroked, round caps).
 * The same paths draw the HUD (inline SVG) and the maps (canvas Path2D), and the colours
 * match the gates standing in the world (src/world/PlaceBeacons.ts).
 */
export type MoverKind = 'car' | 'roadbike' | 'mtb' | 'foot' | 'boat';

const WHEEL = (cx: number, cy: number, r: number): string => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

export const MOVER_ICON_PATH: Record<MoverKind, string> = {
  car: `M2.5 16V12.2L5 7.5h10.2l3.6 4.7H21.5V16h-1.4 M10 16h4.5 M5 12.2h13.8 ${WHEEL(7.5, 16, 2.1)} ${WHEEL(17.2, 16, 2.1)}`,
  roadbike: `${WHEEL(5.5, 16, 3.8)} ${WHEEL(18.5, 16, 3.8)} M5.5 16l4-7h7.2l1.8 7 M9.5 9l3 7 4.2-7 M8 6.5h3.2 M16.2 9l-.9-3.2h2.6`,
  mtb: `${WHEEL(5.5, 16, 3.8)} ${WHEEL(18.5, 16, 3.8)} ${WHEEL(5.5, 16, 1.6)} ${WHEEL(18.5, 16, 1.6)} M5.5 16l4.2-6.5h6.5l2.3 6.5 M9.7 9.5l2.8 6.5 3.7-6.5 M8 7h3.2 M15.4 9.5l-.6-3.2h3`,
  foot: `${WHEEL(14.6, 4.6, 2)} M7.5 21l3.2-5.5 3.1 2.4V21.5 M10.7 15.5l1.6-6 M12.3 9.5l-4.1 1.4-1.6 3 M12.3 9.5l2.8 3 3.4.4`,
  boat: `M2 14.5h20l-3 4.5H5z M5.5 14.5V11.5h8.5l3 3 M8 11.5V8.5h3.5 M2 21.8c2 0 2-1.1 4-1.1s2 1.1 4 1.1 2-1.1 4-1.1 2 1.1 4 1.1 2-1.1 4-1.1`,
};

export const MOVER_COLOR: Record<MoverKind, number> = {
  car: 0x3b82f6,
  roadbike: 0xf43f5e,
  mtb: 0x22c55e,
  foot: 0xa855f7,
  boat: 0x06b6d4,
};

export const moverCss = (m: MoverKind): string => `#${MOVER_COLOR[m].toString(16).padStart(6, '0')}`;

/** Inline SVG markup for an icon (stroke follows `currentColor`). */
export function moverIconSvg(m: MoverKind): string {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MOVER_ICON_PATH[m]}"/></svg>`;
}

const paths = new Map<MoverKind, Path2D>();

/** Draws the icon centred at (x, y), `size` CSS px across, into a canvas context. */
export function drawMoverIcon(ctx: CanvasRenderingContext2D, m: MoverKind, x: number, y: number, size: number, color: string): void {
  let p = paths.get(m);
  if (!p) {
    p = new Path2D(MOVER_ICON_PATH[m]);
    paths.set(m, p);
  }
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(p);
  ctx.restore();
}
