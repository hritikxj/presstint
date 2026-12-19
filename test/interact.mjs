// Interaction checks on the built page (offline, file://): two files, paper switch reconverts, compare slider
// (drag + keys), view modes, image-format section, remove. Usage: node test/interact.mjs <pdf> <png>
import { spawn, execFileSync } from 'child_process'; import path from 'path'; import fs from 'fs'; import os from 'os';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [pdf, png] = process.argv.slice(2).map((p) => path.resolve(p));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cmyk-int-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res) => { let b = ''; chrome.stderr.on('data', (d) => { b += d; const m = b.match(/ws:\/\/[^\s]+/); if (m) res(m[0]); }); });
const t = (await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json()).find((x) => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const w = new Map(), errors = []; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && w.has(m.id)) { w.get(m.id)(m); w.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || '')); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(JSON.stringify(m.params.args.map((a) => a.value || a.description))); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; w.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const check = (name, ok, info = '') => { console.log((ok ? 'ok  ' : 'FAIL') + ' ' + name + (info ? ' · ' + info : '')); if (!ok) fails++; };
await send('Runtime.enable');
await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'file://' + path.resolve('index.html') });
for (let i = 0; i < 80 && (await ev('document.documentElement.dataset.engine')) !== 'ready'; i++) await sleep(250);
const doc = await send('DOM.getDocument'); const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#pick' });
const statuses = () => ev("[...document.querySelectorAll('#files .file')].map(l=>l.dataset.status).join(',')");
const waitAll = async () => { for (let i = 0; i < 400; i++) { const s = await statuses(); if (s && !/ready|working/.test(s)) return s; await sleep(250); } return statuses(); };
check('empty state shows drop target, hides view switch', await ev("!document.querySelector('#drop').hidden && document.querySelector('#dl').disabled && getComputedStyle(document.querySelector('#view')).visibility==='hidden'"));
const coffeePosition = () => ev("(()=>{const {x,y}=document.querySelector('#tip-link').getBoundingClientRect();return [x,y].join(',')})()");
const creditPosition = () => ev("(()=>{const b=document.querySelector('#about').getBoundingClientRect();return [Math.round((b.left+b.right-innerWidth)/2),b.top]})()");
const initialCredit = await creditPosition();
check('footer is centered on launch', initialCredit[0] === 0);
const initialCoffeePosition = await coffeePosition();
check('one visible picker and no paper selection on launch', await ev("document.querySelector('#start #drop').offsetWidth > 0 && !document.querySelector('#paper').offsetWidth && !document.querySelector('#addMore').offsetWidth"));
await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [pdf, png] });
await sleep(300);
check('download button shows progress while converting', /Converting|Waiting/.test(await ev("document.querySelector('#dlLabel').textContent")), await ev("document.querySelector('#dlLabel').textContent"));
check('two files convert on their own', (await waitAll()) === 'done,done', await statuses());
check('images section appears with an image file', await ev("!document.querySelector('#imgSec').hidden"));
check('download all offered', /^Download all 2 \(ZIP\)$/.test(await ev("document.querySelector('#dlLabel').textContent")), await ev("document.querySelector('#dlLabel').textContent"));
{
  const z = await ev(`(async()=>{let blob,name;const o=URL.createObjectURL;URL.createObjectURL=(b)=>{blob=b;return o.call(URL,b)};const c=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){name=this.download};document.querySelector('#dl').click();await new Promise(r=>setTimeout(r,500));URL.createObjectURL=o;HTMLAnchorElement.prototype.click=c;if(!blob)return null;const b=new Uint8Array(await blob.arrayBuffer());let s='';for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode(...b.subarray(i,i+32768));return {name,type:blob.type,b64:btoa(s)}})()`);
  let info = 'no zip';
  if (z) {
    const zp = path.resolve('test/out/download-all.zip'); fs.mkdirSync(path.dirname(zp), { recursive: true }); fs.writeFileSync(zp, Buffer.from(z.b64, 'base64'));
    info = execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps([z.testzip(), z.namelist()]))', zp]).toString().trim();
  }
  const [bad, names] = z ? JSON.parse(info) : [1, []];
  check('one button and at most one link under it', (await ev("[...document.querySelectorAll('.foot button')].filter(b=>b.offsetWidth).length")) <= 2, await ev("[...document.querySelectorAll('.foot button')].filter(b=>b.offsetWidth).map(b=>b.textContent.trim()).join(' | ')"));
  check('file list says what was converted', /colour|image|Already CMYK|px/.test(await ev("[...document.querySelectorAll('.file .m')].map(e=>e.textContent).join(' | ')")) && !(await ev("document.body.innerText")).includes('0 colours'), await ev("[...document.querySelectorAll('.file .m')].map(e=>e.textContent).join(' | ')"));
  check('main button saves one zip with both files', z && z.type === 'application/zip' && /\.zip$/.test(z.name) && bad === null && names.length === 2 && names.every((n) => / CMYK\.(pdf|tif|jpg)$/.test(n)), (z ? z.name + ' ' : '') + info);
}
check('ΔE explained', (await ev("document.querySelector('#chNote').textContent")).includes('under 2'));
check('sheet visible, drop hidden', await ev("!document.querySelector('#sheet').hidden && document.querySelector('#drop').hidden"));
// Let the initial reveal finish before watching for an unintended replay on release.
await sleep(400);
await ev("window.replays = []; document.querySelector('#sheet').addEventListener('animationstart', e => window.replays.push(e.animationName))");
// compare slider drag
const r = await ev("(()=>{const b=document.querySelector('#sheet').getBoundingClientRect();return [b.left,b.top,b.width,b.height]})()");
const [L, T, W, H] = r;
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: L + W * 0.5, y: T + H * 0.3, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: L + W * 0.25, y: T + H * 0.3, button: 'left', buttons: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: L + W * 0.25, y: T + H * 0.3, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, buttons: 0 });
await sleep(160);
const replays = await ev('window.replays');
check('releasing the slider and moving away keeps the proof and handle visible', !replays.length, replays.join(', '));
const split = await ev("parseFloat(document.querySelector('#sheet').style.getPropertyValue('--split'))");
check('dragging moves the split', Math.abs(split - 25) < 2, split + '%');
await ev("document.querySelector('#knob').focus()");
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
const split2 = await ev("parseFloat(document.querySelector('#sheet').style.getPropertyValue('--split'))");
check('arrow key nudges the split', Math.abs(split2 - split - 2) < 0.5, split2 + '%');
check('footer stays centered when preview opens', JSON.stringify(await creditPosition()) === JSON.stringify(initialCredit));
await ev("document.querySelector('#about').click()");
check('footer link opens help', await ev("document.querySelector('#aboutDlg').open"));
await ev("document.querySelector('#aboutDlg').close()");
check('support stays in the same header position', await coffeePosition() === initialCoffeePosition);
check('support clears the inspector', await ev("document.querySelector('#tip-link').getBoundingClientRect().bottom < document.querySelector('.insp').getBoundingClientRect().top"));
// The support panel works offline without navigating to a payment provider.
await ev("document.querySelector('#tip-link').click(); document.querySelector('#tab-upi').click()");
check('support opens over the proof', await ev("document.querySelector('#support-dialog').open && document.querySelector('[data-support=app]').textContent === 'Presstint'"));
const qr = await ev("document.querySelector('#upi-qr path').getAttribute('d')");
await ev("document.querySelector('[data-amount=\"50\"]').click()");
check('changing the amount updates the QR and payment link', qr && qr !== await ev("document.querySelector('#upi-qr path').getAttribute('d')") && await ev("new URL(document.querySelector('#upi-open').href).searchParams.get('am') === '50'"));
await ev("document.querySelector('[data-amount=\"50\"]').click(); document.querySelector('#upi-more').click()");
check('open amount and UPI fallback', await ev("!new URL(document.querySelector('#upi-open').href).searchParams.has('am') && !document.querySelector('#upi-id-row').hidden"));
await ev("document.querySelector('#tab-card').click()");
check('card checkout stays external', await ev("!document.querySelector('#pane-card').hidden && document.querySelector('.bmc').target === '_blank' && document.querySelector('.bmc').hostname === 'www.buymeacoffee.com'"));
await ev("document.querySelector('#support-close').click()");
check('support closes without resetting the proof', await ev("!document.querySelector('#support-dialog').open && !document.querySelector('#sheet').hidden"));
check('comparison readout follows the divider', await ev("document.querySelector('#centre span').textContent === '27%'"));
await ev("document.querySelector('#centre').click()");
check('centering restores an even split', await ev("document.querySelector('#knob').getAttribute('aria-valuenow') === '50' && document.querySelector('#centre').disabled"));
check('selected file has a thumbnail', await ev("!!document.querySelector('.file[aria-selected=true] .thumb canvas')"));
// before/after canvases actually differ (print simulation)
const diff = await ev("(()=>{const a=document.querySelector('#before').getContext('2d').getImageData(0,0,300,300).data,b=document.querySelector('#after').getContext('2d').getImageData(0,0,300,300).data;let d=0;for(let i=0;i<a.length;i+=4)d+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);return d/(a.length/4)})()");
check('print side differs from screen side', diff > 0.5, 'mean diff ' + diff.toFixed(2));
// view modes
await ev("document.querySelector('#view [data-v=print]').click()");
check('In print mode hides handle', await ev("document.querySelector('#sheet').dataset.mode==='print' && getComputedStyle(document.querySelector('#handle')).display==='none'"));
await ev("document.querySelector('#view [data-v=compare]').click()");
// coated standard: FOGRA39 by default, FOGRA51 from Print options, and back
check('coated starts on FOGRA39', (await ev("document.querySelector('#paperNote').textContent")) === 'FOGRA39');
check('no paper hint on coated', await ev("document.querySelector('#paperHint').hidden"));
await ev("document.querySelector('#fogra51').click()");
check('FOGRA51 reconverts', /ready|working/.test(await statuses()));
check('converted on FOGRA51', (await waitAll()) === 'done,done' && (await ev("document.querySelector('#paperNote').textContent")) === 'FOGRA51' && (await ev("document.querySelector('#paper [data-v=coated]').getAttribute('aria-pressed')")) === 'true');
await ev("document.querySelector('#fogra51').click()");
check('back on FOGRA39', (await waitAll()) === 'done,done' && (await ev("document.querySelector('#paperNote').textContent")) === 'FOGRA39');
// paper switch: everything reconverts
await ev("document.querySelector('#paper [data-v=uncoated]').click()");
const mid = await statuses();
check('changing paper reconverts', /ready|working/.test(mid), mid);
check('reconverted on uncoated', (await waitAll()) === 'done,done' && (await ev("document.querySelector('#paperNote').textContent")).includes('FOGRA52'));
check('uncoated shows the plain paper hint', await ev("!document.querySelector('#paperHint').hidden && document.querySelector('#paperHint').offsetHeight > 0"));
// select the image, then remove it
await ev("document.querySelectorAll('#files .file')[1].click()");
await sleep(800);
check('only the selected row shows its own download', await ev("(()=>{const g=[...document.querySelectorAll('#files .file .g')];return g.length===2 && g.filter(b=>b.offsetWidth).length===1 && !!document.querySelector('#files .file[aria-selected=true] .g').offsetWidth && document.querySelector('#files .file[aria-selected=true] .g').getAttribute('aria-label')==='Download only vivid CMYK.jpg'})()"), await ev("[...document.querySelectorAll('#files .file .g')].map(b=>b.getAttribute('aria-label')+':'+b.offsetWidth).join(' | ')"));
{
  const one = await ev(`(async()=>{let name;const c=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){name=this.download};document.querySelector('#files .file[aria-selected=true] .g').click();await new Promise(r=>setTimeout(r,300));HTMLAnchorElement.prototype.click=c;return name+' | selected still: '+document.querySelector('#files .file[aria-selected=true] .n').title})()`);
  check('the row download saves just that file', one === 'vivid CMYK.jpg | selected still: vivid.png', one);
}
check('zip with one image offers TIFF for that image', await ev("!document.querySelector('#fmtSwap').hidden && document.querySelector('#fmtSwap').textContent === 'Save the image as TIFF instead'"), await ev("document.querySelector('#fmtSwap').textContent"));
await ev("document.querySelectorAll('#files .file')[0].click()"); await sleep(500);
check('font warning names the missing font', (await ev("document.querySelector('#status').textContent")) === 'Font “Helvetica” isn’t in this PDF. Export again with fonts embedded.', await ev("document.querySelector('#status').textContent"));
await ev("document.querySelectorAll('#files .file')[1].click()"); await sleep(500);
check('ready message counts the files', (await ev("document.querySelector('#status').textContent")) === 'All 2 files are ready to download.', await ev("document.querySelector('#status').textContent"));
await ev("document.querySelectorAll('#files .file')[1].querySelector('.x').click()");
await sleep(800);
check('remove leaves one file, selects the PDF', (await statuses()) === 'done' && (await ev("document.querySelector('#dlLabel').textContent")) === 'Download CMYK PDF');
check('images section hides again', await ev("document.querySelector('#imgSec').hidden"));
check('undo toast appears', await ev("!document.querySelector('#toast').hidden && document.querySelector('#toastText').textContent.startsWith('Removed')"));
await ev("document.querySelector('#undo').click()"); await sleep(600);
check('undo brings the file back', (await waitAll()) === 'done,done', await statuses());
// with only an image left, it saves as JPG and a link under the download button switches it to TIFF and back
await ev("document.querySelectorAll('#files .file')[0].querySelector('.x').click()"); await sleep(600);
check('image alone saves as JPG and offers TIFF', await ev("!document.querySelector('#fmtSwap').hidden && document.querySelector('#fmtSwap').textContent === 'Save as TIFF instead' && document.querySelector('#dlLabel').textContent === 'Download CMYK JPG'"), await ev("document.querySelector('#fmtSwap').textContent"));
await ev("document.querySelector('#fmtSwap').click()");
check('the link reconverts the image as TIFF', (await waitAll()) === 'done' && (await ev("document.querySelector('#dlLabel').textContent")) === 'Download CMYK TIFF' && (await ev("document.querySelector('#fmtSwap').textContent")) === 'Save as JPG instead', await ev("document.querySelector('#dlLabel').textContent"));
await ev("document.querySelector('#fmtSwap').click()"); await waitAll();
check('and back to JPG', (await ev("document.querySelector('#dlLabel').textContent")) === 'Download CMYK JPG');
await ev("document.querySelectorAll('#files .file')[1]?.querySelector('.x').click()"); await sleep(400);
await ev("document.querySelector('#files .file .x').click()"); await sleep(500);
check('removing the last file returns to empty state', await ev("!document.querySelector('#drop').hidden && document.querySelector('#title').textContent.startsWith('Make it')"));
await ev("document.querySelector('#undo').click()");
check('paper control returns in preview', await ev("document.querySelector('.insp #paper').offsetWidth > 0"));
check('undo restores the previous paper choice', (await waitAll()) === 'done' && await ev("document.querySelector('.insp #paperNote').textContent.includes('FOGRA52')"));
await ev("document.querySelector('#files .file .x').click()");
await ev("document.dispatchEvent(new DragEvent('drop', {dataTransfer: (()=>{const d = new DataTransfer(); d.items.add(new File([], 'empty.pdf')); return d})()}))");
await sleep(200);
check('unreadable file gets an error', (await statuses()) === 'error');
await ev("document.querySelector('#files .file .x').click()");
check('removing an invalid file restores the picker', await ev("document.querySelector('#drop').offsetWidth > 0"));
// phone: a tap or a vertical swipe on the sheet must not move the split, and the page must scroll
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await send('Page.reload'); for (let i = 0; i < 80 && (await ev('document.documentElement.dataset.engine')) !== 'ready'; i++) await sleep(250);
{ const d2 = await send('DOM.getDocument'); const q2 = await send('DOM.querySelector', { nodeId: d2.result.root.nodeId, selector: '#pick' });
  await send('DOM.setFileInputFiles', { nodeId: q2.result.nodeId, files: [pdf] }); await waitAll(); await sleep(600);
  const [l, t2, w2, h2] = await ev("(()=>{const b=document.querySelector('#sheet').getBoundingClientRect();return [b.left,b.top,b.width,b.height]})()");
  const x = l + w2 * 0.2, y = t2 + h2 * 0.6;
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(200);
  check('phone: tapping the sheet leaves the split alone', (await ev("document.querySelector('#sheet').style.getPropertyValue('--split')")) === '50%');
  await ev('scrollTo(0,0)'); await sleep(300);
  const [sx, sy] = await ev("(()=>{const b=document.querySelector('#sheet').getBoundingClientRect();return [Math.round(b.left+b.width*0.2),Math.round(b.top+b.height*0.5)]})()");
  await send('Input.synthesizeScrollGesture', { x: sx, y: sy, yDistance: -300, gestureSourceType: 'touch', speed: 800 }); await sleep(400);
  check('phone: swiping on the sheet scrolls the page', (await ev('scrollY')) >= Math.min(100, (await ev('document.documentElement.scrollHeight - innerHeight')) - 2) && (await ev('scrollY')) > 0 && (await ev("document.querySelector('#sheet').style.getPropertyValue('--split')")) === '50%', 'scrollY ' + (await ev('scrollY')) + ' of ' + (await ev('document.documentElement.scrollHeight - innerHeight')));
  // Fitts: Download pinned to the bottom edge, big, and nothing hidden under it
  const bar = await ev("(()=>{const b=document.querySelector('#dl').getBoundingClientRect(),f=document.querySelector('.foot');return {top:b.top,bottom:b.bottom,h:b.height,w:b.width,pos:getComputedStyle(f).position,vh:innerHeight}})()");
  check('phone: Download is pinned in the thumb zone', bar.pos === 'fixed' && bar.bottom <= bar.vh && bar.vh - bar.bottom <= 32 && bar.h >= 56 && bar.w >= 300, JSON.stringify(bar));
  await ev("scrollTo(0, document.documentElement.scrollHeight)"); await sleep(300);
  const clear = await ev("(()=>{const els=[...document.querySelectorAll('.insp .note,.insp .changes li,#chNote,#paperNote')].filter(e=>e.offsetParent);const last=els.sort((a,b)=>b.getBoundingClientRect().bottom-a.getBoundingClientRect().bottom)[0];const panel=document.querySelector('.insp').getBoundingClientRect();return {last:Math.round(last.getBoundingClientRect().bottom),panel:Math.round(panel.bottom),barTop:Math.round(document.querySelector('.foot').getBoundingClientRect().top)}})()");
  check('phone: end of the panel is not hidden under the bar', clear.panel <= clear.barTop, JSON.stringify(clear));
  await ev("scrollTo(0,0)"); await sleep(300);
}
{ // phone: no bar in the empty state; toast sits above the bar
  await ev("document.querySelector('#files .file .x').click()"); await sleep(400);
  check('phone: no bottom bar in the empty state', await ev("getComputedStyle(document.querySelector('.foot')).display==='none'"));
  await ev("document.querySelector('#undo').click()"); await sleep(400);
  await ev("document.querySelector('#files .file .x').click()"); await sleep(100);
  await ev("document.querySelector('#undo').click()"); await sleep(400);
  await ev("document.querySelector('#files .file .x').click()"); await sleep(50);
  await send('DOM.getDocument');
}
// Reduced motion should skip both the workspace snapshot and the proof animations.
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
const picker = await send('DOM.querySelector', { nodeId: (await send('DOM.getDocument')).result.root.nodeId, selector: '#pick' });
await send('DOM.setFileInputFiles', { nodeId: picker.result.nodeId, files: [png] });
for (let i = 0; i < 100 && await ev("document.querySelector('#sheet').hidden"); i++) await sleep(50);
check('reduced motion opens the proof without animations', await ev("!document.querySelector('#sheet').hidden && !document.getAnimations().length"));
check('no script errors', errors.length === 0, errors.join(' | ').slice(0, 300));
console.log(fails ? `INTERACT FAIL (${fails})` : 'INTERACT PASS');
chrome.kill(); setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} process.exit(fails ? 1 : 0); }, 800);
