// The built app in Firefox and Safari (Chrome has test/e2e.mjs and test/interact.mjs): convert a PDF on both
// papers, a PNG to TIFF and JPG, and a PDF/X-1a copy, from a local server and with nothing loaded from the network.
// Each downloaded file is checked in Node (CMYK, no RGB left) and compared with the colours Chrome's engine makes.
//   node test/browsers.mjs firefox|safari <file.pdf> <file.png>
// Firefox: driven over WebDriver BiDi, with a throwaway profile. Safari: through safaridriver, which needs
// "Allow remote automation" turned on once (safaridriver --enable, asks for an administrator password).
import C from './node-env.mjs'; import fs from 'fs'; import os from 'os'; import path from 'path'; import http from 'http';
import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [browser, pdfFile, pngFile] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0; const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail++; };

// serve dist/ on a random local port
const page = fs.readFileSync(path.join(root, 'dist/index.html'));
const server = http.createServer((q, s) => { s.writeHead(q.url === '/' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); s.end(q.url === '/' ? page : ''); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
// FILE=1 opens dist/index.html as a local file instead, the way the page works offline
const url = process.env.FILE ? 'file://' + path.join(root, 'dist/index.html') : `http://127.0.0.1:${server.address().port}/`;

// ---- drivers: each gives run(js) -> value (js is an async function body) and quit() ----
async function firefox() {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'presstint-ff-'));
  const ff = spawn('/Applications/Firefox.app/Contents/MacOS/firefox', ['--headless', '--remote-debugging-port=0', '--profile', prof, '--no-remote'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((res, rej) => { let b = ''; ff.stderr.on('data', (d) => { b += d; const m = b.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/); if (m) res(m[1]); }); setTimeout(() => rej(new Error('Firefox did not start')), 30000); });
  const sock = new WebSocket(ws + '/session'); await new Promise((r) => (sock.onopen = r));
  let id = 0; const wait = new Map(), events = [];
  sock.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.type === 'event') events.push(m); };
  const send = (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, (m) => (m.type === 'error' ? j(new Error(method + ': ' + m.message)) : r(m.result))); sock.send(JSON.stringify({ id: i, method, params })); });
  await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded', 'network.beforeRequestSent'] });
  const ctx = (await send('browsingContext.getTree', {})).contexts[0].context;
  await send('browsingContext.navigate', { context: ctx, url, wait: 'complete' });
  return {
    run: async (js) => { const r = await send('script.evaluate', { target: { context: ctx }, expression: `(async () => JSON.stringify(await (async () => { ${js} })()))()`, awaitPromise: true });
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text); return r.result.value === undefined ? undefined : JSON.parse(r.result.value); },
    errors: () => events.filter((e) => e.method === 'log.entryAdded' && e.params.level === 'error').map((e) => e.params.text),
    shot: async (file) => { await send('browsingContext.setViewport', { context: ctx, viewport: { width: 1440, height: 900 } }); await sleep(800);
      fs.writeFileSync(file, Buffer.from((await send('browsingContext.captureScreenshot', { context: ctx })).data, 'base64')); },
    requests: () => events.filter((e) => e.method === 'network.beforeRequestSent').map((e) => e.params.request.url),
    quit: async () => { try { await send('session.end'); } catch {} ff.kill(); fs.rmSync(prof, { recursive: true, force: true }); },
  };
}
async function safari() {
  const port = 4444 + Math.floor(Math.random() * 500), drv = spawn('safaridriver', ['-p', String(port)], { stdio: 'ignore' });
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value && j.value.error) throw new Error(j.value.error + ': ' + j.value.message); return j.value; };
  let sess; for (let t = 0; t < 40 && !sess; t++) { try { sess = (await call('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })).sessionId; } catch (e) { if (/remote automation/i.test(e.message)) throw e; await sleep(250); } }
  if (!sess) throw new Error('safaridriver did not start');
  await call('POST', `/session/${sess}/url`, { url });
  await call('POST', `/session/${sess}/execute/sync`, { script: "window.__errors = []; addEventListener('error', (e) => __errors.push(String(e.message))); addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason))); return 1;", args: [] });
  return {
    run: async (js) => call('POST', `/session/${sess}/execute/async`, { script: `const done = arguments[arguments.length - 1]; (async () => { ${js} })().then(done, (e) => done({ __error: String(e && e.message || e) }));`, args: [] })
      .then((v) => { if (v && v.__error) throw new Error(v.__error); return v; }),
    errors: () => [], requests: () => [],
    shot: async (file) => { await call('POST', `/session/${sess}/window/rect`, { width: 1440, height: 900 }); await sleep(800); fs.writeFileSync(file, Buffer.from(await call('GET', `/session/${sess}/screenshot`), 'base64')); },
    quit: async () => { try { await call('DELETE', `/session/${sess}`); } catch {} drv.kill(); },
  };
}

// ---- the same steps in either browser ----
let b;
try { b = browser === 'safari' ? await safari() : await firefox(); }
catch (e) { console.log('FAIL ' + browser + ': ' + (/remote automation/i.test(e.message) ? 'turn on Safari > Settings > Advanced > "Show features for web developers", then Developer > "Allow remote automation"' : e.message)); server.close(); process.exit(1); }
const b64 = (f) => fs.readFileSync(f).toString('base64');
const helpers = `
  const $ = (s) => document.querySelector(s), wait = async (f, ms = 180000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 200)); } };
  const status = () => $('#files .file')?.dataset.status;
  async function add(name, type, data) {
    const bin = atob(data), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const dt = new DataTransfer(); dt.items.add(new File([u], name, { type })); const pick = $('#pick'); pick.files = dt.files; pick.dispatchEvent(new Event('change', { bubbles: true }));
  }
  async function download() {   // capture the file the Download button makes, without touching the disk
    // (no real download: headless Firefox marks the page hidden after one, which pauses drawing)
    let blob, name; const orig = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (x) => { blob = x; return orig.call(URL, x); };
    HTMLAnchorElement.prototype.click = function () { if (this.download) name = this.download; else click.call(this); };
    try { $('#dl').click(); await wait(() => blob && name, 20000); } finally { URL.createObjectURL = orig; HTMLAnchorElement.prototype.click = click; }
    const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function clear() { for (const x of document.querySelectorAll('#files .file .x')) x.click(); await wait(() => !document.querySelector('#files .file'), 10000); }`;
const outDir = path.join(root, 'test/out/browsers', browser); fs.mkdirSync(outDir, { recursive: true });
try {
  const engine = await b.run(`for (let i = 0; i < 300 && document.documentElement.dataset.engine !== 'ready' && !String(document.documentElement.dataset.engine || '').startsWith('failed'); i++) await new Promise((r) => setTimeout(r, 100)); return document.documentElement.dataset.engine || 'none';`);
  check(engine === 'ready', `${browser}: engine starts from a local server · ${engine}`);
  if (engine !== 'ready') throw new Error('engine did not start');
  const steps = [
    ['PDF on coated paper', pdfFile, 'application/pdf', ''],
    ['PDF on uncoated paper', pdfFile, 'application/pdf', `$('#paper [data-v=uncoated]').click(); await wait(() => status() === 'done' || status() === 'error'); await new Promise((r) => setTimeout(r, 600)); await wait(() => status() === 'done' || status() === 'error');`],
    ['PNG to CMYK JPG', pngFile, 'image/png', ''],
    ['PNG to CMYK TIFF', pngFile, 'image/png', `$('#imgfmt [data-v=tif]').click(); await new Promise((r) => setTimeout(r, 600)); await wait(() => status() === 'done' || status() === 'error');`],
    ['PDF/X-1a copy', pdfFile, 'application/pdf', `$('#pdfx').click(); await new Promise((r) => setTimeout(r, 600)); await wait(() => status() === 'done' || status() === 'error', 600000);`],
  ];
  for (const [label, file, type, extra] of steps) {
    const r = await b.run(`${helpers}
      await clear(); await add(${JSON.stringify(path.basename(file))}, ${JSON.stringify(type)}, ${JSON.stringify(b64(file))});
      await wait(() => status() === 'done' || status() === 'error');
      ${extra}
      const head = ($('#title')?.textContent || '') + ' · ' + ($('#files .m')?.textContent || '');
      if (status() !== 'done') return { status: status(), head, error: $('#status')?.textContent };
      return { status: status(), head, hint: !$('#paperHint').hidden, file: await download() };`);
    const ok = r.status === 'done';
    let detail = r.head;
    if (ok) {
      const bytes = Buffer.from(r.file, 'base64'), ext = label.includes('TIFF') ? 'tif' : label.includes('JPG') ? 'jpg' : 'pdf';
      const out = path.join(outDir, label.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.' + ext); fs.writeFileSync(out, bytes);
      if (ext === 'pdf') {
        const pdf = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false }), left = C.auditPdf(pdf).total;
        // same input in Node: the browser's colours must match the engine's (PDF/X pixels come from the browser's renderer)
        let same = '';
        if (!label.includes('PDF/X')) {
          const ref = await C.convertPdf(new Uint8Array(fs.readFileSync(file)), label.includes('uncoated') ? 'uncoated' : 'coated');
          const strip = (x) => Buffer.from(x).toString('latin1').replace(/\/(CreationDate|ModDate|ID)[^/>]*/g, '');
          same = strip(ref.bytes) === strip(bytes) ? ' · identical to the engine in Node' : ' · DIFFERS from the engine in Node';
          if (same.includes('DIFFERS')) fail++;
        }
        detail += ` · ${(bytes.length / 1e6).toFixed(1)} MB · RGB left ${left}` + same;
        if (left) fail++;
      } else detail += ` · ${(bytes.length / 1e6).toFixed(1)} MB · ` + (ext === 'tif' ? (bytes.readUInt16LE(2) === 42 ? 'valid TIFF' : 'NOT a TIFF') : (bytes[0] === 0xff && bytes[1] === 0xd8 ? 'valid JPG' : 'NOT a JPG'));
      if (label.includes('uncoated')) detail += r.hint ? ' · plain-paper hint shown' : ' · HINT MISSING';
    } else detail += ' · ' + (r.error || '');
    check(ok, `${browser}: ${label} · ${detail}`);
  }
  // two files: the main button saves one ZIP built in a worker (the worker's blob address is revoked straight away)
  {
    const r = await b.run(`${helpers}
      await clear(); await add(${JSON.stringify(path.basename(pdfFile))}, 'application/pdf', ${JSON.stringify(b64(pdfFile))});
      await add(${JSON.stringify(path.basename(pngFile))}, 'image/png', ${JSON.stringify(b64(pngFile))});
      await wait(() => { const st = [...document.querySelectorAll('#files .file')].map((x) => x.dataset.status); return st.length === 2 && st.every((x) => x === 'done' || x === 'error'); });
      await new Promise((r) => setTimeout(r, 500));
      const label = $('#dlLabel').textContent, saves = document.querySelectorAll('.file .save').length;
      let file = null, error = '';
      try { file = await download(); } catch (e) { error = e.message + ($('#zipError').hidden ? '' : ' · ' + $('#zipError').textContent); }
      return { label, saves, file, error };`);
    let names = [];
    if (r.file) {
      const zp = path.join(outDir, 'download-all.zip'); fs.writeFileSync(zp, Buffer.from(r.file, 'base64'));
      const { execFileSync } = await import('child_process');
      try { const [bad, list] = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps([z.testzip(), z.namelist()]))', zp]).toString()); names = bad === null ? list : []; } catch { names = []; }
    }
    check(names.length === 2 && r.saves === 2, `${browser}: two files download as one ZIP · ${r.label} · ${names.join(' | ') || r.error || 'not a valid zip'}`);
  }
  // the preview of the last file, a few seconds later: picture drawn, status text present
  const view = await b.run(`await new Promise((r) => setTimeout(r, 6000)); const sheet = document.querySelector('#sheet'), cvs = sheet ? [...sheet.querySelectorAll('canvas')] : [];
    return { status: document.querySelector('#status')?.textContent.trim(), sheetHidden: sheet?.hidden, canvases: cvs.map((c) => c.width + 'x' + c.height), msg: document.querySelector('.sheet-area')?.innerText.slice(0, 80) };`);
  check(view.canvases.length > 0 && !view.sheetHidden && !!view.status, `${browser}: preview drawn and status shown · ${JSON.stringify(view)}`);
  await b.shot(path.join(outDir, 'screen.png'));
  const external = b.requests().filter((u) => !/^(blob:|data:|about:)/.test(u) && !u.startsWith(url));
  check(external.length === 0, `${browser}: no requests to other servers (${external.length})`);
  const errs = [...b.errors(), ...((await b.run('return window.__errors || []')) || [])];
  check(errs.length === 0, `${browser}: no script errors ${errs.length ? JSON.stringify(errs.slice(0, 3)) : ''}`);
} catch (e) { check(false, `${browser}: ${e.message}`); }
await b.quit(); server.close();
console.log(fail ? `${browser.toUpperCase()} ${fail} FAILED` : `${browser.toUpperCase()} PASS`); process.exit(fail ? 1 : 0);
