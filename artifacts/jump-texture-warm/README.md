# Textures uploaded in drawn frames during and after a jump

The bug: on desktop, jumping back into the core at (-245, 246) uploaded 5 textures in one visible
frame (145 ms); another 100 ms frame at (1644, -1624). Goal: no texture reaches the GPU for the
first time in a frame the player sees during or after a jump.

## Files

- `scripts/jump-seq.js`: nine map jumps from the core spawn (Żywiec, back to (-245, 246),
  (1644, -1624), Tresna dam, Przegibek pass, (-245, 246) again, the trails, Oczków, (-245, 246)
  a third time). Per jump: time to control, hitches, and every texture first uploaded in a drawn
  frame (`__vv.hitches().textureUploads`).
- `scripts/run.sh before|after`: runs it on desktop and on `--mobile --cpu 4`, then `report.mjs`.
- `before/`, `after/`: `desktop-seq.json`, `mobile-seq.json` (full result and hitch summary),
  `*.log` (shot output), `report.txt` (per jump, the textures named).
- `scenes.json`, `captures/{before,after}-{desktop,mobile}/`: one ordinary capture at each of the
  two places. Before was shot from the deployed game (`--live`, main), after from this branch.
  They match: only villagers, who are random, differ.

## Telemetry added (src/debug/hitches.ts, DebugApi.ts)

- Every first texture upload is named: `installTextureUploadTracker()` wraps three's texture
  state calls, its property lookup and `renderBufferDirect()`. It records the source (file, canvas,
  data, render target), the size, and the object / material whose draw uploaded it, or
  `[outside a draw]` when code uploaded it with `renderer.initTexture()`. Hitches carry it as a
  `texture` event. The summary gets `textureUploads` (every first upload in a drawn frame, hitch or
  not), `textureUploadsInDraw` and `masked.textureUploads`.
- Phases: `isMasked` was true through the whole reveal (it tested `coverDone`, which stays set).
  The reveal is drawn, so its hitches had been left out. Now only the hold is `mask`, and the
  cover and reveal frames are phase `jump`. This makes more frames count, not fewer.
- `__vv.memory().textureWarm`: what the warm-up sweeps uploaded (count, MB, ms, first sweep).

## What was cold, and why

The "before" run (`before/report.txt`) named them:

- **Core canvases built at load but not drawn from the spawn view**: the church's stained glass
  (`BuildingBuilder` 128x256 map and emissive), a building sign (512x128), the beach sign
  (`LakeLife` 512x160), the KŻ HALNY boat flag (128x64), a 64x512 furniture canvas on mobile,
  the dam's three 256x256 canvases (`zapora-w-tresnej`), and the pass sign (512x224) with its six
  trail plates (256x64) (`PrzegibekScenery`). The football pitch's 2048x1280 canvas was also
  cold on mobile only, whose portrait view does not see it at the spawn. three.js uploads a
  texture the first time something draws it. The shader prewarm compiles hidden objects but
  uploads no textures, so these went up in the first frame that saw them, after the jump. These
  were the 5 textures in the 140 ms frame at (-245, 246).
- **Grass window** (`Vegetation`, `vegetation-grass`): a new height (81x81 float) and mask
  (400x400, 200x200 on mobile) DataTexture each time the window recentres, so on every jump.
  The window was planned from the camera. While a desktop jump holds, the camera hangs over the
  start, so the window was built only in the reveal. Then it uploaded in the reveal's first frame.
  That frame also briefly planned a window back at the start.
- **Chunk canvases** (`town-sign-faces`, one 512x384 atlas per chunk): built in the chunk's job
  but uploaded by the first draw.
- (1644, -1624): the cold uploads there were the grass window's two textures. The 2048x222
  street-name atlas also seen there was already uploaded in its chunk job by `StreetSigns`, so
  it was never cold in a draw.

## Fix (src/world/textureWarm.ts)

- `warmScene(scene)` uploads, with `renderer.initTexture()`, every texture in the scene that no
  draw has uploaded yet. Hidden objects and shader uniforms count too. Already-uploaded textures
  are skipped by their `__version`.
  - At load, in `prepareFirstFrame()` after the two warm-up frames, behind the loading screen.
  - At the end of a jump's hold, before the reveal's first frame. It catches anything the hold
    built or nobody has drawn yet.
- `WorldStreamer.chunkJob` and `RailroadBuilder.cellJob` warm their group in a step of their own
  before it goes live. `Vegetation`'s grass job uploads its two new textures before swapping them
  in.
- While a jump holds or reveals, `Vegetation.update()` plans at the destination, not at the
  camera. The grass is then built in the hold, and the hold already waits for it.

## Results (counts; frame times on this shared machine are not comparable)

Textures first uploaded in drawn frames, by a draw call (cold) / by code in a streaming job:

| jump | desktop before | desktop after | mobile before | mobile after |
| --- | --- | --- | --- | --- |
| Żywiec | 3 / 0 | 0 / 2 | 2 / 0 | 0 / 2 |
| core (-245, 246) | 7 / 0 | 0 / 0 | 8 / 0 | 0 / 0 |
| (1644, -1624) | 2 / 1 | 0 / 4 | 2 / 1 | 0 / 4 |
| Tresna dam | 6 / 0 | 0 / 0 | 5 / 0 | 0 / 0 |
| Przegibek pass | 10 / 0 | 0 / 0 | 2 / 0 | 0 / 0 |
| core again | 2 / 0 | 0 / 0 | 2 / 0 | 0 / 0 |
| trails | 2 / 0 | 0 / 0 | 2 / 0 | 0 / 0 |
| Oczków | 3 / 0 | 0 / 2 | 3 / 0 | 0 / 2 |
| core third | 3 / 0 | 0 / 0 | 3 / 0 | 0 / 0 |
| total | 38 / 1 | 0 / 8 | 29 / 1 | 0 / 8 |

Hitches classified `texture-upload`: desktop 2 before, 0 after; mobile 3 before, 0 after.

What still uploads in a drawn frame is always done by code, inside a streaming job, before
its content goes live:

- At (1644, -1624), a chunk beyond the hold's 900 m finishes after the reveal. Its street-name
  atlas (2048x222) and town-sign atlas (512x384) go up in that job's step.
- At Żywiec and Oczków, the grass window is rebuilt about 2 s after arrival. Buildings of chunks
  that streamed in after the grass was laid out now stand in it (`recheckSolids`). Its two new
  textures go up in that job.

Each costs well under 1 ms of CPU (2.2 ms once for the 2048x222 atlas at 4x CPU).

## Cost

- Boot sweep (after the warm-up frames): desktop 27 textures, about 5.4 MB, 1.5 ms. Mobile at 4x
  CPU: 31 textures, about 20 MB, 3.5–4.7 ms. 13 MB of the mobile figure is the football pitch's
  2048x1280 canvas, which the portrait spawn view does not see. That would otherwise be a 13 MB
  upload mid-drive.
- Textures on the GPU right after boot: 64 → 95 desktop, 61 → 95 mobile. The extras are the
  canvases listed above. Most are small, and all exist in the scene anyway:
  they would go up the first time the player sees them.
- Sweep at the end of each hold: 1–6 ms, with nothing drawn.
- Time to control after a jump: unchanged within noise. Desktop was 1.5–2.7 s before, and
  2.2–3.3 s after with the machine busier. A run with grass off against one with grass on, side
  by side: 1.6–2.8 s against 1.8–2.4 s.
