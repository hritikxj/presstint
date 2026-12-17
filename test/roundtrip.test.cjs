// Unchanged round trip: tokenize + splice every content stream, rewrite through pdf-lib, save.
const fs = require('fs'), path = require('path'), vm = require('vm');
global.PDFLib = require('pdf-lib'); global.CMYK = {};
for (const f of ['src/pdf/content.js', 'src/pdf/streams.js']) vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), { filename: f });
const { PDFName, PDFRawStream } = PDFLib, C = CMYK;
const OPS = new Set('b B b* B* BDC BI BMC BT BX c cm CS cs d d0 d1 Do DP EI EMC ET EX f F f* G g gs h i ID j J K k l m M MP n q Q re RG rg ri s S SC sc SCN scn sh T* Tc Td TD Tf TJ Tj TL Tm Tr Ts Tw Tz v w W W* y \' "'.split(' '));
(async () => {
  const list = fs.readFileSync(path.join(__dirname, 'corpus.local.txt'), 'utf8').trim().split('\n');
  fs.mkdirSync(path.join(__dirname, 'out', 'rt'), { recursive: true });
  let bad = 0;
  for (const [n, file] of list.entries()) {
    const bytes = fs.readFileSync(file); const doc = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
    const repaired = C.streams.repairLengths(doc, new Uint8Array(bytes));
    let streams = 0, ops = 0, unknown = new Set(), mismatch = 0;
    // content streams = page contents + form xobjects + type3 charprocs
    const content = new Set();
    doc.getPages().forEach(p => { const c = p.node.get(PDFName.of('Contents')); (c && c.asArray ? c.asArray() : [c]).forEach(r => r && content.add(r.toString())); });
    for (const { ref, obj } of C.streams.walk(doc)) {
      const st = obj.dict.get(PDFName.of('Subtype'));
      if (!(content.has(ref.toString()) || (st && st.asString() === '/Form'))) continue;
      const data = C.streams.decode(obj); const toks = C.content.tokenize(data);
      toks.forEach(t => { if (!OPS.has(t.op)) unknown.add(t.op); });
      ops += toks.length; streams++;
      const same = C.content.splice(data, []); if (Buffer.compare(Buffer.from(same), Buffer.from(data))) mismatch++;
      C.streams.replace(doc, ref, obj, data);       // rewrite (re-compressed) unchanged
    }
    const out = await doc.save({ useObjectStreams: false });
    const o = path.join(__dirname, 'out', 'rt', String(n + 1).padStart(2, '0') + '.pdf'); fs.writeFileSync(o, out);
    if (unknown.size || mismatch) bad++;
    console.log(`${String(n + 1).padStart(2)} ${path.basename(file).slice(0, 38).padEnd(38)} streams ${String(streams).padStart(3)} ops ${String(ops).padStart(6)} unknown [${[...unknown]}] mismatch ${mismatch} repaired ${repaired}`);
  }
  console.log(bad ? bad + ' files with problems' : 'tokenize OK on all files');
})().catch(e => { console.error(e); process.exit(1); });
