// Web app page logic. Runs after src/ui/engine.js in the same inline module (see build/build.mjs).
/* ------------------------------------------------------------ state */
const state = { files: [], selected: null, paper: 'coated', coated: 'coated', imgfmt: 'jpg', page: 1, mode: 'compare', split: 50, busy: false, showAll: false };
let nextId = 1;
const PAPER_NOTE = {
  coated: ['FOGRA39', 'Keep this profile unless your printer requests another.'],
  coated51: ['FOGRA51', 'The newer coated standard. Untick it in Print settings to return to FOGRA39.'],
  uncoated: ['FOGRA52', 'For uncoated paper such as plain offset stock.']
};
const sel = () => state.files.find((x) => x.id === state.selected) || null;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const icon = (n, cls = 'i') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function fmtSize(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB'; }
function outName(f) { return f.file.name.replace(/\.(pdf|png|jpe?g)$/i, '') + (f.result.report.flat ? ' PDF-X-1a.' : ' CMYK.') + f.result.ext; }
const EXT_LABEL = { pdf: 'PDF', tif: 'TIFF', jpg: 'JPG' };

/* ------------------------------------------------------------ segmented controls */
function seg(el, key, onChange) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled || state[key] === b.dataset.v) return;
    el.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    state[key] = b.dataset.v; onChange();
  });
}
let profileRevision = 0;
function jobKey(f) {
  return [state.paper, state.paper==='custom' ? profileRevision : 0,
    f.kind==='image' ? state.imgfmt + f.dpi : !!f.pdfx].join('/');
}
function rerun(f) { f.result = null; f.status = 'ready'; render(); pump(); }
const mm = $('#mm'), density = $('#density');
function updateSize(from) {
  const r = sel()?.result?.report;
  if (!r) return;
  if (from === mm) density.value = mm.valueAsNumber>0 ? Math.round(r.width*25.4/mm.valueAsNumber) : '';
  const dpi = density.valueAsNumber, valid = dpi>0 && density.validity.valid;
  if (from !== mm) mm.value = valid ? +(r.width*25.4/dpi).toFixed(2) : '';
  $('#applySize').disabled = !valid;
  const label = r.assumed && dpi === r.dpi ? 'Suggested print size · ' : 'Print size · ';
  $('#sizeHint').textContent = valid ? label + +(r.width*25.4/dpi).toFixed(2) + ' × ' + +(r.height*25.4/dpi).toFixed(2) + ' mm. The image keeps its original pixels.' : 'Enter a resolution from 1 to 9600 dpi.';
}
for (const field of [mm,density]) field.oninput = () => updateSize(field);
$('#applySize').onclick = () => { const f=sel(); f.dpi=density.valueAsNumber; rerun(f); };
$('#resetSize').onclick = () => { const f=sel(); delete f.dpi; rerun(f); };
$('#pdfx').onchange = e => { const f=sel(); f.pdfx=e.target.checked; rerun(f); };
let displayedSize;
function renderOptions() {
  const f=sel();
  $('#options').hidden=!f;
  $('#paperSummary').textContent=state.paper==='custom' ? 'Custom' : state.paper==='uncoated' ? 'Uncoated' : 'Coated';
  $('#pdfOptions').hidden=f?.kind!=='pdf';
  $('#pdfx').checked=!!f?.pdfx;
  $('#sizeOptions').hidden=f?.kind!=='image' || !f.result;
  const r=f?.kind==='image' && f.result?.report;
  if (r && displayedSize!==r) {
    density.value=r.dpi;
    updateSize(density);
    $('#resetSize').hidden=!f.dpi;
  }
  displayedSize=r;
}
const chooseProfile=$('#chooseProfile'), hint=$('#profileHint');
chooseProfile.onclick=()=>$('#profileFile').click();
let profileName;
$('#profileFile').onchange=async e=>{
  const file=e.target.files[0]; e.target.value='';
  if (!file) return;
  chooseProfile.disabled=true;
  hint.textContent='Checking profile…';
  try {
    if(file.size>12*1024*1024) throw Error('Choose a CMYK profile up to 12 MB.');
    profileName=file.name;
    const bytes=await file.arrayBuffer();
    worker.postMessage({type:'profile',bytes,wasm:binary('lcms.wasm')},[bytes]);
  } catch(e) { profileResult({error:e.message}); }
};
function profileResult(m) {
  chooseProfile.disabled=false;
  if(m.error) { hint.textContent='Couldn’t use this profile. '+m.error; return; }
  C.registerProfile(m.meta);
  profileRevision++;
  state.paper='custom';
  $('#paper').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));
  $('#paperNote').textContent=profileName;
  $('#paperNote').title=profileName;
  $('#paperHint').hidden=true;
  hint.textContent='Applied to all files. Select a paper type to return to a preset.';
  changePaper();
}
function changePaper() {
  state.files.forEach(f=>{if(f.kind){ f.result=null; f.status='ready'; }});
  render(); proofAfter(); pump();
}

