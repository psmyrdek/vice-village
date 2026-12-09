# Ford Mustang GT (2005)

`ford-mustang.glb` is a modified version of **2005 Ford Mustang GT** by **Ricy** ([ngon_3d](https://sketchfab.com/ngon_3d)).

- Original: [2005 Ford Mustang GT on Sketchfab](https://sketchfab.com/3d-models/2005-ford-mustang-gt-26b6b60cf2804370ac3c64424242dc1f).
- License: [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). The model remains under this license.
- License/download availability verified against the [original Sketchfab API record](https://api.sketchfab.com/v3/models/26b6b60cf2804370ac3c64424242dc1f) on 2026-12-09.
- Downloaded GLB redistribution: [FormDrive at commit e2f861630035385adacd1c5fcdeae5258557cce6](https://github.com/nesdesignco/FormDrive/blob/e2f861630035385adacd1c5fcdeae5258557cce6/public/models/mustang-2005.glb), with [its matching attribution](https://github.com/nesdesignco/FormDrive/blob/e2f861630035385adacd1c5fcdeae5258557cce6/public/models/MUSTANG-LICENSE.md). The GLB embeds the same original author, source and license.

Vice Village modifications: removed named dashboard, seats and other hidden cabin components; preserved body, wheels, doors, bonnet and exterior trim; separated shared lamp/window glass materials and named the anonymous right-window material; pruned unused mesh/material/texture/buffer payloads; converted retained textures to embedded WebP, capped at 1024 pixels. Remaining geometry was not simplified. Runtime normalization places the car at 4.77 metres long, facing -Z, with the same paint variations and opaque privacy windows used by other NPC cars.

Prepared file: 817,820 bytes; 52,026 triangles; 12 embedded textures. Source file: 7,663,836 bytes; 82,015 triangles. No affiliation or endorsement by the original creator or Ford is implied.

To reproduce, download the pinned redistribution and run the offline preparer (Python with Pillow):

```sh
curl -fL https://raw.githubusercontent.com/nesdesignco/FormDrive/e2f861630035385adacd1c5fcdeae5258557cce6/public/models/mustang-2005.glb -o /tmp/mustang-source.glb
python3 scripts/prepare-mustang.py /tmp/mustang-source.glb public/models/traffic/ford-mustang.glb
node scripts/check-rigid-model.mjs
```

Source SHA-256: `50028ce61dd4f6b210d710d354d2312f0a2cac0d24056d09d20f039abaaa243b`.
