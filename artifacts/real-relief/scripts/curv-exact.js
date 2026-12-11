(() => {
  const res = {};
  for (const [name, fn] of [['exact', M.computeTerrainHeight], ['drawn', M.getTerrainHeight]]) {
    let c1 = 0, c2 = 0, c4 = 0, n = 0;
    const worst = [];
    for (const line of M.roadLines()) {
      const p = line.points; const xs = [], zs = []; let carry = 0;
      for (let i = 0; i < p.length - 1; i++) { const L = Math.hypot(p[i+1][0]-p[i][0], p[i+1][1]-p[i][1]); let s = carry; for (; s < L; s += 5) { xs.push(p[i][0] + (p[i+1][0]-p[i][0])*s/L); zs.push(p[i][1] + (p[i+1][1]-p[i][1])*s/L); } carry = s - L; }
      const ys = xs.map((x, i) => M.getBridgeDeckHeight(x, zs[i]) !== null ? NaN : fn(x, zs[i]));
      for (let i = 1; i < ys.length - 1; i++) { const c = Math.abs(ys[i+1] - 2*ys[i] + ys[i-1]); if (Number.isNaN(c)) continue; n++; if (c > .1) c1++; if (c > .2) c2++; if (c > .4) { c4++; worst.push([+c.toFixed(2), line.name, Math.round(xs[i]), Math.round(zs[i])]); } }
    }
    worst.sort((a, b) => b[0] - a[0]);
    res[name] = { n, c1, c2, c4, worst: worst.slice(0, 12).map(w => w.join(' ')) };
  }
  return res;
})()
