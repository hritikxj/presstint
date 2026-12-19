// Interaction checks on the built page (offline, file://): two files, paper switch reconverts, compare slider
// (drag + keys), view modes, image-format section, remove. Usage: node test/interact.mjs <pdf> <png>
import { spawn, execFileSync } from 'child_process'; import crypto from 'crypto'; import path from 'path'; import fs from 'fs'; import os from 'os';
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
{ // ALREADY_CMYK=1 when the PDF passed in is already CMYK; otherwise the label must not appear
  const meta = await ev("document.querySelector('#files .file .m').textContent"), title = await ev("document.querySelector('#title').textContent");
  check(process.env.ALREADY_CMYK ? 'an already-CMYK PDF says so on its row' : 'a converted PDF is not called already CMYK', meta.includes('Already CMYK') === !!process.env.ALREADY_CMYK && title !== 'Already CMYK', meta + ' | ' + title);
}
check('mixed ZIP download', await ev("!document.querySelector('#zipLabel').hidden && !document.querySelector('#mixed').hidden && document.querySelectorAll('.file .save').length===2"));
{
  // the ZIP holds exactly the files the row buttons save, byte for byte
  const grab = `async (click, want) => { const got = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { got.push(b); return o.call(URL, b); }; const c = HTMLAnchorElement.prototype.click; let name; HTMLAnchorElement.prototype.click = function () { name = this.download; }; click(); for (let i = 0; i < 100 && !got.some(want); i++) await new Promise((r) => setTimeout(r, 100)); URL.createObjectURL = o; HTMLAnchorElement.prototype.click = c; const blob = got.find(want); if (!blob) return null; const b = new Uint8Array(await blob.arrayBuffer()); let t = ''; for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768)); return { name, type: blob.type, b64: btoa(t) }; }`;
  const z = await ev(`(${grab})(() => document.querySelector('#dl').click(), (b) => b.type === 'application/zip')`);
  const singles = [];
  for (const i of [0, 1]) singles.push(await ev(`(${grab})(() => document.querySelectorAll('.file .save')[${i}].click(), (b) => b.type !== 'application/zip')`));
  let ok = false, info = 'no zip';
  if (z && singles.every(Boolean)) {
    const zp = path.resolve('test/out/download-all.zip'); fs.mkdirSync(path.dirname(zp), { recursive: true }); fs.writeFileSync(zp, Buffer.from(z.b64, 'base64'));
    const listed = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json,hashlib; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps([z.testzip(), {n: hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()}]))', zp]).toString());
    const want = Object.fromEntries(singles.map((f) => [f.name.normalize(), crypto.createHash('sha256').update(Buffer.from(f.b64, 'base64')).digest('hex')]));
    const have = Object.fromEntries(Object.entries(listed[1]).map(([n, h]) => [n.normalize(), h]));
    ok = listed[0] === null && JSON.stringify(Object.entries(have).sort()) === JSON.stringify(Object.entries(want).sort());
    info = z.name + ' ' + Object.keys(have).join(' | ');
  }
  check('ZIP holds both files, identical to the single downloads', ok, info);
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
check('all files have thumbnails', await ev("document.querySelectorAll('.file .thumb canvas').length===2"));
check('selected file has a thumbnail', await ev("!!document.querySelector('.file[aria-selected=true] .thumb canvas')"));
// before/after canvases actually differ (print simulation)
const diff = await ev("(()=>{const a=document.querySelector('#before').getContext('2d').getImageData(0,0,300,300).data,b=document.querySelector('#after').getContext('2d').getImageData(0,0,300,300).data;let d=0;for(let i=0;i<a.length;i+=4)d+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);return d/(a.length/4)})()");
check('print side differs from screen side', diff > 0.5, 'mean diff ' + diff.toFixed(2));
// view modes
await ev("document.querySelector('#view [data-v=print]').click()");
check('In print mode hides handle', await ev("document.querySelector('#sheet').dataset.mode==='print' && getComputedStyle(document.querySelector('#handle')).display==='none'"));
await ev("document.querySelector('#view [data-v=compare]').click()");
// coated standard: FOGRA39 by default, FOGRA51 from Print settings, and back
await ev("document.querySelector('#options summary').click()");
await sleep(300);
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
await ev("document.querySelectorAll('#files .file')[0].click()"); await sleep(500);
if (process.env.FONT_WARNING) check('font warning names the missing font', (await ev("document.querySelector('#status').textContent")) === 'Font “Helvetica” isn’t in this PDF. Export again with fonts embedded.', await ev("document.querySelector('#status').textContent"));
await ev("document.querySelectorAll('#files .file')[1].click()"); await sleep(500);
check('selecting the image retains batch download', (await ev("document.querySelector('#dlLabel').textContent")) === 'Download all 2 files', await ev("document.querySelector('#dlLabel').textContent"));
await ev("document.querySelectorAll('#files .file')[1].querySelector('.x').click()");
await sleep(800);
check('remove leaves one file, selects the PDF', (await statuses()) === 'done' && (await ev("document.querySelector('#dlLabel').textContent")) === 'Download CMYK PDF');
if (process.env.ALREADY_CMYK) check('alone, the heading says Already CMYK', (await ev("document.querySelector('#title').textContent + ' | ' + document.querySelector('#status').textContent")) === 'Already CMYK | Nothing needed converting. The colours are unchanged.', await ev("document.querySelector('#title').textContent + ' | ' + document.querySelector('#status').textContent"));
check('images section hides again', await ev("document.querySelector('#imgSec').hidden"));
check('undo toast appears', await ev("!document.querySelector('#toast').hidden && document.querySelector('#toastText').textContent.startsWith('Removed')"));
await ev("document.querySelector('#undo').click()"); await sleep(600);
check('undo brings the file back', (await waitAll()) === 'done,done', await statuses());
await ev("document.querySelectorAll('#files .file')[1].querySelector('.x').click()"); await sleep(400);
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
  check('phone: swiping on the sheet scrolls the page', (await ev('scrollY')) > 100 && (await ev("document.querySelector('#sheet').style.getPropertyValue('--split')")) === '50%', 'scrollY ' + (await ev('scrollY')));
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
await sleep(300);   // let the page see the setting before a file arrives
const picker = await send('DOM.querySelector', { nodeId: (await send('DOM.getDocument')).result.root.nodeId, selector: '#pick' });
await send('DOM.setFileInputFiles', { nodeId: picker.result.nodeId, files: [png] });
for (let i = 0; i < 100 && await ev("document.querySelector('#sheet').hidden"); i++) await sleep(50);
{
  const moving = await ev("document.getAnimations().map(a => (a.animationName || a.transitionProperty || a.constructor.name) + ' on ' + (a.effect?.pseudoElement || '') + (a.effect?.target?.id ? '#' + a.effect.target.id : a.effect?.target?.className || a.effect?.target?.tagName)).join('; ')");
  check('reduced motion opens the proof without animations', await ev("!document.querySelector('#sheet').hidden") && !moving, moving);
}
{ // a JPG that is already CMYK: a calm notice, not a failure
  const { default: C } = await import('./node-env.mjs');
  const jp = path.resolve('test/out/already-cmyk.jpg'); fs.mkdirSync(path.dirname(jp), { recursive: true });
  fs.writeFileSync(jp, C.jpeg.encodeCmyk(new Uint8Array(16 * 16 * 4).fill(120), 16, 16, 90));
  const before = await ev("document.querySelectorAll('#files .file').length");
  const pk = await send('DOM.querySelector', { nodeId: (await send('DOM.getDocument')).result.root.nodeId, selector: '#pick' });
  await send('DOM.setFileInputFiles', { nodeId: pk.result.nodeId, files: [jp] });
  for (let i = 0; i < 100 && (await ev("[...document.querySelectorAll('#files .file')].at(-1)?.dataset.status")) !== 'error'; i++) await sleep(100);
  await ev("[...document.querySelectorAll('#files .file')].at(-1).click()"); await sleep(500);
  const got = await ev("JSON.stringify({ n: document.querySelectorAll('#files .file').length, row: [...document.querySelectorAll('#files .file')].at(-1).querySelector('.m').textContent, red: [...document.querySelectorAll('#files .file')].at(-1).querySelector('.m').classList.contains('bad'), title: document.querySelector('#title').textContent, cls: document.querySelector('#status').className })");
  const g = JSON.parse(got);
  check('a CMYK JPG gets a calm Already CMYK notice', g.n === before + 1 && g.row === 'Already CMYK' && !g.red && g.title === 'Already CMYK' && /\bok\b/.test(g.cls), got);
}
check('tab and home-screen icons are embedded and load', await ev("(async()=>{const l=[...document.querySelectorAll('link[rel=icon],link[rel=apple-touch-icon]')];const ok=await Promise.all(l.map(x=>new Promise(r=>{const i=new Image();i.onload=()=>r(i.naturalWidth>0);i.onerror=()=>r(false);i.src=x.href})));return l.length===4&&ok.every(Boolean)&&l.every(x=>x.href.startsWith('data:image/png'))})()"));
check('no script errors', errors.length === 0, errors.join(' | ').slice(0, 300));
console.log(fails ? `INTERACT FAIL (${fails})` : 'INTERACT PASS');
chrome.kill(); setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} process.exit(fails ? 1 : 0); }, 800);
