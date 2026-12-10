# fixup-2: street plates, posts and the HUD street plate

Same scenes before (`before/`) and after (`after/`), 1440x810 DPR 1 unless noted, time and weather pinned.
Scenes: `scenes.json` (signs), `scenes-extra.json` (after only), `hud-scenes.json` (HUD plate).

- `car-40m`, `car-25m`, `car-15m`: chase camera in the car on ul. Beskidzka approaching ul. Staszica (distances from the junction vertex; the camera is ~6 m further back).
- `foot-8m`: on foot at the junction (after: the post moved behind the pavement, out of this frame; see `after/foot-14m`).
- `night-25m`, `fog-25m`: same approach at 22:00 / in fog. After: only the plate faces glow, the post stays dark (`after/night-15m`).
- `tresna-25m`: the Tresna post that stood in ul. Nad Jeziorem (before frame faces the wrong way; `after/tresna-approach-25m` shows the junction from the south, post on the verge).
- `desktop/`, `portrait/` (`--mobile`), `landscape/` (`--mobile --viewport 844x390`): HUD plate on ul. Kardynała Stefana Wyszyńskiego (`hud-long`), on Jezioro Żywieckie (`hud-lake`), in a field (`hud-field`), at the Tresna landmark (`hud-tresna`).
- `audit.json`: `await __vv.signAudit()` over the core and all 69 chunks (posts 331, in a carriageway 0, min gap to a carriageway edge 1.11 m, on pavement / in water / on a bridge 0).
