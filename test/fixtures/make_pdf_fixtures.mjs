// Small PDFs, one per kind of colour content that design apps export, for test/coverage.test.mjs.
// Usage: node test/fixtures/make_pdf_fixtures.mjs [outdir]      (default test/out/fx2)
import fs from 'fs'; import path from 'path'; import { createRequire } from 'module'; import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url), here = path.dirname(fileURLToPath(import.meta.url));
const { PDFDocument, PDFName, PDFHexString } = require('pdf-lib');
const out = path.resolve(process.argv[2] || path.join(here, '..', 'out', 'fx2')); fs.mkdirSync(out, { recursive: true });
const srgb = fs.readFileSync(path.join(here, 'srgb.icc'));

// a fixture draws into a 200 x 200 pt page; `build(ctx, res)` returns the content stream text
async function make(name, build) {
  const doc = await PDFDocument.create(), page = doc.addPage([200, 200]), ctx = doc.context, res = {};
  const content = build(ctx, res, doc, page);
  page.node.set(PDFName.of('Resources'), ctx.obj(res));
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(content)));
  fs.writeFileSync(path.join(out, name + '.pdf'), await doc.save({ useObjectStreams: false }));
}
const icc = (ctx) => ctx.register(ctx.flateStream(srgb, { N: 3 }));
const bytes = (...a) => new Uint8Array(a.flat(3));
const u16 = (v) => [(v >> 8) & 255, v & 255];
const ps = (ctx, code, dom, range) => ctx.register(ctx.flateStream(code, { FunctionType: 4, Domain: dom, Range: range }));
const fn2 = (ctx, c0, c1) => ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: c0, C1: c1, N: 1 });
const axial = (ctx, cs, fn, extra = {}) => ctx.obj({ ShadingType: 2, ColorSpace: cs, Coords: [0, 0, 200, 0], Function: fn, Extend: [true, true], ...extra });

await make('fn2-axial', (ctx, r) => { r.Shading = { S: axial(ctx, 'DeviceRGB', fn2(ctx, [0.1, 0.3, 0.9], [0.9, 0.2, 0.3])) }; return '/S sh'; });
await make('fn3-stitched', (ctx, r) => {
  r.Shading = { S: axial(ctx, 'DeviceRGB', ctx.obj({ FunctionType: 3, Domain: [0, 1], Bounds: [0.5], Encode: [0, 1, 0, 1],
    Functions: [fn2(ctx, [0, 0.4, 1], [1, 1, 1]), fn2(ctx, [1, 1, 1], [1, 0.2, 0])] })) }; return '/S sh'; });
await make('fn0-sampled-8bit', (ctx, r) => {
  const f = ctx.register(ctx.flateStream(bytes(20, 80, 230, 230, 60, 90), { FunctionType: 0, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1], Size: [2], BitsPerSample: 8 }));
  r.Shading = { S: axial(ctx, 'DeviceRGB', f) }; return '/S sh'; });
await make('fn0-sampled-16bit', (ctx, r) => {
  const f = ctx.register(ctx.flateStream(bytes(u16(5000), u16(20000), u16(60000), u16(60000), u16(15000), u16(22000)),
    { FunctionType: 0, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1], Size: [2], BitsPerSample: 16 }));
  r.Shading = { S: axial(ctx, 'DeviceRGB', f) }; return '/S sh'; });
// Figma: PostScript calculator function, ICC-based sRGB, shading and pattern written as direct objects
await make('fn4-figma-pattern', (ctx, r) => {
  const f = ps(ctx, '{ dup 0.8 mul 0.1 add exch dup -0.5 mul 0.6 add exch -0.6 mul 0.9 add }', [0, 1], [0, 1, 0, 1, 0, 1]);
  r.Pattern = { P1: ctx.obj({ PatternType: 2, Shading: axial(ctx, ctx.obj([PDFName.of('ICCBased'), icc(ctx)]), f), Matrix: [1, 0, 0, 1, 0, 0] }) };
  return '/Pattern cs /P1 scn 0 0 200 200 re f'; });
await make('fn4-radial-ifelse', (ctx, r) => {
  const f = ps(ctx, '{ dup 0.5 lt { 2 mul dup 1 exch sub 0.2 } { 0.5 sub 2 mul 1 exch dup 0.4 mul } ifelse }', [0, 1], [0, 1, 0, 1, 0, 1]);
  r.Shading = { S: ctx.obj({ ShadingType: 3, ColorSpace: 'DeviceRGB', Coords: [100, 100, 0, 100, 100, 100], Function: f, Extend: [true, true] }) };
  return '/S sh'; });
