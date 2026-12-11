(() => {
  const bins = { junction10: 0, junction20: 0, other: 0, nearOtherRoad: 0 };
  const ex = [];
  for (const line of M.roadLines()) {
    const p = line.points; const xs = [], zs = []; let carry = 0;
    for (let i = 0; i < p.length - 1; i++) { const L = Math.hypot(p[i+1][0]-p[i][0], p[i+1][1]-p[i][1]); let s = carry; for (; s < L; s += 5) { xs.push(p[i][0] + (p[i+1][0]-p[i][0])*s/L); zs.push(p[i][1] + (p[i+1][1]-p[i][1])*s/L); } carry = s - L; }
    const ys = xs.map((x, i) => M.getBridgeDeckHeight(x, zs[i]) !== null ? NaN : M.getTerrainHeight(x, zs[i]));
    for (let i = 1; i < ys.length - 1; i++) {
      const c = Math.abs(ys[i+1] - 2*ys[i] + ys[i-1]); if (!(c > 0.2)) continue;
      const nodes = M.roadGradingNodes(xs[i], zs[i], 20);
      const dj = Math.min(...nodes.filter(n => n.deg >= 3).map(n => Math.hypot(n.x - xs[i], n.z - zs[i])), 99);
      if (dj < 10) bins.junction10++; else if (dj < 20) bins.junction20++; else { bins.other++; if (ex.length < 25) ex.push([+c.toFixed(2), line.name, Math.round(xs[i]), Math.round(zs[i]), (M.computeTerrainHeight(xs[i], zs[i]) - ys[i]).toFixed(2)].join(' ')); }
    }
  }
  return { bins, ex };
})()