// changing paper or image format redoes the affected files automatically (no Convert button)
function showPaperPreset() {
  const [standard, guidance] = PAPER_NOTE[state.paper];
  $('#paperNote').textContent = standard;
  $('#paperNote').title = guidance;
  $('#paper button[data-v="coated"]').setAttribute('aria-pressed', String(state.paper !== 'uncoated'));
  $('#paper button[data-v="uncoated"]').setAttribute('aria-pressed', String(state.paper === 'uncoated'));
  hint.textContent='Optional. Use an ICC file from your printer for all files.';
  $('#paperHint').hidden = state.paper !== 'uncoated';
}
// Coated has two standards: FOGRA39 by default, FOGRA51 when ticked in Print settings.
$('#paper').addEventListener('click', (e) => {
  const b = e.target.closest('button'), next = b && (b.dataset.v === 'coated' ? state.coated : b.dataset.v);
  if (!b || b.disabled || state.paper === next) return;
  state.paper = next; showPaperPreset(); changePaper();
});
$('#fogra51').onchange = (e) => {
  state.coated = e.target.checked ? 'coated51' : 'coated';
  if (state.paper === 'uncoated') return;            // remembered for the next time Coated is chosen
  state.paper = state.coated; showPaperPreset(); changePaper();
};
seg($('#imgfmt'), 'imgfmt', () => {
  state.files.forEach((f) => { if (f.kind === 'image') { f.result = null; f.status = 'ready'; } });
  render(); pump();
});
seg($('#view'), 'mode', () => { $('#sheet').dataset.mode = state.mode; $('#under').dataset.mode = state.mode; });

// Snapshot only the boundary between the opening card and workspace. Never wait
// for PDF rendering or conversion inside the browser's transition callback.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let scene;
function changeWorkspace(update) {
  if (!document.startViewTransition || reducedMotion.matches || document.hidden) {
    update();
    return;
  }
  // Avoid capturing a live blur layer over the incoming artwork.
  const start = $('#start');
  start.classList.add('leaving');
  scene = document.startViewTransition(() => {
    start.classList.remove('leaving');
    update();
  });
  // A newer transition skips this one; that is expected, not an error.
  scene.ready.catch(() => {});
}
reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches) {
    scene?.skipTransition();
    for (const animation of $('.insp').getAnimations({subtree:true})) animation.cancel();
  }
});

/* ------------------------------------------------------------ adding and removing files */
const drop = $('#drop'), addMore = $('#addMore');
$('#pick').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
for (const zone of [drop, addMore]) {
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.remove('over'); }));
  zone.addEventListener('drop', (e) => { e.stopPropagation(); addFiles(e.dataTransfer.files); });
}
addMore.addEventListener('click', () => $('#pick').click());
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); });   // dropping anywhere on the page
drop.addEventListener('click', () => $('#pick').click());

async function addFiles(list) {
  if (!list.length) return;
  // A fresh batch starts on coated paper. Undo restores the previous job unchanged.
  if (!state.files.length) {
    state.paper = state.coated;
    showPaperPreset();
  }
  const previous = sel();
  const files = [...list];   // copy first: the picker's FileList is live and gets cleared right after this call
  for (const file of files) {
    let head;
    try { head = new Uint8Array(await file.slice(0, 8).arrayBuffer()); }
    catch { head = []; }
    let kind = null;
    if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) kind = 'pdf';
    else if ((head[0] === 0x89 && head[1] === 0x50) || (head[0] === 0xFF && head[1] === 0xD8)) kind = 'image';
    const f = { id: nextId++, file, kind, status: kind ? 'ready' : 'error', error: kind ? null : !head.length ? 'Empty or unreadable file.' : 'Not a PDF, PNG or JPG. Remove it and add one of those.', result: null, progress: 0 };
    state.files.push(f);
    if (sel()) queueThumbnail(f);
    if (!sel() && kind) state.selected = f.id;
  }
  const present = () => {
    render();
    if (!previous) renderPreview();
    pump();
  };
  if (!document.body.classList.contains('has-files')) changeWorkspace(present);
  else present();
}
let undoTimer = 0;
function removeFile(id) {
  const i = state.files.findIndex((x) => x.id === id); if (i < 0) return;
  const positions = new Map(Array.from($('#files').children,row=>[row,row.offsetTop]));
  const [f] = state.files.splice(i, 1); f.removed = true;
  const wasSelected = state.selected === id;
  if (wasSelected) { const n = state.files[i] || state.files[i - 1]; state.selected = n && n.kind ? n.id : (state.files.find((x) => x.kind) || {}).id ?? null; state.page = 1; state.showAll = false; }
  if (wasSelected || !sel()) renderPreview();
  render();
  f.shown=false;
  if (!reducedMotion.matches) for (const [row,top] of positions) {
    if (row.isConnected && top!==row.offsetTop) row.animate([{translate:'0 '+(top-row.offsetTop)+'px'},{translate:'0 0'}],{duration:180,easing:'ease-out'});
  }
  // undo for a few seconds (removing is one click, getting the file back should be too)
  const toast = $('#toast'); clearTimeout(undoTimer);
  $('#toastText').textContent = `Removed ${f.file.name}`;
  toast.hidden = false;
  $('#undo').onclick = () => {
    toast.hidden = true; $('#undo').onclick = null; clearTimeout(undoTimer);
    f.removed = false; queueThumbnail(f);
    // A removed file missed any settings changes made while the undo prompt was visible.
    if (f.status === 'working' || (f.result && f.result.key !== jobKey(f))) {
      f.result = null;
      f.status = 'ready';
    }
    state.files.splice(Math.min(i, state.files.length), 0, f);
    if (wasSelected || !sel()) { state.selected = f.kind ? f.id : state.selected; state.page = 1; }
    render(); renderPreview(); pump();
  };
  undoTimer = setTimeout(() => { toast.hidden = true; $('#undo').onclick = null; }, 6000);
}

