// The audit must FAIL on unconverted originals and PASS on converted files.
import C from './node-env.mjs'; import fs from 'fs';
const PDFLib = globalThis.PDFLib, list = fs.readFileSync('test/corpus.local.txt', 'utf8').trim().split('\n');
let bad = 0;
for (const [n, f] of list.entries()) {
  const k = String(n + 1).padStart(2, '0');
  const orig = await PDFLib.PDFDocument.load(fs.readFileSync(f), { updateMetadata: false });
  const conv = await PDFLib.PDFDocument.load(fs.readFileSync(`test/out/conv/${k}.pdf`), { updateMetadata: false });
  const a = C.auditPdf(orig), b = C.auditPdf(conv);
  const ok = a.total > 0 && b.total === 0; if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${k} original RGB found: ${a.total} (drawn ${a.rgbDrawn}, images ${a.rgbImages}, spaces ${a.rgbSpaces}) | converted: ${b.total}`);
}
console.log(bad ? bad + ' FAILED' : 'AUDIT OK'); process.exit(bad ? 1 : 0);
