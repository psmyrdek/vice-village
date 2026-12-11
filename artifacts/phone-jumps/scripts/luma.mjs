// Mean sRGB luma (0..1) of the middle of each capture (HUD bands left out): node luma.mjs <dir>...
import sharp from 'sharp';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
for (const dir of process.argv.slice(2)) {
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.png')).sort((a, b) => parseInt(a) - parseInt(b))) {
    const img = sharp(join(dir, f));
    const { width, height } = await img.metadata();
    const top = Math.round(height * 0.2), h = Math.round(height * 0.45);
    const { data, info } = await img.extract({ left: Math.round(width * 0.1), top, width: Math.round(width * 0.8), height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let s = 0, n = info.width * info.height;
    for (let i = 0; i < data.length; i += 3) s += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    console.log(`${join(dir, f)}\t${(s / n).toFixed(3)}`);
  }
}