/* ------------------------------------------------------------ converting (automatic, one file at a time) */
async function pump() {
  if (state.busy) return;
  state.busy = true;
  await ready;
  let f;
  while ((f = state.files.find((x) => x.status === 'ready'))) {
    f.status = 'working'; f.progress = 0.05; f.stage = 'Converting…'; render();
    const paper = state.paper, imgfmt = state.imgfmt, key=jobKey(f);
    let printTask;
    const pdf=async()=>{
      if (!printTask) printTask=pdfjs.getDocument({...pdfSettings,data:new Uint8Array(await f.file.arrayBuffer()),stopAtErrors:true});
      return printTask.promise;
    };
    try {
      const bytes = await f.file.arrayBuffer();
      const m = await new Promise((resolve, reject) => {
        pending.set(f.id, { pdf, resolve, reject, onProgress: (p) => {
          f.progress = p.stage === 'pages' ? 0.1 + 0.3 * p.done / p.total : p.stage === 'images' ? 0.4 + 0.55 * p.done / p.total : p.stage === 'saving' ? 0.97 : 0.5;
          f.stage = { pages: 'Converting colours…', images: `Converting images ${p.done}/${p.total}…`, saving: 'Saving…', image: 'Converting image…' }[p.stage] || 'Converting…';
          if (!f.removed && f.status === 'working') { renderFiles(); renderDownload(); }
        } });
        worker.postMessage({ type: 'convert', id: f.id, kind: f.kind, mime: f.file.type, bytes, profile: paper, imageFormat: imgfmt, dpi:f.dpi, pdfx:f.pdfx }, [bytes]);
      });
      if (f.removed) continue;
      // settings changed while this file was converting: do it again with the new ones
      if (key !== jobKey(f)) { f.status = 'ready'; continue; }
      f.result = { bytes: new Uint8Array(m.bytes), ext: m.ext, report: m.report, paper, key };
      f.status = 'done';
    } catch (err) { if (!f.removed) { f.status = key===jobKey(f) ? 'error' : 'ready'; f.error = err.message; } }
    finally { if (printTask) await printTask.destroy().catch(()=>{}); }
    render();
  }
  state.busy = false; render();
}

