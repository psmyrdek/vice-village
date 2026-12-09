# iOS performance — verification captures

Phone captures (`npm run shot -- <dir>/ --scenes artifacts/ios-perf/scenes.json --mobile`:
390×844, DPR 2, touch, iPhone user agent), same scenes, time and weather pinned.
`before/` is the deployed `main` (`--live`), `after/` this branch with the mobile quality tier.
NPC traffic is not frozen, so cars differ between the two runs.

- `before/village-day.png` / `after/village-day.png` — ul. Sportowa, 13:00, clear
- `before/village-night.png` / `after/village-night.png` — same spot, 22:00
- `before/village-storm.png` / `after/village-storm.png` — same spot, 15:00, storm
- `before/lakeside-day.png` / `after/lakeside-day.png` — Wał w Zarzeczu, 13:00
- `after/landscape-day.png` — 844×390 landscape, mobile tier
- `after/desktop-day.png` — 1440×810, desktop tier (unchanged apart from traffic LOD past 95 m)

Triangles drawn per frame at the phone viewport (`state().render`):

- village-day: 2 757 765 → 1 171 637
- village-night: 2 911 155 → 1 219 267
- village-storm: 2 930 667 → 1 193 086
- lakeside-day: 2 901 102 → 1 237 567

Measured on a desktop GPU only (headless Chrome, `--uncapped`); no iPhone was available.
Desktop tier vs mobile tier at the same 390×844 @1.5 canvas: frame JavaScript 3.1 → 2.3 ms.
At 25× the phone's pixel count (GPU-bound, `--viewport 3840x2160 --dpr 1.5`): 98 → 137 fps.
