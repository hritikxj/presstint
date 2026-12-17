import C from './node-env.mjs'; import fs from 'fs';
const w = 64, h = 48, px = new Uint8Array(w * h * 4);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; px[i] = x < 32 ? 255 : 0; px[i + 1] = y < 24 ? 200 : 30; px[i + 2] = (x * 4) & 255; px[i + 3] = 128; }
const j = C.jpeg.encodeCmyk(px, w, h, 95, { invert: true }); fs.mkdirSync('test/out', { recursive: true }); fs.writeFileSync('test/out/enc.jpg', j);
fs.writeFileSync('test/out/enc.raw', px); console.log('encoded', j.length, 'bytes');
