# Fix-up 1: parody venue names, less UI text, Odkrycia defects

Captures with `npm run shot`, 1440x810 DPR 1 (desktop) or `--mobile` (390x844 DPR 2), time 15.3, clear.
`before/` was shot from the working tree at the start of the pass, `after/` at the end, same scenes (`scenes.json`) and flags.
Each `*.json` is `__vv.state()` at capture time.

| File | What it shows |
|---|---|
| `*/marina-sign.png` | Sailing club clubhouse sign: `KŻ HALNY • ZARZECZE` (cut off) → `KŻ FLAUTA` / `KLUB ŻEGLARSKI • ZARZECZE` |
| `after/marina-sign-close.png` | The same sign up close |
| `after/boat-hud.png` | Boat HUD off the club pier: plate `KŻ FLAUTA` |
| `*/map.png` | Full map: renamed pins (hotels, club, bar, fish fry, marina); the progress line is now only `★ 0 / 16` |
| `after/map-zywiec.png` | Żywiec zoomed out: one pin for the Soła bridge, on the bridge |
| `after/card.png`, `after/mobile-card.png` | Discovery card: star, place name, count (no kicker, no blurb) |
| `after/mobile-map.png` | Full map on a phone |
