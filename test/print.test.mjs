import assert from 'node:assert/strict';
import C from './node-env.mjs';
const {PDFDocument,PDFName}=PDFLib, name=k=>PDFName.of(k);
const doc=await PDFDocument.create(), ctx=doc.context;
const page=doc.addPage([72,72]);
page.setTrimBox(9,9,54,54);
page.setBleedBox(0,0,72,72);
const image=ctx.register(ctx.flateStream(Uint8Array.of(100,128,128),{
  Type:'XObject',Subtype:'Image',Width:1,Height:1,BitsPerComponent:8,
  ColorSpace:['Lab',{WhitePoint:[.9642,1,.8249]}]
}));
const gradient=ctx.register(ctx.obj({ShadingType:2,ColorSpace:'DeviceRGB',Coords:[0,0,72,0],
  Function:[0,1,.5].map(v=>({FunctionType:2,Domain:[0,1],C0:[v],C1:[1-v],N:1}))}));
page.node.set(name('Resources'),ctx.obj({Shading:{S:gradient},XObject:{I:image}}));
page.node.set(name('Contents'),ctx.register(ctx.flateStream('/S sh q 36 0 0 36 0 0 cm /I Do Q 1 1 1 1 k 0 0 1 1 re f')));
const input=await doc.save();
const normal=await C.convertPdf(input,'coated');
assert.equal(normal.report.clean,true);
assert.equal(normal.report.shadings,1);
assert.equal(normal.report.images,1);
assert.equal(normal.report.ink,400);
assert.deepEqual(normal.report.checks.pages[0],{trim:true,width:19.1,height:19.1,bleed:3.2,invalid:false,dpi:2});
const profile=C.profile('coated');
const original=profile.icc;
if (!original) {
  await assert.rejects(C.convertPdf(input,'coated',{raster:async()=>{}}),/profile/);
  console.log('No local ICC file. Skipped embedded profile comparisons.');
} else {
  const flat=await C.convertPdf(input,'coated',{raster:async()=>({
    pixels:new Uint8Array(300*300*4).fill(255).buffer,width:300,height:300
  })});
  assert.equal(new TextDecoder().decode(flat.bytes.slice(0,8)),'%PDF-1.3');
  for (const result of [normal,flat]) {
    const pdf=await PDFDocument.load(result.bytes,{updateMetadata:false});
    const intent=pdf.catalog.lookup(name('OutputIntents')).lookup(0);
    const icc=intent.lookup(name('DestOutputProfile'));
    assert.deepEqual(new Uint8Array(C.streams.decode(icc)),original);
    assert.deepEqual(pdf.getPage(0).getTrimBox(),page.getTrimBox());
    if (result.report.flat) {
      const info=pdf.context.lookup(pdf.context.trailerInfo.Info);
      assert.equal(info.lookup(name('GTS_PDFXConformance')).decodeText(),'PDF/X-1a:2001');
      assert.equal(C.checkPdf(pdf).pages[0].dpi,300);
      assert.equal(C.auditPdf(pdf).total,0);
    }
  }
}
// a large poster (A0, 841 x 1189 mm) is drawn in strips at 300 dpi; a huge banner falls back to a lower resolution
if (original) {
  for (const [wPt, hPt, dpiWant] of [[2384, 3370, 300], [5669, 2835, 208], [594, 840, 300]]) {   // A0 poster; 2 x 1 m banner; a page that is a whole number of pixels
    const big=await PDFDocument.create(); big.addPage([wPt,hPt]); const bytes=await big.save(); const asked=[];
    const flatBig=await C.convertPdf(bytes,'coated',{raster:async(n,q)=>{ asked.push(q); return {pixels:new Uint8Array(q.width*q.rows*4).fill(255).buffer,width:q.width,height:q.rows}; }});
    const strips=asked.filter(q=>q.dpi===flatBig.report.flatDpi);
    assert.equal(flatBig.report.flatDpi,dpiWant);
    assert.ok(strips.length>=1 && strips.every(q=>q.width*q.rows<=8e6), 'drawn in strips of at most 8 MP');
    if (wPt===594) assert.equal(strips[0].width, 2475, 'no extra pixel from floating-point rounding');
    assert.equal(strips.reduce((n,q)=>n+q.rows,0), strips[0].height, 'strips cover the page exactly');
    const pdf=await PDFDocument.load(flatBig.bytes,{updateMetadata:false});
    assert.equal(C.auditPdf(pdf).total,0);
  }
  const wide=await PDFDocument.create(); wide.addPage([8504,2835]);   // 3 m wide: more than a browser can draw at 150 dpi
  await assert.rejects(C.convertPdf(await wide.save(),'coated',{raster:async()=>{ throw Error('should not render'); }}),/too large/);
}
console.log('Print checks and PDF exports passed');
