(async () => {
  const vv = window.__vv;
  const out = {};
  // On foot on the core pavement by ul. Beskidzka (kerb at -131.69, 101.91, n -0.574,-0.819)
  const kx = -131.69, kz = 101.91, nx = -0.574, nz = -0.819;
  const road = vv.ground(kx - nx * 1.5, kz - nz * 1.5);
  const pave = vv.ground(kx + nx * 1.2, kz + nz * 1.2);
  out.coreRise = +(pave - road).toFixed(3);
  await vv.apply({ vehicle: 'foot', pos: [kx + nx * 1.2, kz + nz * 1.2, 0] });
  await vv.frames(30);
  const s = vv.state();
  out.walkerY = vv.state().player?.pos?.[1] ?? JSON.stringify(vv.state()).slice(0, 200);
  out.paveTop = +pave.toFixed(3);
  // Żywiec
  const zx = 4211.99, zz = 1322.49, znx = -0.984, znz = 0.177;
  await vv.apply({ vehicle: 'car', pos: [zx - znx * 3, zz - znz * 3, 0] });
  await vv.frames(20);
  out.zywiecRise = +(vv.ground(zx + znx * 1.2, zz + znz * 1.2) - vv.ground(zx - znx * 1.5, zz - znz * 1.5)).toFixed(3);
  const vr = vv.villagers(zx, zz, 200); const v = (vr.list ?? vr.villagers ?? Object.values(vr).find(Array.isArray) ?? []).filter((e) => e.pavement);
  out.villagersOnPavement = v.length;
  out.frozen = vv.frozen();
  return out;
})()
