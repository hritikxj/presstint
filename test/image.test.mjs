// JPEG -> CMYK TIFF and CMYK JPG in Node; checked with Pillow afterwards.
import C from './node-env.mjs'; import fs from 'fs';
const S = process.argv[2];
const { bytes, report } = await C.convertImage(new Uint8Array(fs.readFileSync(S)), 'coated', { format: 'tif' });
fs.writeFileSync('test/out/img.tif', bytes);
const j = await C.convertImage(new Uint8Array(fs.readFileSync(S)), 'coated', { format: 'jpg' });
fs.writeFileSync('test/out/img.jpg', j.bytes);
console.log(JSON.stringify(report), 'tif', bytes.length, 'jpg', j.bytes.length);
