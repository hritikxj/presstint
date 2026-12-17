// Optional, isolated print copy. Rebuilding from rendered pages removes source
// annotations, executable actions, transparency, font dependencies and RGB objects.
CMYK.flatPdf = async function(source,p,report,opts) {
  if (!p.icc) throw Error('PDF/X needs a printer profile. Choose one in Print options.');
  const {PDFDocument,PDFName,PDFString,PDFHexString,degrees} = PDFLib;
  const out = await PDFDocument.create({updateMetadata:false}), ctx=out.context;
  const id = PDFHexString.of(Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join(''));
  ctx.trailerInfo.ID = ctx.obj([id,id]);
  out.setTitle('CMYK print copy');
  out.setCreator('CMYK Converter');
  out.setProducer('CMYK Converter');
  out.setCreationDate(new Date()); out.setModificationDate(new Date());
  const info = ctx.lookup(ctx.trailerInfo.Info), name = key => PDFName.of(key);
  info.set(name('GTS_PDFXVersion'), PDFString.of('PDF/X-1:2001'));
  info.set(name('GTS_PDFXConformance'), PDFString.of('PDF/X-1a:2001'));
  info.set(name('Trapped'),name('False'));
  let total = 0;
  for (const [i,original] of source.getPages().entries()) {
    const crop=original.getCropBox(), trim=original.getTrimBox(), bleed=original.getBleedBox();
    const unit=original.node.lookup(name('UserUnit'))?.asNumber() || 1;
    const w=crop.width*unit, h=crop.height*unit;
    const media=original.getMediaBox();
    const outside=(a,b)=>a.x<b.x || a.y<b.y || a.x+a.width>b.x+b.width+.001 || a.y+a.height>b.y+b.height+.001;
    if (report.checks.pages[i].invalid || outside(crop,media) || outside(bleed,crop) ||
        !(w>=3 && h>=3 && w<=14400 && h<=14400))
      throw Error('Check the page and bleed boundaries on page '+(i+1)+' before exporting PDF/X.');
    total+=Math.ceil(w*300/72)*Math.ceil(h*300/72);
    if (total>100000000) throw Error('Too many pages for a single print copy. Split this PDF into smaller files.');
    opts.onProgress?.('pages',i,report.pages);
    const {pixels,width,height} = await opts.raster(i+1);
    if (Math.abs(width-w*300/72)>1 || Math.abs(height-h*300/72)>1 || pixels.byteLength!==width*height*4)
      throw Error('Could not verify page '+(i+1)+' at print size.');
    const page=out.addPage([w,h]);
    page.setRotation(degrees(original.getRotation().angle));
    const coords=b=>[(b.x-crop.x)*unit,(b.y-crop.y)*unit,b.width*unit,b.height*unit];
    page.setTrimBox(...coords(trim)); page.setBleedBox(...coords(bleed));
    const {data}=CMYK.convertPixels(p,new Uint8Array(pixels),4);
    report.ink=Math.max(report.ink,CMYK.peakInk(data));
    const im=ctx.register(ctx.flateStream(data,{Type:'XObject',Subtype:'Image',Width:width,Height:height,ColorSpace:'DeviceCMYK',BitsPerComponent:8}));
    page.node.set(name('Resources'),ctx.obj({XObject:{Im:im},ProcSet:['PDF','ImageC']}));
    page.node.set(name('Contents'),ctx.register(ctx.flateStream('q '+w.toFixed(6)+' 0 0 '+h.toFixed(6)+' 0 0 cm /Im Do Q')));
  }
  CMYK.outputIntent(out,p);
  report.flat=true;
  report.audit=CMYK.auditPdf(out);
  report.clean=report.audit.total===0;
  if (!report.clean || !report.pages) throw Error('Could not verify the flattened PDF.');
  opts.onProgress?.('saving',0,1);
  // pdf-lib's classic writer hardcodes 1.7. The rebuilt file uses only 1.3
  // objects. Replace the fixed-length version without changing xref offsets.
  const bytes=await out.save({useObjectStreams:false});
  bytes.set(new TextEncoder().encode('%PDF-1.3'));
  return {bytes,report};
};
