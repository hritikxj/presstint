/* Conversion worker (classic worker created from a blob URL: module workers from blob: are refused on file://
 * pages in Chrome). Loads the libraries it is given as blob URLs, converts files off the main thread and posts
 * results back. Never touches the network. */
let ready = null, lcms, pageRequest;

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    // the page sends source text; blob: URLs must be created here (on file:// pages a worker may not load the
    // page's blob: URLs, each context has its own opaque origin)
    const url = (k) => URL.createObjectURL(new Blob([m.sources[k]], { type: 'text/javascript' }));
    m.urls = {}; for (const k of Object.keys(m.sources)) m.urls[k] = url(k);
    lcms = m.urls.lcms;
    ready = (async () => {
      importScripts(m.urls.pdflib);                         // UMD build -> self.PDFLib
      const dec = await import(m.urls.jpegdec);             // ES module -> JpegImage
      self.PdfjsJpegImage = dec.JpegImage;
      for (const k of m.order) importScripts(m.urls[k]);    // engine scripts register on self.CMYK
      for (const [id, bytes] of Object.entries(m.embedded)) self.CMYK.profile(id).icc = bytes;
    })();
    try { await ready; self.postMessage({ type: 'ready', profiles: self.CMYK.profiles().map(p => ({ id: p.id, label: p.label, condition: p.condition, info: p.info })) }); }
    catch (err) { self.postMessage({ type: 'fatal', message: String(err && err.message || err) }); }
    return;
  }
  if (m.type === 'pixels' && pageRequest) {
    const request = pageRequest; pageRequest = null;
    if (m.error) request.reject(Error(m.error)); else request.resolve(m);
    return;
  }
  if (m.type === 'profile') {
    try {
      await ready;
      const bytes = new Uint8Array(m.bytes);
      const meta = await CMYK.makeProfile(await import(lcms),m.wasm,bytes);
      CMYK.registerProfile(meta).icc = bytes;
      self.postMessage({type:'profile',meta});
    } catch (e) { self.postMessage({type:'profile',error:e.message}); }
    return;
  }
  if (m.type === 'merge') {
    // several PDFs -> one, a page after another (the Figma plugin's Single PDF; colours are converted afterwards)
    try {
      await ready;
      const out = await PDFLib.PDFDocument.create();
      for (const b of m.files) {
        const src = await PDFLib.PDFDocument.load(new Uint8Array(b));
        for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page);
      }
      const bytes = await out.save();
      const buf = bytes.buffer.byteLength === bytes.byteLength ? bytes.buffer : bytes.slice().buffer;
      self.postMessage({ type: 'merged', id: m.id, bytes: buf }, [buf]);
    } catch (err) { self.postMessage({ type: 'merged', id: m.id, error: String(err && err.message || err) }); }
    return;
  }
  if (m.type === 'convert') {
    const C = self.CMYK;
    const progress = (stage, done, total) => self.postMessage({ type: 'progress', id: m.id, stage, done, total });
    try {
      await ready;
      const bytes = new Uint8Array(m.bytes);
      let res;
      if (m.kind === 'pdf') {
        res = await C.convertPdf(bytes, m.profile, { onProgress: progress,
          raster: m.pdfx ? (page,strip) => new Promise((resolve,reject) => {
            pageRequest = {resolve,reject};
            self.postMessage({type:'page',id:m.id,page,...strip});
          }) : null });
        res.ext = 'pdf';
      } else {
        progress('image', 0, 1);
        res = await C.convertImage(bytes, m.profile, { mime: m.mime, format: m.imageFormat, dpi:m.dpi });
      }
      const out = res.bytes.buffer.byteLength === res.bytes.byteLength ? res.bytes.buffer : res.bytes.slice().buffer;
      self.postMessage({ type: 'done', id: m.id, bytes: out, ext: res.ext, report: res.report }, [out]);
    } catch (err) {
      self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
    }
  }
};
