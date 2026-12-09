# Car interaction label

- `before.png`: committed wording, `F: wsiądź`.
- `after.png`: requested wording, `F: Jedź`.

Both crops use the same frozen game scene, viewport 1280×720, DPR 1, and 240×72
framing. The previous wording is rendered through the HUD setter for comparison.
Browser verification checks the actual car interaction target and desktop HUD,
plus the resulting `Jedź` mobile button. `npm run build` passed.
