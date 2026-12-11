(async () => {
  // The other gaps over 0.1 m the sweeps met: is a bridge deck (or its rail) involved? Ground on a
  // 10 x 4 m grid round each spot, 1 m apart, and the deck query there.
  const m = await import('/src/world/mapData.ts');
  const spots = { 'ul. Piękna': [-2174, -8360], 'ul. Plażowa': [2241, -2132], 'ul. Żywiecka Tresna': [2725, -2597] };
  const out = {};
  for (const [name, [x, z]] of Object.entries(spots)) {
    let decks = 0, lo = Infinity, hi = -Infinity;
    for (let i = -5; i <= 5; i++) for (let k = -5; k <= 5; k++) {
      if (m.getBridgeDeckHeight(x + i, z + k) !== null) decks++;
      const g = window.__vv.ground(x + i, z + k); lo = Math.min(lo, g); hi = Math.max(hi, g);
    }
    out[name] = { deckCellsWithin5m: decks, groundRange: +(hi - lo).toFixed(2), location: window.__vv.locate(x, z)?.title };
  }
  return out;
})()