/* ------------------------------------------------------------ download */
function saveBlob(blob,name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function confirmDownload(button) {
  const use = button.querySelector('use');
  use.setAttribute('href','#i-check');
  clearTimeout(button.feedback);
  button.feedback = setTimeout(()=>use.setAttribute('href','#i-download'),1500);
}
function download(f,button) {
  if (f.status !== 'done') return;
  const type = {pdf:'application/pdf',tif:'image/tiff',jpg:'image/jpeg'}[f.result.ext];
  saveBlob(new Blob([f.result.bytes],{type}),outName(f));
  confirmDownload(button);
}
let packing = false;
function pack(files) {
  const used = new Set();
  const entries = files.map(f=>{
    const base = outName(f).replace(/[\\/<>:"|?*]/g,'_');
    let name = base, n = 2;
    while (used.has(name.normalize().toLowerCase())) name = base.replace(/\.[^.]+$/, ' ('+(n++)+')$&');
    used.add(name.normalize().toLowerCase());
    return [name,f.result.bytes];
  });
  return new Promise((resolve,reject)=>{
    if (entries.length>65535 || entries.reduce((n,[name,bytes])=>n+bytes.length+128+name.length*8,22)>=2**32) return reject();
    const url = blobUrl('zip');
    const zip = new Worker(url);
    URL.revokeObjectURL(url);
    zip.onmessage = e=>{ zip.terminate(); e.data ? resolve(e.data) : reject(); };
    zip.onerror = ()=>{ zip.terminate(); reject(); };
    zip.postMessage(entries);
  });
}
$('#dl').onclick = async () => {
  const ready = state.files.filter(f=>f.status==='done');
  if (packing || !ready.length) return;
  if (ready.length===1) return download(ready[0],$('#dl'));
  packing = true; renderDownload();
  try {
    const archive = await pack(ready);
    saveBlob(new Blob([archive],{type:'application/zip'}),'Presstint CMYK.zip');
    confirmDownload($('#dl'));
  } catch {
    $('#zipError').hidden=false;
  } finally { packing=false; renderDownload(); }
};

// Only decode one extra file at a time, independent of the active preview.
function thumbnail(f,source) {
  if (f.thumb || f.removed) return;
  const canvas=document.createElement('canvas');
  const scale=Math.min(108/source.width,132/source.height);
  canvas.width=Math.max(1,Math.round(source.width*scale));
  canvas.height=Math.max(1,Math.round(source.height*scale));
  canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
  f.thumb=canvas;
  const slot=$('#files [data-id="'+f.id+'"] .thumb');
  slot?.append(canvas);
  if (!reducedMotion.matches) canvas.animate([{opacity:0},{opacity:1}],{duration:200});
}
let thumbQueue=Promise.resolve();
function queueThumbnail(f) {
  thumbQueue=thumbQueue.then(async ()=>{
    if (f.removed || f.thumb || !f.kind) return;
    if (f.kind==='image') {
      const bmp=await createImageBitmap(f.file);
      try { thumbnail(f,bmp); } finally { bmp.close(); }
      return;
    }
    const task=pdfjs.getDocument({...pdfSettings,data:new Uint8Array(await f.file.arrayBuffer())});
    try {
      const page=await (await task.promise).getPage(1);
      const v=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:Math.min(108/v.width,132/v.height)});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width); canvas.height=Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      thumbnail(f,canvas);
    } finally { await task.destroy(); }
  }).catch(()=>{}); // Keep the file icon if the thumbnail cannot be decoded.
}

