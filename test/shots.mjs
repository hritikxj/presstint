// Screenshots of the built page at several device sizes, light and dark, with a file loaded (offline, file://).
// Usage: node test/shots.mjs <file> [outdir]
import { spawn } from 'child_process'; import path from 'path'; import fs from 'fs'; import os from 'os';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const input = path.resolve(process.argv[2]); const out = path.resolve(process.argv[3] || 'test/out/shots'); fs.mkdirSync(out, { recursive: true });
const SIZES = [['desktop', 1440, 900, 1, false], ['laptop', 1280, 800, 1, false], ['tablet-landscape', 1180, 820, 1, true], ['tablet', 820, 1180, 1, true], ['phone', 390, 844, 3, true], ['phone-small', 360, 740, 2, true]];
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cmyk-shots-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res) => { let b = ''; chrome.stderr.on('data', (d) => { b += d; const m = b.match(/ws:\/\/[^\s]+/); if (m) res(m[0]); }); });
const port = new URL(wsUrl).port;
const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const w = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && w.has(m.id)) { w.get(m.id)(m); w.delete(m.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; w.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
for (const scheme of ['light', 'dark']) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  for (const [name, W, H, dpr, mobile] of SIZES) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: dpr, mobile });
    await send('Page.navigate', { url: 'file://' + path.resolve('index.html') });
    for (let i = 0; i < 60 && (await ev('document.documentElement.dataset.engine')) !== 'ready'; i++) await sleep(250);
    if (scheme === 'light' && (name === 'desktop' || name === 'phone')) { const s = await send('Page.captureScreenshot'); fs.writeFileSync(path.join(out, `empty-${scheme}-${name}.png`), Buffer.from(s.result.data, 'base64')); }
    const doc = await send('DOM.getDocument'); const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#pick' });
    await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [input] });
    for (let i = 0; i < 240 && (await ev("document.querySelector('#files .file')?.dataset.status")) !== 'done'; i++) await sleep(250);
    await sleep(700);
    const s = await send('Page.captureScreenshot'); fs.writeFileSync(path.join(out, `${scheme}-${name}.png`), Buffer.from(s.result.data, 'base64'));
    if (mobile) { // full page for stacked layouts
      const h = await ev('document.documentElement.scrollHeight');
      await send('Emulation.setDeviceMetricsOverride', { width: W, height: Math.min(h, 4000), deviceScaleFactor: 1, mobile });
      await sleep(400); const f = await send('Page.captureScreenshot'); fs.writeFileSync(path.join(out, `${scheme}-${name}-full.png`), Buffer.from(f.result.data, 'base64'));
    }
    const over = await ev("[...document.querySelectorAll('body *')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.right>innerWidth+1&&getComputedStyle(e).position!=='fixed'}).map(e=>e.id||e.className).slice(0,5)");
    console.log(scheme, name, 'overflowing:', JSON.stringify(over));
  }
}
chrome.kill(); setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} process.exit(0); }, 800);
