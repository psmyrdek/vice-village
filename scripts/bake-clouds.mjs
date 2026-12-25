// Tileable linear density and erosion fields. Bake the expensive neighbourhood
// search once so the sky and the lights can sample the same cloud on a phone.
import { crc32, deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const size = 512;
let seed = 937;
const random = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
const grid = Float32Array.from({ length: 256 * 256 }, random);
const at = (x, y, n) => grid[((y + n * 4) % n) * 256 + ((x + n * 4) % n)];
const mix = (a,b,t) => a + t*(b-a);
const smooth = t => t*t*(3-2*t);
const byte = f => Math.min(255, Math.max(0, Math.round(f*255)));
function noise(u,v,n) {
  const x = Math.floor(u*n), y = Math.floor(v*n), t = smooth(u*n-x);
  return mix(mix(at(x,y,n),at(x+1,y,n),t),mix(at(x,y+1,n),at(x+1,y+1,n),t),smooth(v*n-y));
}
function cells(u,v,n) {
  const x = Math.floor(u*n), y = Math.floor(v*n);
  let d = 2;
  for (let j=y-1;j<=y+1;j++) for(let i=x-1;i<=x+1;i++) {
    const dx = i + at(i,j,n) - u*n, dy = j + at(j+5,i+7,n) - v*n;
    d = Math.min(d, dx*dx+dy*dy);
  }
  return 1-Math.sqrt(d);
}
const pixels = Buffer.alloc(size*(3*size+1));
let p = 0;
for(let j=0;j<size;j++) {
  p++;
  for(let i=0;i<size;i++) {
    const u=i/size, v=j/size;
    const dx=(noise(u,v,17)-0.5)*0.024, dy=(noise(v,u,23)-0.5)*0.024;
    const x=u+dx,y=v+dy;
    const body=0.58*noise(x,y,7)+0.26*noise(y,x,14)+0.16*noise(x,y,28);
    const lobes=0.55*cells(x,y,18)+0.3*cells(x,y,38)+0.15*cells(x,y,81);
    const detail=0.5*noise(x,y,73)+0.3*noise(y,x,149)+0.2*noise(x,y,251);
    pixels[p++]=byte(0.7*body+0.3*lobes-0.03);
    pixels[p++]=byte(0.64*lobes+0.36*detail);
    pixels[p++]=byte(detail);
  }
}
function uint(n) { const b=Buffer.alloc(4); b.writeUInt32BE(n); return b; }
function chunk(name,data) {
  const body=Buffer.concat([Buffer.from(name),data]);
  return Buffer.concat([uint(data.length),body,uint(crc32(body))]);
}
writeFileSync(new URL('../public/textures/cloud-field.png',import.meta.url),Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',Buffer.concat([uint(size),uint(size),Buffer.from([8,2,0,0,0])])),
  chunk('IDAT',deflateSync(pixels,{level:9})),chunk('IEND',Buffer.alloc(0))
]));
