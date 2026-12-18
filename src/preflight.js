// Inspect the document's declared page boundaries, fonts and placed image sizes.
// Box metadata alone cannot establish whether artwork actually extends into the bleed.
(function (C) {
  C.peakInk = function (bytes) {
    let peak = 0;
    for (let i = 0; i < bytes.length; i += 4)
      peak = Math.max(peak, bytes[i] + bytes[i+1] + bytes[i+2] + bytes[i+3]);
    return Math.round(peak * 100 / 255);
  };

  /* A page's boxes as the PDF spec defines them: corners in any order, the crop box clipped to the media box and
   * the bleed box clipped to the crop box. The trim box is left as declared, so a trim outside the bleed still shows. */
  C.pageBoxes = function (page) {
    const norm = b => ({ x: Math.min(b.x, b.x + b.width), y: Math.min(b.y, b.y + b.height), width: Math.abs(b.width), height: Math.abs(b.height) });
    const clip = (a, b) => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) }; };
    const media = norm(page.getMediaBox()), crop = clip(norm(page.getCropBox()), media), bleed = clip(norm(page.getBleedBox()), crop);
    return { media, crop, bleed, trim: norm(page.getTrimBox()) };
  };

  C.checkPdf = function (doc) {
    const { PDFName, PDFArray } = globalThis.PDFLib;
    const name = key => PDFName.of(key);
    const get = (obj, key) => doc.context.lookup(obj?.get(name(key)));
    const checks = { pages: [], fonts: [], partial: false };
    const missing = new Set();
    function checkFont(font) {
      if (!font || String(get(font,'Subtype')) === '/Type3') return;
      const child = get(font,'DescendantFonts');
      const base = child ? doc.context.lookup(child.get(0)) : font;
      const descriptor = get(base,'FontDescriptor');
      if (!['FontFile','FontFile2','FontFile3'].some(k => get(descriptor,k))) {
        missing.add(get(base,'BaseFont')?.decodeText() || 'Unnamed font');
      }
    }
    function compose([a,b,c,d],[e,f,g,h]) {
      return [a*e+b*g,a*f+b*h,c*e+d*g,c*f+d*h];
    }
    const visited = new Set();
    let budget = 10000;
    function inspect(streams, resources, matrix, page) {
      const stack = [];
      function placement(width, height) {
        const [a,b,c,d] = matrix;
        const dpi = Math.min(width * 72 / Math.hypot(a,b),height * 72 / Math.hypot(c,d));
        if (Number.isFinite(dpi) && dpi > 0) page.dpi = Math.min(page.dpi ?? Infinity, Math.round(dpi));
      }
      // a page's Contents array is one stream split into parts: an operator may sit in the next part from its operands
      const parts = streams.map(st => C.streams.decode(st)), joined = new Uint8Array(parts.reduce((n,x) => n + x.length + 1, 0));
      parts.reduce((at,x) => { joined.set(x,at); joined[at + x.length] = 10; return at + x.length + 1; }, 0);
      for (const data of [joined]) {
        for (const {op,args,dict} of C.content.tokenize(data)) {
          if (op === 'q') stack.push(matrix);
          if (op === 'Q' && stack.length) matrix = stack.pop();
          if (op === 'cm' && args.length === 6) matrix = compose(args.map(t => t.v),matrix);
          if (op === 'Tf') checkFont(get(get(resources,'Font'),args[0].v));
          if (op === 'BI') {
            const param = key => +dict[dict.indexOf('/'+key)+1];
            placement(param('W') || param('Width'),param('H') || param('Height'));
          }
          if (op !== 'Do') continue;
          const x = get(get(resources,'XObject'),args[0].v);
          const type = String(get(x?.dict,'Subtype'));
          if (type === '/Image') placement(get(x.dict,'Width')?.asNumber(),get(x.dict,'Height')?.asNumber());
          if (type === '/Form') {
            if (visited.has(x) || visited.size > 40 || --budget < 0) { checks.partial = true; continue; }
            visited.add(x);
            const m = get(x.dict,'Matrix')?.asArray().map(n => n.asNumber()) || [1,0,0,1];
            inspect([x],get(x.dict,'Resources') || resources,compose(m,matrix),page);
            visited.delete(x);
          }
        }
      }
    }
    for (const page of doc.getPages()) {
      const result = {};
      checks.pages.push(result);
      try {
        const unit = get(page.node,'UserUnit')?.asNumber() || 1;
        const {crop,media,trim,bleed} = C.pageBoxes(page);
        const edges = (a,b) => [a.x-b.x,a.y-b.y,b.x+b.width-a.x-a.width,b.y+b.height-a.y-a.height];
        const mm = x => Math.round(x * unit * 254 / 72) / 10;
        result.trim = !!get(page.node,'TrimBox');
        result.width = mm(trim.width); result.height = mm(trim.height);
        if (page.getRotation().angle % 180) [result.width,result.height] = [result.height,result.width];
        result.bleed = get(page.node,'BleedBox') ? mm(Math.min(...edges(trim,bleed))) : null;
        result.invalid = Math.min(...edges(trim,bleed),...edges(bleed,media),...edges(trim,crop)) < -0.01 ||
          trim.width <= 0 || trim.height <= 0 || unit <= 0;
        const contents = get(page.node,'Contents');
        const streams = contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref)) : contents ? [contents] : [];
        inspect(streams,page.node.Resources(),[unit,0,0,unit],result);
      } catch { checks.partial = true; }
    }
    checks.fonts = [...missing];
    return checks;
  };
})(globalThis.CMYK);
