// Engine start-up shared by the web app (src/ui/app.js) and the Figma plugin (figma-plugin/ui/app.js); the build
// puts this file first in the page's inline module. Libraries are embedded in <script type="text/plain"> tags
// and loaded from blob: URLs, so the page works from file:// and never fetches anything.
// The page script after it must define showFatal(message) and profileResult(message).
const $ = (s) => document.querySelector(s);
const src = (id) => document.getElementById('lib-' + id).textContent.replace(/<\\\/script/gi, '<' + '/script').replace(/<\\!--/g, '<' + '!--');
const blobUrl = (id) => URL.createObjectURL(new Blob([src(id)], { type: 'text/javascript' }));

const ENGINE = ['color', 'luts-coated', 'luts-coated51', 'luts-uncoated', 'content', 'streams', 'jpeg', 'preflight', 'profile', 'flat', 'convert', 'image'];
const urls = {};
for (const k of ['color', 'luts-coated', 'luts-coated51', 'luts-uncoated']) urls[k] = blobUrl(k);

// colour engine on the main thread too (for previews)
for (const k of ['color', 'luts-coated', 'luts-coated51', 'luts-uncoated']) await import(urls[k]);
const C = globalThis.CMYK;

// pdf.js for rendering previews
const pdfjs = await import(blobUrl('pdfjs'));
if (location.protocol === 'file:' || globalThis.PRESSTINT_HOST === 'figma') {
  // module workers from blob: are refused on file:// pages and in Figma's null-origin plugin frame; run pdf.js's
  // worker code on the main thread instead
  globalThis.pdfjsWorker = await import(blobUrl('pdfjsworker'));
} else {
  pdfjs.GlobalWorkerOptions.workerSrc = blobUrl('pdfjsworker');
}

const binary = name => Uint8Array.from(atob(src(name)),c=>c.charCodeAt(0));
class LocalData {
  async fetch({kind,filename}) {
    if(kind==='wasmUrl' && ['openjpeg.wasm','jbig2.wasm'].includes(filename)) return binary(filename);
    throw Error('Unavailable offline resource');
  }
}
const pdfSettings = {BinaryDataFactory:LocalData,useWorkerFetch:false,useWasm:true,useSystemFonts:true,enableXfa:false};
async function printPage(pdf,m) {
  try {
    const page = await (await pdf()).getPage(m.page);
    // one horizontal strip of the page at the requested resolution (the worker asks strip by strip)
    const viewport=page.getViewport({scale:m.dpi/72,rotation:0});
    const width=m.width, height=m.rows;
    if (Math.abs(viewport.width-width)>1 || Math.abs(viewport.height-m.height)>1) throw Error('Could not match the page size for the PDF/X-1a copy.');
    if (width>16384 || width*height>16e6) throw Error('This page is too large for a PDF/X-1a copy. Use regular PDF.');
    const canvas=document.createElement('canvas');
    canvas.width=width; canvas.height=height;
    try {
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      await page.render({canvasContext:ctx,viewport,transform:[1,0,0,1,0,-m.y],intent:'print',background:'white'}).promise;
      const pixels=ctx.getImageData(0,0,width,height).data.buffer;
      worker.postMessage({type:'pixels',pixels,width,height},[pixels]);
    } finally { canvas.width=canvas.height=0; page.cleanup(); }
  } catch(e) { worker.postMessage({type:'pixels',error:e.message || 'Could not render the page.'}); }
}

// conversion worker
const worker = new Worker(blobUrl('worker'));
worker.onerror = (e) => { document.documentElement.dataset.engine = 'failed: ' + (e.message || 'worker error'); showFatal(e.message || "The converter worker could not start."); };
const pending = new Map();
let workerReady;
const ready = new Promise((r) => (workerReady = r));
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { document.documentElement.dataset.engine = 'ready'; return workerReady(); }
  if (m.type === 'fatal') { document.documentElement.dataset.engine = 'failed: ' + m.message; return showFatal(m.message); }
  if (m.type==='profile') return profileResult(m);
  const job = pending.get(m.id);
  if (!job) return;
  if (m.type==='page') return printPage(job.pdf,m);
  if (m.type === 'progress') job.onProgress(m);
  else if (m.type === 'merged') { pending.delete(m.id); m.error ? job.reject(new Error(m.error)) : job.resolve(m); }
  else { pending.delete(m.id); m.type === 'done' ? job.resolve(m) : job.reject(new Error(m.message)); }
};
const sources = { lcms:src('lcms'), pdflib: src('pdflib'), jpegdec: src('jpegdec') };
ENGINE.forEach((k) => (sources[k] = src(k)));
const embedded = {};
for (const p of C.profiles()) {
  const node = document.getElementById('icc-' + p.id);
  if (node) {
    embedded[p.id] = Uint8Array.from(atob(node.textContent), c => c.charCodeAt(0));
    node.remove();
  }
}
worker.postMessage({ type: 'init', sources, order: ENGINE, embedded }, Object.values(embedded).map(b => b.buffer));