await make('shading1-function-based', (ctx, r) => {
  const f = ps(ctx, '{ 2 copy add 0.5 mul 3 1 roll }', [0, 1, 0, 1], [0, 1, 0, 1, 0, 1]);
  r.Shading = { S: ctx.obj({ ShadingType: 1, ColorSpace: 'DeviceRGB', Domain: [0, 1, 0, 1], Matrix: [200, 0, 0, 200, 0, 0], Function: f }) };
  return '/S sh'; });
// mesh gradients: colours stored per vertex in the stream
const meshDec = [0, 200, 0, 200, 0, 1, 0, 1, 0, 1];
await make('mesh4-triangles', (ctx, r) => {
  const v = (f, x, y, c) => [f, ...u16(x), ...u16(y), ...c];
  const data = bytes(v(0, 0, 0, [230, 30, 60]), v(0, 65535, 0, [20, 90, 230]), v(0, 0, 65535, [40, 200, 80]), v(2, 65535, 65535, [250, 220, 0]));
  r.Shading = { S: ctx.register(ctx.flateStream(data, { ShadingType: 4, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 16, BitsPerComponent: 8, BitsPerFlag: 8, Decode: meshDec })) };
  return '/S sh'; });
await make('mesh5-lattice', (ctx, r) => {
  const v = (x, y, c) => [...u16(x), ...u16(y), ...c];
  const data = bytes(v(0, 0, [230, 30, 60]), v(65535, 0, [20, 90, 230]), v(0, 65535, [40, 200, 80]), v(65535, 65535, [250, 220, 0]));
  r.Shading = { S: ctx.register(ctx.flateStream(data, { ShadingType: 5, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 16, BitsPerComponent: 8, VerticesPerRow: 2, Decode: meshDec })) };
  return '/S sh'; });
const patch = (n) => {   // n control points around a square, then 4 corner colours
  const pts = n === 12 ? [[0, 0], [0, 1 / 3], [0, 2 / 3], [0, 1], [1 / 3, 1], [2 / 3, 1], [1, 1], [1, 2 / 3], [1, 1 / 3], [1, 0], [2 / 3, 0], [1 / 3, 0]]
    : [[0, 0], [0, 1 / 3], [0, 2 / 3], [0, 1], [1 / 3, 1], [2 / 3, 1], [1, 1], [1, 2 / 3], [1, 1 / 3], [1, 0], [2 / 3, 0], [1 / 3, 0], [1 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3], [2 / 3, 1 / 3]];
  return bytes(0, pts.map(([x, y]) => [...u16(Math.round(x * 65535)), ...u16(Math.round(y * 65535))]), [230, 30, 60], [20, 90, 230], [40, 200, 80], [250, 220, 0]);
};
await make('mesh6-coons', (ctx, r) => { r.Shading = { S: ctx.register(ctx.flateStream(patch(12), { ShadingType: 6, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 16, BitsPerComponent: 8, BitsPerFlag: 8, Decode: meshDec })) }; return '/S sh'; });
await make('mesh7-tensor', (ctx, r) => { r.Shading = { S: ctx.register(ctx.flateStream(patch(16), { ShadingType: 7, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 16, BitsPerComponent: 8, BitsPerFlag: 8, Decode: meshDec })) }; return '/S sh'; });
await make('mesh4-with-function', (ctx, r) => {
  const v = (f, x, y, t) => [f, ...u16(x), ...u16(y), t];
  const data = bytes(v(0, 0, 0, 0), v(0, 65535, 0, 128), v(0, 0, 65535, 255));
  r.Shading = { S: ctx.register(ctx.flateStream(data, { ShadingType: 4, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 16, BitsPerComponent: 8, BitsPerFlag: 8,
    Decode: [0, 200, 0, 200, 0, 1], Function: fn2(ctx, [0.9, 0.1, 0.3], [0.1, 0.4, 0.9]) })) };
  return '/S sh'; });
await make('lab-gradient', (ctx, r) => {
  const lab = ctx.obj([PDFName.of('Lab'), ctx.obj({ WhitePoint: [0.9642, 1, 0.8249], Range: [-128, 127, -128, 127] })]);
  r.Shading = { S: axial(ctx, lab, ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [60, 70, 50], C1: [50, 10, -60], N: 1 })) }; return '/S sh'; });
await make('spot-rgb-alternate', (ctx, r) => {
  r.ColorSpace = { CS0: ctx.obj([PDFName.of('Separation'), PDFName.of('Brand Blue'), PDFName.of('DeviceRGB'), fn2(ctx, [1, 1, 1], [0.05, 0.3, 0.75])]) };
  return '/CS0 cs 1 scn 20 20 160 160 re f'; });
await make('devicen-rgb-alternate', (ctx, r) => {
  r.ColorSpace = { CS0: ctx.obj([PDFName.of('DeviceN'), [PDFName.of('Teal'), PDFName.of('Coral')], PDFName.of('DeviceRGB'),
    ps(ctx, '{ 2 copy 0.2 mul exch 0.8 mul add 1 exch sub 3 1 roll 0.5 mul exch 0.3 mul add 1 exch sub exch dup 0.4 mul 1 exch sub }', [0, 1, 0, 1], [0, 1, 0, 1, 0, 1])]) };
  return '/CS0 cs 0.8 0.5 scn 20 20 160 160 re f'; });
