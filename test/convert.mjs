// Convert every corpus file with the browser engine (in Node). Usage: node test/convert.mjs [profile]
import C from './node-env.mjs'; import fs from 'fs'; import path from 'path';
const prof = process.argv[2] || 'coated', list = fs.readFileSync('test/corpus.local.txt', 'utf8').trim().split('\n');
const OUT = process.env.OUT || 'test/out/conv'; fs.mkdirSync(OUT, { recursive: true });
for (const [n, f] of list.entries()) {
  const t0 = Date.now(), k = String(n + 1).padStart(2, '0');
  try {
    const { bytes, report: r } = await C.convertPdf(new Uint8Array(fs.readFileSync(f)), prof);
    fs.writeFileSync(`${OUT}/${k}.pdf`, bytes);
    console.log(`${k} ${path.basename(f).slice(0, 30).padEnd(30)} ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s ${(bytes.length / 1e6).toFixed(1).padStart(6)}MB | colours ${r.colours} nearest ${r.nearest.length} imgs ${r.images} grey ${r.greyImages} jpg ${r.jpegImages} clips ${r.masksToClips} groups ${r.groups} | audit rgb ${r.audit.rgbDrawn}/${r.audit.rgbImages} | unsup [${r.unsupported.join('; ')}] warn [${r.warnings.join('; ')}]`);
  } catch (e) { console.log(`${k} ${path.basename(f)} ERROR ${e.stack}`); }
}
