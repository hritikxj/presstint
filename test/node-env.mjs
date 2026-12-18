// Loads the browser sources into Node (same files the page uses).
import fs from 'fs'; import path from 'path'; import vm from 'vm'; import { createRequire } from 'module'; import { fileURLToPath } from 'url';
import { JpegImage } from '../node_modules/pdfjs-dist/image_decoders/pdf.image_decoders.mjs';
const require = createRequire(import.meta.url), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.PDFLib = require('pdf-lib'); globalThis.PdfjsJpegImage = JpegImage; globalThis.CMYK = {};
for (const f of ['src/color.js', 'src/luts/coated.js', 'src/luts/coated51.js', 'src/luts/uncoated.js', 'src/pdf/content.js', 'src/pdf/streams.js', 'src/jpeg.js', 'src/preflight.js', 'src/pdf/flat.js', 'src/profile.js', 'src/pdf/convert.js', 'src/image.js'])
  vm.runInThisContext(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f });
for (const p of CMYK.profiles()) {
  const file = path.join(root, 'src/profiles', p.file);
  p.icc = new Uint8Array(fs.readFileSync(file));
}
export default globalThis.CMYK;