await make('uncoloured-pattern-rgb', (ctx, r) => {
  const tile = ctx.register(ctx.flateStream('0 0 10 10 re f', { PatternType: 1, PaintType: 2, TilingType: 1, BBox: [0, 0, 20, 20], XStep: 20, YStep: 20, Resources: {} }));
  r.Pattern = { P1: tile }; r.ColorSpace = { PCS: ctx.obj([PDFName.of('Pattern'), PDFName.of('DeviceRGB')]) };
  return '/PCS cs 0.85 0.2 0.3 /P1 scn 0 0 200 200 re f'; });
await make('coloured-pattern-rgb', (ctx, r) => {
  const tile = ctx.register(ctx.flateStream('0.1 0.5 0.9 rg 0 0 10 10 re f 0.95 0.75 0.1 rg 10 10 10 10 re f', { PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 20, 20], XStep: 20, YStep: 20, Resources: {} }));
  r.Pattern = { P1: tile }; return '/Pattern cs /P1 scn 0 0 200 200 re f'; });
await make('annotation-rgb', (ctx, r, doc, page) => {
  const ap = ctx.register(ctx.flateStream('0.9 0.2 0.2 rg 0 0 60 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 20], Resources: {} }));
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [20, 20, 80, 40], C: [0.9, 0.2, 0.2], IC: [0.2, 0.6, 0.9], AP: { N: ap } })]));
  return '0.2 0.4 0.8 rg 100 100 50 50 re f'; });
await make('luminosity-mask-rgb', (ctx, r) => {
  const g = ctx.register(ctx.flateStream('1 1 1 rg 0 0 200 100 re f 0.3 0.3 0.3 rg 0 100 200 100 re f',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Group: { S: 'Transparency', CS: 'DeviceRGB' }, Resources: {} }));
  r.ExtGState = { M: ctx.obj({ SMask: { S: 'Luminosity', G: g } }) };
  return '/M gs 0.1 0.5 0.3 rg 0 0 200 200 re f'; });
await make('inline-image-named-cs', (ctx, r) => {
  r.ColorSpace = { CS0: ctx.obj([PDFName.of('ICCBased'), icc(ctx)]) };
  const px = '00FF00FF000000FFFF0000FF';
  return `q 200 0 0 200 0 0 cm BI /W 2 /H 2 /CS /CS0 /BPC 8 /F /AHx ID ${px}> EI Q`; });
await make('sh-in-nested-form', (ctx, r) => {
  const sh = axial(ctx, 'DeviceRGB', fn2(ctx, [0.9, 0.5, 0.1], [0.2, 0.2, 0.8]));
  const inner = ctx.register(ctx.flateStream('/S sh', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Resources: { Shading: { S: sh } } }));
  const outer = ctx.register(ctx.flateStream('/I Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Resources: { XObject: { I: inner } } }));
  r.XObject = { O: outer }; return '/O Do'; });
await make('image-16bit-rgb', (ctx, r) => {
  const px = bytes([u16(60000), u16(8000), u16(12000)], [u16(6000), u16(30000), u16(60000)], [u16(50000), u16(50000), u16(2000)], [u16(2000), u16(40000), u16(20000)]);
  r.XObject = { I: ctx.register(ctx.flateStream(px, { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 16 })) };
  return 'q 200 0 0 200 0 0 cm /I Do Q'; });
await make('image-lzw-rgb', (ctx, r) => {   // stored uncompressed, but declared through the RunLength filter
  const px = bytes(230, 40, 50, 30, 90, 230, 240, 200, 20, 20, 160, 90), rl = bytes(px.length - 1, ...px, 128);
  const st = ctx.stream(rl, { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'RunLengthDecode' });
  r.XObject = { I: ctx.register(st) }; return 'q 200 0 0 200 0 0 cm /I Do Q'; });
await make('calrgb-fill', (ctx, r) => {
  r.ColorSpace = { CS0: ctx.obj([PDFName.of('CalRGB'), ctx.obj({ WhitePoint: [0.9505, 1, 1.089], Gamma: [2.2, 2.2, 2.2] })]) };
  return '/CS0 cs 0.85 0.25 0.3 scn 20 20 160 160 re f'; });
await make('text-rgb-stroke', (ctx, r, doc) => {
  r.Font = { F: ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }) };
  return 'BT /F 48 Tf 2 Tr 0.9 0.3 0.1 RG 0.1 0.4 0.9 rg 20 80 Td (Ink) Tj ET'; });
console.log('wrote', fs.readdirSync(out).length, 'fixtures to', out);
