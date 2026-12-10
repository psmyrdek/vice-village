(async () => {
  const md = await import('/src/world/mapData.ts');
  const T = __vv.THREE;
  const rc = new T.Raycaster(); rc.camera = __vv.camera;
  const hitsAt = (x, z) => {
    rc.set(new T.Vector3(x, 200, z), new T.Vector3(0, -1, 0));
    const hs = rc.intersectObjects(__vv.scene.children, true).filter((h) => h.object.visible !== false && h.object.isMesh);
    return hs.slice(0, 6).map((h) => {
      const m = h.object.material;
      const tag = h.object.geometry?.type === 'PlaneGeometry' ? 'terrainTile' : (m?.map ? 'tex' : '') + (m?.transparent ? 'water' : '') + (h.object.geometry?.type || '');
      return `${h.point.y.toFixed(2)}:${tag}`;
    });
  };
  const r2 = (v) => (v === null ? null : Math.round(v * 100) / 100);
  // Across the Soła under the bridge: bridge axis point near the river, sample perpendicular to the river (river runs ~N-S here)
  const out = { across: [], along: [] };
  for (let dx = -40; dx <= 40; dx += 5) {
    const x = 858 + dx, z = 3036;
    out.across.push({ x, z, terrain: r2(md.computeTerrainHeight(x, z)), lattice: r2(md.getTerrainHeight(x, z)), deck: r2(md.getBridgeDeckHeight(x, z)), lake: md.isPointInLake(x, z), waterFloor: r2(md.getWaterFloorY(x, z, 0)), hits: hitsAt(x, z) });
  }
  // Along the bridge chain east end -> west end
  const P = [[1060, 2986], [1021.9, 2996.2], [980, 3007], [933.5, 3019.1], [900, 3027.8], [869.7, 3035.7], [850, 3040.8], [800, 3053.8], [700, 3079.8], [600, 3105.7], [570, 3113.5], [540, 3121]];
  for (const [x, z] of P) out.along.push({ x, z, terrain: r2(md.computeTerrainHeight(x, z)), deck: r2(md.getBridgeDeckHeight(x, z)), hits: hitsAt(x, z) });
  out.state = { pos: __vv.state().mover ?? null, render: __vv.state().render, frozen: __vv.frozen() };
  return out;
})()
