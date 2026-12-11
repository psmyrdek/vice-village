// Prints, per jump, the textures uploaded for the first time in drawn frames (from jump-seq.js output).
import { readFileSync } from 'node:fs';
for (const f of process.argv.slice(2)) {
  const j = JSON.parse(readFileSync(f, 'utf8'));
  console.log(`\n== ${f}`);
  for (const x of j.eval.jumps) {
    const inDraw = x.drawnTextureUploads.filter((u) => !u.includes('[outside a draw]')).length;
    console.log(`${x.name}: control ${x.controlMs} ms, hitches ${x.hitches}, textures first uploaded in drawn frames: ${x.drawnTextureUploads.length} (by a draw call: ${inDraw}, by code outside a draw: ${x.drawnTextureUploads.length - inDraw})`);
    for (const u of x.drawnTextureUploads) console.log(`    ${u}`);
  }
  const all = j.eval.textureUploads;
  console.log(`total drawn-frame uploads by a draw call: ${all.filter((u) => !u.includes('[outside a draw]')).length}`);
  if (j.eval.warm) console.log(`warm stats: ${JSON.stringify(j.eval.warm)}; gpu: ${JSON.stringify(j.eval.gpu)}`);
  console.log(`total drawn-frame uploads in the sequence: ${j.eval.textureUploads.length}; behind the veil: ${j.eval.masked.textureUploads}`);
  console.log(`byCause: ${JSON.stringify(j.eval.byCause)}`);
}