/* ------------------------------------------------------------ panel */
function render() {
  const hasFiles = state.files.length > 0;
  document.body.classList.toggle('has-files', hasFiles);
  renderFiles(); renderHead(); renderOptions(); renderChanges(); renderNotes(); renderDownload();
  // the page keeps room under the bottom bar (touch layouts) so nothing ever hides behind it
  $('#imgSec').hidden = !state.files.some((f) => f.kind === 'image' && !alreadyFile(f));
  $('#mixed').hidden=!state.files.some(f=>f.kind==='pdf');
  $('#zipError').hidden=true;
  syncBar();
}
// A CMYK JPG can't be converted again, but that isn't a failure: there is nothing to do.
const alreadyFile = (f) => f.status === 'error' && /already CMYK/.test(f.error || '');
function fileMeta(f) {
  if (alreadyFile(f)) return ['Already CMYK', ''];
  if (f.status === 'error') return [esc(f.error), 'bad'];
  if (f.status === 'working') return [esc(f.stage), ''];
  if (f.status === 'ready') return ['Waiting to convert', ''];
  const r = f.result.report;
  const format = r.flat ? 'PDF/X-1a' : EXT_LABEL[f.result.ext];
  const pages = f.kind === 'pdf' ? ' · '+plural(r.pages,'page') : '';
  if (f.kind === 'pdf' && alreadyCmyk(r)) return [plural(r.pages,'page')+' · Already CMYK',''];
  return [format+pages+' · '+fmtSize(f.result.bytes.byteLength),''];
}
// Long names are cut in the middle, so the ending that tells similar files apart stays visible.
function midName(name) {
  const tail = 11;
  if (name.length <= tail + 10) return `<span class="a">${esc(name)}</span>`;
  return `<span class="a">${esc(name.slice(0, -tail))}</span><span class="b">${esc(name.slice(-tail))}</span>`;
}
function renderFiles() {
  const ul = $('#files');
  const focused = document.activeElement;
  const activeRow = focused.closest('.file');
  const rows = new Map([...ul.children].map(row => [Number(row.dataset.id), row]));
  ul.classList.toggle('one', state.files.length === 1);
  const badge=$('#fileCount');
  if (+badge.textContent!==state.files.length) {
    badge.textContent=state.files.length;
    if (!reducedMotion.matches) badge.animate([{scale:'.85'},{scale:'1.08'},{scale:'1'}],{duration:210});
  }
  state.files.forEach((f, index) => {
    let li = rows.get(f.id);
    rows.delete(f.id);
    if (li) {
      li.setAttribute('aria-selected', String(f.id === state.selected));
      if (li.dataset.status === f.status && !!li.querySelector('.save') === (f.status==='done' && state.files.length>1)) {
        if (f.status === 'working') {
          li.querySelector('.bar').style.width = Math.round(f.progress * 100) + '%';
          li.querySelector('.m').textContent = f.stage;
        }
        return;
      }
      li.remove();
    }
    li = document.createElement('li');
    li.className = 'file'; li.setAttribute('role', 'option'); li.dataset.status = f.status; li.dataset.id = f.id;
    li.setAttribute('aria-selected', String(f.id === state.selected)); li.tabIndex = f.kind ? 0 : -1;
    const [meta, cls] = fileMeta(f);
    const warning=f.result && printWarnings(f.result.report)[0]?.replace('Print options','Print settings');
    li.innerHTML = `<span class="thumb" aria-hidden="true">${icon(f.kind === 'image' ? 'image' : 'file')}</span><div class="t"><div class="n" title="${esc(f.file.name)}">${midName(f.file.name)}</div><div class="m ${cls}">${warning ? '<span class="flag" title="'+esc(warning)+'" aria-label="'+esc(warning)+'">'+icon('alert','i s')+'</span>' : ''}${meta}</div></div>` +
      (f.status==='done' && state.files.length>1 ? `<button class="save" type="button" title="Download this file" aria-label="Download ${esc(f.file.name)}">${icon('download')}</button>` : '') +
      `<button class="x"  type="button" aria-label="Remove ${esc(f.file.name)}">${icon('close', 'i s')}</button>` +
      (f.status === 'working' ? `<span class="bar" style="width:${Math.round(f.progress * 100)}%"></span>` : '');
    if (f.thumb) li.querySelector('.thumb').append(f.thumb);
    li.addEventListener('click', (e) => { if (e.target.closest('.save')) return download(f,li.querySelector('.save')); if (e.target.closest('.x')) return removeFile(f.id); if (f.kind && f.id !== state.selected) { state.selected = f.id; state.page = 1; state.showAll = false; render(); renderPreview(); } });
    li.addEventListener('keydown', (e) => {
      if (e.target !== li) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.click(); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeFile(f.id); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const sib = e.key === 'ArrowDown' ? li.nextElementSibling : li.previousElementSibling; if (sib) { sib.click(); $(`#files [data-id="${sib.dataset.id}"]`)?.focus(); } }
    });
    ul.insertBefore(li, ul.children[index] || null);
    if (!f.shown && !reducedMotion.matches) li.animate([{opacity:0,translate:'0 5px'},{opacity:1,translate:'0 0'}],{duration:200});
    f.shown=true;
  });
  rows.forEach(row => row.remove());
  if (activeRow && !activeRow.isConnected) {
    const replacement = ul.querySelector('[data-id="' + activeRow.dataset.id + '"]');
    const target = replacement && focused.matches('.x') ? replacement.querySelector('.x') : replacement;
    (target || ul.querySelector('[aria-selected=true]') || (state.files.length ? addMore : drop)).focus({ preventScroll: true });
  }
}
function setHead(title, cls, ic, text) {
  if ($('#title').textContent === title && $('#status').dataset.message === text) return;
  $('#status').dataset.message = text;
  $('#title').textContent = title;
  const s = $('#status'); s.className = 'status ' + cls; s.innerHTML = icon(ic, 'i s') + `<span>${text}</span>`;
}
function renderHead() {
  const f = sel();
  if (!state.files.length) return setHead('Make it print\u2011ready.', '', 'plus', 'Add a file to start.');
  if (!f) return setHead('Nothing to convert.', 'bad', 'alert', 'Add a PDF, PNG or JPG file.');
  if (f.status === 'error' && f.pdfx) return setHead('PDF/X unavailable', 'bad','alert',esc(f.error)+' Turn off PDF/X in Print settings to retry.');
  if (alreadyFile(f)) return setHead('Already CMYK', 'ok', 'check', 'This JPG is already CMYK, so nothing needed converting. Send it as it is.');
  if (f.status === 'error') return setHead('Couldn’t convert this file.', 'bad', 'alert', esc(f.error) + ' Try removing it and adding it again, or export it again from your design app.');
  if (f.status !== 'done') return setHead('Converting…', '', 'lock', 'On this device. Nothing is uploaded.');
  const r = f.result.report;
  const issues = printWarnings(r).map(text=>text.replace('Print options','Print settings'));
  if (r.clean === false) return setHead('Incomplete conversion', 'bad', 'alert', esc(issues[0]));
  if (issues.length) return setHead('Check before printing', 'warn', 'alert', esc(issues[0]));
  const files=state.files;
  if (files.some(x=>x.status==='working' || x.status==='ready')) return setHead('Converting…','','lock','You can download finished files individually.');
  const count=files.filter(x=>x.status==='done').length;
  if (files.some(x=>x.status==='error' && !alreadyFile(x))) return setHead('Some files failed','bad','alert',count+' of '+files.length+' files ready. Only finished files will download.');
  const done=files.filter(x=>x.status==='done');
  if (done.some(x=>x.result.report.clean===false)) return setHead('Incomplete conversion','bad','alert','Select a marked file for details.');
  if (done.some(x=>printWarnings(x.result.report).length)) return setHead('Check before printing','warn','alert','Select a marked file for details.');
  // nothing to convert in any file: say so, so nobody thinks the colours changed
  if (files.every(x=>alreadyFile(x) || (x.kind==='pdf' && alreadyCmyk(x.result.report)))) return setHead('Already CMYK','ok','check',count>1 ? 'Nothing needed converting in these files. The colours are unchanged.' : 'Nothing needed converting. The colours are unchanged.');
  return setHead('Converted to CMYK','ok','check',count>1 ? count+' files ready to download' : 'Your file is ready to download.');
}
function renderChanges() {
  const f = sel(), sec = $('#chSec');
  const list = f && f.status === 'done' && f.result.report.nearest ? [...f.result.report.nearest].sort((a, b) => b.dE - a.dE) : [];
  sec.hidden = !list.length; if (!list.length) return;
  $('#chCount').textContent = list.length;
  $('#chBody').textContent = `${list.length === 1 ? '1 colour was' : list.length + ' colours were'} too bright for ink. ${list.length === 1 ? 'It' : 'Each'} moved to the closest shade it can print.`;
  const p = C.profile(f.result.paper), ul = $('#changes'); ul.innerHTML = '';
  list.slice(0, state.showAll ? list.length : 4).forEach((n) => {
    const lab = C.cmykToLab(p, ...n.cmyk.map((v) => v * 255)), rgb = C.labToSrgb(...lab).map((v) => Math.max(0, Math.min(255, Math.round(v))));
    const k = n.cmyk.map((v) => Math.round(v * 100));
    const li = document.createElement('li');
    const warning=f.result && printWarnings(f.result.report)[0]?.replace('Print options','Print settings');
    li.innerHTML = `<span class="pair"><i style="background:${n.hex}" title="On screen ${n.hex}"></i>${icon('arrow-r', 'i s')}<i style="background:rgb(${rgb.join(',')})" title="In print"></i></span>` +
      `<span class="c">C${k[0]} M${k[1]} Y${k[2]} K${k[3]}</span><span class="d">ΔE ${n.dE.toFixed(1)}</span>`;
    li.setAttribute('aria-label', `${n.hex} prints as cyan ${k[0]}, magenta ${k[1]}, yellow ${k[2]}, black ${k[3]}, change ${n.dE.toFixed(1)}`);
    ul.appendChild(li);
  });
  $('#chNote').textContent = 'ΔE is how visible a change is: under 2 is hard to notice, above 5 stands out.';
  const more = $('#chMore'); more.hidden = list.length <= 4;
  more.textContent = state.showAll ? 'Show fewer' : `Show all ${list.length}`;
}
$('#chMore').addEventListener('click', () => { state.showAll = !state.showAll; renderChanges(); });
function renderNotes() {
  const el = $('#report'), f = sel();
  const wasOpen = el.dataset.file===String(f?.id) && el.querySelector('details')?.open;
  el.dataset.file=f?.id || ''; el.innerHTML = '';
  if (!f || f.status !== 'done') return;
  const r = f.result.report, notes = printWarnings(f.result.report).slice(1).map(msg => ['warn',esc(msg.replace('Print options','Print settings'))]);
  if (r.flat) notes.push(['','Ask your print shop to check this PDF/X-1a copy before printing.']);
  const checks = document.createElement('details');
  checks.open=!!wasOpen;
  checks.innerHTML = '<summary>Print checks</summary>';
  for (const line of checkDetails(r)) {
    const entry = document.createElement('p');
    entry.textContent = line; checks.append(entry);
  }
  el.append(checks);
  notes.forEach(([cls, html]) => { const d = document.createElement('div'); d.className = 'note ' + cls; d.innerHTML = html; el.appendChild(d); });
}
function renderDownload() {
  const b=$('#dl'), ready=state.files.filter(f=>f.status==='done');
  const working=state.files.find(f=>f.status==='working');
  const busy=packing || working || state.files.some(f=>f.status==='ready');
  const count=ready.length;
  b.disabled=!!busy || !count;
  b.setAttribute('aria-busy',String(!!busy));
  const total=state.files.filter(f=>f.kind).length;
  let label='Download';
  if (packing) label='Preparing ZIP…';
  else if (working) label=total>1 ? 'Converting '+(state.files.filter(f=>f.kind && ['done','error'].includes(f.status)).length+1)+' of '+total+'…' : 'Converting… '+Math.round(working.progress*100)+'%';
  else if (busy) label='Waiting…';
  else if (count>1) label='Download '+(count===state.files.length?'all ':'')+count+' files';
  else if (count) label=ready[0].result.report.flat ? 'Download PDF/X-1a' : 'Download CMYK '+EXT_LABEL[ready[0].result.ext];
  $('#dlLabel').textContent=label;
  $('#zipLabel').hidden=!!busy || count<2;
  $('#dlSize').textContent=busy || !count ? '' : fmtSize(ready.reduce((n,f)=>n+f.result.bytes.byteLength,0));
}
/* ------------------------------------------------------------ preview: the sheet, the room light, compare */
let doc = null, docFor = null, renderTok = 0;
const before = $('#before'), after = $('#after'), sheet = $('#sheet'), area = $('#area');
function showSheet(on, msg, preparing = false) {
  area.classList.toggle('preparing', preparing);
  $('#start').hidden = drop.hidden = on || !!msg || state.files.length > 0;
  if (!on) area.style.height = '';
  sheet.hidden = !on; $('#under').hidden = !on;
  $('#msg').hidden = !msg; if (msg) $('#msg').innerHTML = msg;
  $('#view').querySelectorAll('button').forEach((b) => (b.disabled = !on));
  $('#view').style.visibility = on ? '' : 'hidden';
  $('#env').classList.toggle('on', on);
}
async function renderPreview() {
  const f = sel(), tok = ++renderTok;
  if (docFor !== (f?.id ?? null)) {
    doc?.loadingTask.destroy().catch(() => {});
    doc = docFor = null;
    $('#pager').hidden = true;
    if (f) showSheet(false, 'Preparing preview…', true);
  }
  if (!f) { showSheet(false, state.files.length ? 'No preview for this file.' : ''); return; }
  // Keep fast page turns at full brightness. Dim the previous page only on a slow render.
  const dimTimer = !sheet.hidden && setTimeout(() => {
    if (tok === renderTok) sheet.style.opacity = '.68';
  }, 160);
  try {
    let src;
    if (f.kind === 'pdf') {
      if (docFor !== f.id) {
        const data = new Uint8Array(await f.file.arrayBuffer());
        if (tok !== renderTok) return;
        const loaded = await pdfjs.getDocument({ data, ...pdfSettings, isOffscreenCanvasSupported: true, stopAtErrors: false }).promise;
        if (tok !== renderTok) return loaded.loadingTask.destroy().catch(() => {});
        doc = loaded; docFor = f.id;
      }
      const page = await doc.getPage(state.page);
      if (tok !== renderTok) return;
      const vp0 = page.getViewport({ scale: 1 }), scale = Math.min(3, 1800 / Math.max(vp0.width, vp0.height));
      const vp = page.getViewport({ scale });
      src = document.createElement('canvas'); src.width = Math.round(vp.width); src.height = Math.round(vp.height);
      const ctx = src.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, src.width, src.height);
      await page.render({ canvasContext: ctx, viewport: vp, background: 'white' }).promise;
      if (tok !== renderTok) return;
      $('#pager').hidden = doc.numPages < 2; $('#pageno').textContent = `${state.page} / ${doc.numPages}`;
      $('#prev').disabled = state.page <= 1; $('#next').disabled = state.page >= doc.numPages;
    } else {
      const bmp = await createImageBitmap(f.file, { colorSpaceConversion: 'default' });
      if (tok !== renderTok) { bmp.close(); return; }
      docFor = f.id;
      const s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
      src = document.createElement('canvas'); src.width = Math.max(1, Math.round(bmp.width * s)); src.height = Math.max(1, Math.round(bmp.height * s));
      const ctx = src.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, src.width, src.height); ctx.drawImage(bmp, 0, 0, src.width, src.height);
      bmp.close();
      $('#pager').hidden = true;
    }
    if (tok !== renderTok) return;
    for (const c of [before, after]) { c.width = src.width; c.height = src.height; }
    before.getContext('2d').drawImage(src, 0, 0);
    // Reuse the rendered first page for a small local thumbnail, even after reconversion.
    if (state.page === 1) thumbnail(f,src);
    // room light: the sheet itself, tiny, blurred far out behind everything
    const env = $('#env'), ectx = env.getContext('2d'); env.width = 48; env.height = Math.min(256, Math.max(16, Math.round(48 * src.height / src.width)));
    ectx.drawImage(src, 0, 0, env.width, env.height);
    proofAfter();
    sheet.style.opacity = '';
    showSheet(true); fit();
  } catch (err) {
    if (tok === renderTok) { sheet.style.opacity = ''; showSheet(false, `Preview not available for this file.<br><small>${esc(err.message || err)}</small>`); }
  } finally {
    clearTimeout(dimTimer);
  }
}
// print simulation on the chosen paper
function proofAfter() {
  if (!before.width) return;
  const id = before.getContext('2d').getImageData(0, 0, before.width, before.height);
  C.proofPixels(C.profile(state.paper), id.data);
  after.getContext('2d').putImageData(id, 0, 0);
}
// fit the sheet inside the stage, keeping its shape
const stacked = matchMedia('(max-width:960px)');
function fit() {
  if (sheet.hidden || !before.width) { area.style.height = ''; return; }
  // stacked layouts: the stage hugs the sheet's shape (no empty bands), leaving room for the toolbar and download action
  if (stacked.matches) {
    // Measure the actual controls, including a wrapped pager and the safe-area padding.
    const top = area.getBoundingClientRect().top - $('.stage').getBoundingClientRect().top;
    const available = innerHeight - top - $('.foot').offsetHeight - $('#under').offsetHeight - 28;
    const want = Math.round(Math.min(area.clientWidth * before.height / before.width, Math.max(80, available)));
    if (Math.abs(area.clientHeight - want) > 1) area.style.height = want + 'px';
  } else if (area.style.height) area.style.height = '';
  const r = area.getBoundingClientRect(), k = Math.min(r.width / before.width, r.height / before.height);
  const w = Math.max(1, Math.floor(before.width * k)), h = Math.max(1, Math.floor(before.height * k));
  before.style.width = w + 'px'; before.style.height = h + 'px';
  $('#under').style.width = w + 'px';
  // Keep the captions beside the proof when wide artwork leaves space below it.
  $('#under').style.setProperty('--caption-offset', Math.round((h - r.height) / 2) + 'px');
}
new ResizeObserver(fit).observe(area);
stacked.addEventListener('change', fit);
window.addEventListener('resize', fit);
$('#prev').addEventListener('click', () => { if (state.page > 1) { state.page--; renderPreview(); } });
$('#next').addEventListener('click', () => { if (doc && state.page < doc.numPages) { state.page++; renderPreview(); } });

