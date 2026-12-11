/**
 * Unpacks the height lattices written by scripts/bake-relief.mjs: heights quantised to `quant`
 * metres, predicted from the west, north and north-west neighbours (planar), stored as zig-zag
 * varints in base64. Row 0 is the north edge (minZ), column 0 the west edge (minX).
 */
export interface PackedLattice {
  minX: number;
  minZ: number;
  cell: number;
  cols: number;
  rows: number;
  quant: number;
  data: string;
}

function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function unpackLattice(p: PackedLattice): Float32Array {
  const bytes = base64Bytes(p.data);
  const n = p.cols * p.rows;
  const q = new Int32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    let shift = 0;
    let b: number;
    do {
      b = bytes[k++];
      v += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    const d = v & 1 ? -(v + 1) / 2 : v / 2;
    const r = (i / p.cols) | 0;
    const c = i - r * p.cols;
    const w = c > 0 ? q[i - 1] : r > 0 ? q[i - p.cols] : 0;
    const nn = r > 0 ? q[i - p.cols] : w;
    const nw = c > 0 && r > 0 ? q[i - p.cols - 1] : nn;
    const pred = c > 0 && r > 0 ? w + nn - nw : c > 0 ? w : nn;
    q[i] = pred + d;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = q[i] * p.quant;
  return out;
}

/** Unpacks 4-bit-per-cell shares (0..15 in one byte each, base64) to 0..1. */
export function unpackShares(b64: string): Float32Array {
  const bytes = base64Bytes(b64);
  return Float32Array.from(bytes, (v) => v / 15);
}
