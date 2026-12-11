# Road junctions: one continuous asphalt surface

Framing: `scenes.json` (desktop, 1440x810, DPR 1) and `scenes-mobile.json` (`--mobile`).
Every scene pins time and weather. `before/` and `after/` hold the same scene names, and each
PNG has a `.json` next to it with the game state (`render.calls`, `render.triangles`).

- `before/`: taken on this branch before any code change. The outer-basin scenes
  (`tresna-*`, `oczkowska-*`, `kopernika-brzozowa-*`, `porabki-*`, `mobile-oczkowska-*`) were added
  later, so they come from the deployed `main` (`--live`).
- `after/`: the same scenes with the change.

```bash
node scripts/shot.mjs artifacts/road-junctions/after/ --scenes artifacts/road-junctions/scenes.json --state
node scripts/shot.mjs artifacts/road-junctions/after/ --scenes artifacts/road-junctions/scenes-mobile.json --mobile --state
```

| Scene | What it covers |
|---|---|
| `centre-x-*` | X junction at (0, 0) with kostka pavements on three arms, on a slope, crossings. Day, plus night with a storm |
| `beskidzka-szkolna-t-*` | T junction: a side street onto a painted main road with pavements |
| `koscielna-kopernika-x-*` | X junction of two main roads and a side street |
| `koscielna-wyszynskiego-slope-*` | T junction on a 4 % slope, with pavements |
| `plazowa-wyszynskiego-*` | where two pavement streets meet, on foot |
| `starowiejska-sportowa-t-*` | sharp-angled Y junction of residential streets, by car |
| `beskidzka-zywiecka-y-*` | Y junction where two arterials meet at an angle |
| `piastowska-bridge-end-*` | 4-arm junction right at the end of a bridge deck |
| `streamed-kopernika-zielona-*`, `streamed-stokowa-x-*` | streamed chunk roads: T and 4-arm |
| `kopernika-brzozowa-crosschunk-t-*`, `porabki-kopernika-crosschunk-x-*` | streamed junctions whose ways are stored in different chunks |
| `oczkowska-krakowska-x-*` | streamed X junction of three painted roads in fog, the case from the second user screenshot (crossing lines, dark square patch, square corner) |
| `tresna-dam-t-*` | streamed T junction at Zapora w Tresnej (start of the Przegibek road), in fog |
| `roundabout-aerial` | entries of Rondo Jeziorskiego (streamed) |
| `mobile-*` | the mobile tier: core X, streamed T and the outer-basin X |
