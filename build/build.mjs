// Bundles the tool into ONE self-contained HTML file (dist/index.html, copied to ./index.html).
// Libraries and engine scripts are embedded as <script type="text/plain"> and loaded from blob: URLs at
// runtime, so the page needs no server, no network and works from file://.
// Run: node build/build.mjs
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { createHash } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const libs = {
  pdflib: 'node_modules/pdf-lib/dist/pdf-lib.min.js',   // UMD (classic worker uses importScripts)
  pdfjs: 'node_modules/pdfjs-dist/build/pdf.min.mjs',
  pdfjsworker: 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
  jpegdec: 'node_modules/pdfjs-dist/image_decoders/pdf.image_decoders.min.mjs',
  color: 'src/color.js', 'luts-coated': 'src/luts/coated.js', 'luts-coated51': 'src/luts/coated51.js', 'luts-uncoated': 'src/luts/uncoated.js',
  content: 'src/pdf/content.js', streams: 'src/pdf/streams.js', jpeg: 'src/jpeg.js', convert: 'src/pdf/convert.js', image: 'src/image.js',
  lcms: 'src/vendor/lcms/lcms.min.js', profile: 'src/profile.js', flat: 'src/pdf/flat.js', worker: 'src/worker.js', preflight: 'src/preflight.js',
};
// make arbitrary JS safe inside a <script type="text/plain"> element (restored in app.js)
const escape = (s) => {
  if (s.includes('<\\/script') || s.includes('<\\!--')) throw new Error('source already contains an escape sequence');
  return s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
};
let tags = '';
for (const [id, file] of Object.entries(libs)) tags += `<script type="text/plain" id="lib-${id}">${escape(read(file))}</script>\n`;
for (const name of ['lcms','openjpeg','jbig2']) {
  const dir = name === 'lcms' ? 'src/vendor/lcms' : 'node_modules/pdfjs-dist/wasm';
  const data = fs.readFileSync(path.join(root,dir,name+'.wasm'));
  tags += `<script type="text/plain" id="lib-${name}.wasm">${data.toString('base64')}</script>
`;
}
const notices = ['src/vendor/lcms/LICENSE.md','src/vendor/lcms/LICENSE-lcms.txt',
  ...['JBIG2','OPENJPEG','PDFJS_JBIG2','PDFJS_OPENJPEG'].map(id=>'node_modules/pdfjs-dist/wasm/LICENSE_'+id)];
tags += '<script type="text/plain" id="component-licenses">'+escape(notices.map(read).join('\n'))+'</script>\n';
// This project's own output profiles, each paired with the lookup table generated from it.
for (const id of ['coated', 'coated51', 'uncoated']) {
  const data = fs.readFileSync(path.join(root, 'src/profiles', id + '.icc'));
  if (!read(`src/luts/${id}.js`).includes(createHash('sha256').update(data).digest('hex')))
    throw Error(`src/luts/${id}.js does not match src/profiles/${id}.icc. Run npm run profiles.`);
  tags += `<script type="text/plain" id="icc-${id}">${data.toString('base64')}</script>\n`;
}
let html = read('src/ui/index.html');
// Icons travel inside the page as data: addresses, so the single file still needs nothing from the network.
const iconData = (file) => 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'src/ui/icons', file)).toString('base64');
html = html.replace('<!--ICONS-->', () => [16, 32, 48].map((n) => `<link rel="icon" type="image/png" sizes="${n}x${n}" href="${iconData(`icon-${n}.png`)}">`).join('\n') +
  `\n<link rel="apple-touch-icon" href="${iconData('icon-180.png')}">`);
// Keep the self-contained support card separate from the converter and its worker.
html = html.replace('/*SUPPORT_CSS*/', () => read('src/ui/support.css'))
  .replace('<!--SUPPORT_DIALOG-->', () => read('src/ui/support.html'))
  .replace('/*SUPPORT_JS*/', () => read('src/ui/support.js'));
// page script = shared engine start-up and report wording + the page's own logic, in one inline module
const script = (file) => {
  const js = read('src/ui/engine.js') + '\n' + read('src/ui/report.js') + '\n' + read('src/ui/zip.js') + '\n' + read(file);
  if (/<\/script/i.test(js)) throw new Error(file + ' must not contain a closing script tag');
  return js;
};
html = html.replace('<!--LIBS-->', () => tags).replace('/*APP*/', () => script('src/ui/app.js'));
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/index.html'), html);
fs.copyFileSync(path.join(root, 'dist/index.html'), path.join(root, 'index.html'));
console.log('dist/index.html', (html.length / 1e6).toFixed(2), 'MB');

// Small page for addresses that don't exist. Without it, Pages answers every unknown address (bots probing
// /.env, /info.php…) with the whole multi-MB app. Deploy it next to index.html.
const notFound = read('src/ui/404.html')
  .replace('<!--ICON-->', () => `<link rel="icon" type="image/png" sizes="32x32" href="${iconData('icon-32.png')}">`)
  .replace('<!--LOGO-->', () => `<img src="data:image/svg+xml;base64,${fs.readFileSync(path.join(root, 'docs/icon.svg')).toString('base64')}" alt="Presstint">`);
fs.writeFileSync(path.join(root, 'dist/404.html'), notFound);
console.log('dist/404.html', (notFound.length / 1e3).toFixed(1), 'KB');

// Figma plugin: its own compact interface (figma-plugin/ui/) on the same engine, libraries and profiles.
// Figma loads figma-plugin/manifest.json, which points at figma-plugin/code.js and this file.
if (fs.existsSync(path.join(root, 'figma-plugin/ui/index.html'))) {
const plugin = read('figma-plugin/ui/index.html')
  .replace('/*UI_CSS*/', () => read('figma-plugin/ui/ui.css'))
  .replace('<!--LIBS-->', () => tags)
  .replace('/*APP*/', () => script('figma-plugin/ui/app.js'));
fs.mkdirSync(path.join(root, 'figma-plugin/dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'figma-plugin/dist/ui.html'), plugin);
console.log('figma-plugin/dist/ui.html', (plugin.length / 1e6).toFixed(2), 'MB');
}