// compare slider: drag anywhere on the sheet, or use the arrow keys on the handle
const knob = $('#knob'), centre = $('#centre');
centre.addEventListener('click', () => {
  setSplit(50);
  knob.focus({ preventScroll: true });
});
function setSplit(v) {
  state.split = Math.max(0, Math.min(100, v));
  sheet.style.setProperty('--split', state.split + '%');
  const label = Math.round(state.split) + '%';
  if (centre.lastElementChild.textContent !== label) centre.lastElementChild.textContent = label;
  centre.disabled = state.split === 50;
  knob.setAttribute('aria-valuenow', String(Math.round(state.split)));
  knob.setAttribute('aria-valuetext', `${Math.round(state.split)}% on screen, ${100 - Math.round(state.split)}% in print`);
}
let dragging = false;
const fromEvent = (e) => { const r = sheet.getBoundingClientRect(); setSplit((e.clientX - r.left) / r.width * 100); };
sheet.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || e.button !== 0 || state.mode !== 'compare') return;
  // on touch screens, swiping the sheet scrolls the page: only the handle drags
  if (e.pointerType !== 'mouse' && !e.target.closest('.handle')) return;
  dragging = true; sheet.classList.add('dragging'); sheet.setPointerCapture(e.pointerId); fromEvent(e); knob.focus({ preventScroll: true });
});
sheet.addEventListener('pointermove', (e) => { if (dragging && e.isPrimary) fromEvent(e); });
sheet.addEventListener('lostpointercapture', () => { dragging = false; sheet.classList.remove('dragging'); });
knob.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 10 : 2;
  const v = { ArrowLeft: state.split - step, ArrowDown: state.split - step, ArrowRight: state.split + step, ArrowUp: state.split + step, Home: 0, End: 100, Enter: 50 }[e.key];
  if (v !== undefined) { e.preventDefault(); setSplit(v); }
});

