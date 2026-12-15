(async () => {
  // Compare the expanded vertex stream, including triangle order and every attribute.
  const hash = async array => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', array)))
    .map(x => x.toString(16).padStart(2, '0')).join('');
  const samples = [];
  __vv.scene.traverse(o => {
    if (!/^(terrain-tile-|vegetation-grass-blades)/.test(o.name)) return;
    const g = o.geometry;
    const id = [o.name, o.position.x, o.position.z].join('/');
    const attributes = Object.entries(g.attributes).map(async ([name, a]) => {
      let data = a.array;
      if (g.index && !a.isInstancedBufferAttribute && o.name.startsWith('vegetation')) {
        data = new Float32Array(g.index.count * a.itemSize);
        g.index.array.forEach((v, i) => data.set(a.array.subarray(v*a.itemSize, (v+1)*a.itemSize), i*a.itemSize));
      }
      return [name, await hash(data)];
    });
    if (o.name.startsWith('terrain')) attributes.push(hash(g.index.array).then(h => ['index', h]));
    samples.push(Promise.all(attributes).then(async attrs => [id, await hash(new TextEncoder().encode(JSON.stringify(attrs.sort())))]));
  });
  return (await Promise.all(samples)).sort();
})()
