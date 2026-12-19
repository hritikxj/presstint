// End-to-end test in real Chrome (DevTools protocol, no extra packages):
//  - opens the built page from file:// (or a given URL) with the network switched OFF
//  - adds a file (conversion starts by itself), waits for the result
//  - fails if the page attempts ANY request other than file:/blob:/data:
// Usage: node test/e2e.mjs <file-to-convert> [page-url]
import { spawn } from 'child_process'; import path from 'path'; import fs from 'fs'; import os from 'os';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const input = path.resolve(process.argv[2]);
const page = process.argv[3] || 'file://' + path.resolve('index.html');
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cmyk-e2e-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let buf = ''; chrome.stderr.on('data', (d) => { buf += d; const m = buf.match(/ws:\/\/[^\s]+/); if (m) res(m[0]); });
  setTimeout(() => rej(new Error('chrome did not start')), 15000);
});
const port = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiters = new Map(), events = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } else if (m.method) events.push(m); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiters.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Network.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('DOM.enable'); await send('Page.enable');
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });  // see worker requests too
const hosted = /^https?:/.test(page);
const offline = () => send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
if (!hosted) await offline();            // file://: offline from the start
await send('Page.navigate', { url: page });
let engine;
for (let t = 0; t < 60 && !engine; t++) { await sleep(500); engine = await evalJs('document.documentElement.dataset.engine'); }
console.log('engine:', engine || 'did not start');
if (hosted) await offline();             // hosted: the page itself loads, then the network goes away
let ok = engine === 'ready';
if (ok) {
  const doc = await send('DOM.getDocument');
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#pick' });
  if (process.env.PAPER) await evalJs(`document.querySelector('#paper [data-v="${process.env.PAPER}"]').click()`);
  await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [input] });
  let status = '';
  for (let t = 0; t < 240; t++) {
    await sleep(500);
    status = await evalJs("document.querySelector('#files .file')?.dataset.status || ''");
    if (status === 'done' || status === 'error') break;
  }
  if (process.env.PDFX && status === 'done') {   // PDF/X is chosen per file, once the file is in the list
    await evalJs("document.querySelector('#pdfx').click()");
    for (let t = 0; t < 1200; t++) {
      await sleep(500);
      status = await evalJs("document.querySelector('#files .file')?.dataset.status || ''");
      if (t > 2 && (status === 'done' || status === 'error')) break;
    }
  }
  const head = await evalJs("document.querySelector('#title').textContent + ' ' + document.querySelector('#status').textContent + ' | ' + document.querySelector('#files .m').textContent");
  const report = await evalJs("(document.querySelector('#chSec').hidden ? '' : document.querySelector('#chSec').innerText + ' | ') + document.querySelector('#report').innerText");
  console.log('status:', status, '·', head); console.log('report:', report.replace(/\n+/g, ' | ').slice(0, 400));
  ok = status === 'done';
  // click Download and capture the file the browser produced
  const dl = path.resolve('test/out/e2e-download'); fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl, { recursive: true });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl, eventsEnabled: true });
  await evalJs("document.querySelector('#dl').click()");
  let got = null;
  for (let t = 0; t < 120 && !got; t++) { await sleep(500); const f = fs.readdirSync(dl).filter((x) => !x.endsWith('.crdownload')); if (f.length) got = path.join(dl, f[0]); }
  console.log('downloaded:', got ? path.basename(got) + ' (' + fs.statSync(got).size + ' bytes)' : 'NOTHING');
  ok = ok && !!got;
}
const reqs = events.filter((e) => e.method === 'Network.requestWillBeSent').map((e) => e.params.request.url);
// Cloudflare Web Analytics (cookieless visit counts) is the only allowed outside traffic.
const analytics = /^https:\/\/(static\.)?cloudflareinsights\.com\//;
const external = reqs.filter((u) => !/^(file|blob|data):/.test(u) && u !== page && !analytics.test(u));
const consoleErrors = events.filter((e) => (e.method === 'Runtime.exceptionThrown') || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error')).map((e) => JSON.stringify(e.params).slice(0, 200));
console.log('requests seen:', reqs.length, '| external (must be 0):', external.length, external.slice(0, 5));
console.log('console errors:', consoleErrors.length, consoleErrors.slice(0, 3));
chrome.kill(); await sleep(800); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
const pass = ok && external.length === 0;
console.log(pass ? 'E2E PASS' : 'E2E FAIL'); process.exit(pass ? 0 : 1);