function syncBar() { const foot = $('.foot'); if (getComputedStyle(foot).position === 'fixed') document.body.style.setProperty('--bar', foot.offsetHeight + 'px'); }
new ResizeObserver(() => { syncBar(); fit(); }).observe($('.foot'));
/* ------------------------------------------------------------ misc */
// keyboard: Cmd/Ctrl+O adds files, Cmd/Ctrl+S downloads, arrow keys turn pages (outside the slider and lists)
const MAC = /Mac|iPhone|iPad/.test(navigator.platform), MOD = MAC ? '⌘' : 'Ctrl+';
document.addEventListener('keydown', (e) => {
  if ($('dialog[open]')) return;
  const mod = MAC ? e.metaKey : e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); $('#pick').click(); }
  else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); $('#dl').click(); }
  else if (!mod && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.closest('input,button,[role=option],dialog') && doc && !$('#pager').hidden) {
    e.preventDefault(); $(e.key === 'ArrowLeft' ? '#prev' : '#next').click();
  }
});
addMore.title = `Add files (${MOD}O)`; $('#dl').title = `Download (${MOD}S)`; drop.title = `Choose files (${MOD}O)`;
$('#about').addEventListener('click', () => $('#aboutDlg').showModal());
function showFatal(msg) { showSheet(false, `The converter could not start in this browser.<br><small>${esc(msg)}</small>`); }
render();
if (!String(document.documentElement.dataset.engine || '').startsWith('failed')) showSheet(false, '');   // empty state from the start
