// usage: probe.mjs "$(sed 's/NAME/ul. X/;s/PX/x/;s/PZ/z/' along.js)"
(() => {
  const out = [];
  for (const L of M.roadLines().filter((l) => l.name === 'NAME')) {
    const p = L.points; let carry = 0;
    for (let i = 0; i < p.length - 1; i++) {
      const D = Math.hypot(p[i+1][0]-p[i][0], p[i+1][1]-p[i][1]); let s = carry;
      for (; s < D; s += 5) {
        const x = p[i][0] + (p[i+1][0]-p[i][0])*s/D, z = p[i][1] + (p[i+1][1]-p[i][1])*s/D;
        if (Math.hypot(x - PX, z - PZ) > 40) continue;
        out.push([Math.round(x), Math.round(z), M.getTerrainHeight(x, z).toFixed(2), M.computeTerrainHeight(x, z).toFixed(2), M.naturalTerrainHeight(x, z).toFixed(2)].join(' '));
      }
      carry = s - D;
    }
    out.push('--');
  }
  return out;
})()
