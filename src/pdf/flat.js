// Optional, isolated print copy. Rebuilding from rendered pages removes source
// annotations, executable actions, transparency, font dependencies and RGB objects.
CMYK.flatPdf = async function(source,p,report,opts) {
  if (!p.icc) throw Error('PDF/X needs a printer profile. Choose one in Print settings.');
  const {PDFDocument,PDFName,PDFString,PDFHexString,degrees} = PDFLib;
  const out = await PDFDocument.create({updateMetadata:false}), ctx=out.context;
  const id = PDFHexString.of(Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join(''));
  ctx.trailerInfo.ID = ctx.obj([id,id]);
  out.setTitle('CMYK print copy');
  out.setCreator('Presstint');
  out.setProducer('Presstint');
  out.setCreationDate(new Date()); out.setModificationDate(new Date());
  const info = ctx.lookup(ctx.trailerInfo.Info), name = key => PDFName.of(key);
  info.set(name('GTS_PDFXVersion'), PDFString.of('PDF/X-1:2001'));
  info.set(name('GTS_PDFXConformance'), PDFString.of('PDF/X-1a:2001'));
  info.set(name('Trapped'),name('False'));
  // Pages are drawn in horizontal strips, so the browser never needs one huge canvas. 300 dpi up to about A0;
  // bigger pages go down to no less than 150 dpi, the usual resolution for large-format prints seen from a distance.
  const PAGE_MAX = 150e6, FILE_MAX = 600e6, STRIP = 8e6, MAX_SIDE = 16384;
  let total = 0, minDpi = 300;
  for (const [i,original] of source.getPages().entries()) {
    const {crop,trim,bleed}=CMYK.pageBoxes(original);
    const unit=original.node.lookup(name('UserUnit'))?.asNumber() || 1;
    const w=crop.width*unit, h=crop.height*unit;
    if (report.checks.pages[i].invalid || !(w>=3 && h>=3 && w<=14400 && h<=14400))
      throw Error('Check the page and bleed boundaries on page '+(i+1)+' before exporting PDF/X.');
    const dpi=Math.floor(Math.min(300, Math.sqrt(PAGE_MAX/(w*h))*72, MAX_SIDE*72/w));
    if (dpi<150) throw Error('Page '+(i+1)+' is too large for a PDF/X-1a copy. Use regular PDF.');
    const px=v=>Math.ceil(v*dpi/72-1e-6), pw=px(w), ph=px(h);          // 594 x 300 / 72 is 2475.0000000000005 in floating point
    total+=pw*ph; minDpi=Math.min(minDpi,dpi);
    if (total>FILE_MAX) throw Error('Too many pages for a single print copy. Split this PDF into smaller files.');
    opts.onProgress?.('pages',i,report.pages);
    const page=out.addPage([w,h]);
    page.setRotation(degrees(original.getRotation().angle));
    const coords=b=>[(b.x-crop.x)*unit,(b.y-crop.y)*unit,b.width*unit,b.height*unit];
    page.setTrimBox(...coords(trim)); page.setBleedBox(...coords(bleed));
    const rows=Math.max(1,Math.floor(STRIP/pw)), xobjects={}, draw=[];
    // greyscale pages print in black ink only: decide once for the whole page, so strips can't disagree
    let grey;
    if (rows<ph) {
      const pd=Math.min(72,Math.floor(Math.sqrt(4e6/(w*h))*72)), qw=Math.ceil(w*pd/72-1e-6), qh=Math.ceil(h*pd/72-1e-6);
      const look=await opts.raster(i+1,{dpi:pd,y:0,rows:qh,width:qw,height:qh});
      grey=CMYK.isGreyscaleImage(new Uint8Array(look.pixels),4);
    }
    for (let y=0, k=0; y<ph; y+=rows, k++) {
      const rh=Math.min(rows,ph-y);
      const {pixels,width,height}=await opts.raster(i+1,{dpi,y,rows:rh,width:pw,height:ph});
      if (width!==pw || height!==rh || pixels.byteLength!==width*height*4) throw Error('Could not verify page '+(i+1)+' at print size.');
      const {data}=CMYK.convertPixels(p,new Uint8Array(pixels),4,grey===undefined?undefined:{grey});
      report.ink=Math.max(report.ink,CMYK.peakInk(data));
      xobjects['Im'+k]=ctx.register(ctx.flateStream(data,{Type:'XObject',Subtype:'Image',Width:pw,Height:rh,ColorSpace:'DeviceCMYK',BitsPerComponent:8}));
      const sh=rh/ph*h, sy=h-(y+rh)/ph*h;
      draw.push('q '+w.toFixed(6)+' 0 0 '+sh.toFixed(6)+' 0 '+sy.toFixed(6)+' cm /Im'+k+' Do Q');
    }
    page.node.set(name('Resources'),ctx.obj({XObject:xobjects,ProcSet:['PDF','ImageC']}));
    page.node.set(name('Contents'),ctx.register(ctx.flateStream(draw.join('\n'))));
  }
  CMYK.outputIntent(out,p);
  report.flat=true; report.flatDpi=minDpi;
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
