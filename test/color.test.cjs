const C = require('./load.cjs'), fs = require('fs'), path = require('path');
let fail = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fail++; };
for (const id of ['coated', 'coated51', 'uncoated']) {
  const p = C.profile(id), v = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors', id + '.json')));
  // 1. sRGB -> CMYK vs lcms, judged by printed colour (Lab) difference, not raw numbers
  let maxCh = 0, dEs = [];
  v.rgb.forEach((rgb, i) => {
    const mine = C.rgbToCmyk(p, ...rgb), ref = v.rgb_cmyk[i];
    maxCh = Math.max(maxCh, ...mine.map((x, k) => Math.abs(x - ref[k])));
    dEs.push(C.deltaE(C.cmykToLab(p, ...mine), C.cmykToLab(p, ...ref)));
  });
  dEs.sort((a, b) => a - b);
  check(dEs[Math.floor(dEs.length * 0.99)] < 1.0, `${id}: RGB->CMYK vs lcms, printed dE 99th pct ${dEs[Math.floor(dEs.length * .99)].toFixed(2)}, max ${dEs.at(-1).toFixed(2)}, max channel diff ${maxCh.toFixed(1)}/255`);
  // 2. CMYK -> Lab interpolation vs full-precision profile
  let e = v.cmyk.map((c, i) => C.deltaE(C.cmykToLab(p, ...c), v.cmyk_lab[i])).sort((a, b) => a - b);
  check(e[Math.floor(e.length * .99)] < 1.0, `${id}: CMYK->Lab interpolation, dE mean ${(e.reduce((a, b) => a + b) / e.length).toFixed(2)}, 99th pct ${e[Math.floor(e.length * .99)].toFixed(2)}, max ${e.at(-1).toFixed(2)}`);
  // 2b. no bad spots: every node of the sRGB table prints close to what its neighbours suggest
  const N = p.rgbGrid, node = (r, g, b) => C.cmykToLab(p, ...p.rgb2cmyk.subarray(((r * N + g) * N + b) * 4, ((r * N + g) * N + b) * 4 + 4));
  let bump = 0, where = '';
  for (let r = 0; r < N; r++) for (let g = 0; g < N; g++) for (let b = 0; b < N; b++) for (let ax = 0; ax < 3; ax++) {
    const q = [r, g, b]; if (!q[ax] || q[ax] === N - 1) continue;
    const lo = q.slice(), hi = q.slice(); lo[ax]--; hi[ax]++;
    const A = node(...lo), B = node(...hi), d = C.deltaE(node(r, g, b), A.map((v, i) => (v + B[i]) / 2));
    if (d > bump) { bump = d; where = q.map(v => Math.round(v * 255 / (N - 1))).join(','); }
  }
  check(bump < 4, `${id}: no bad spots in the colour table, largest bump ${bump.toFixed(2)} dE at rgb ${where}`);
  // 3. sRGB -> Lab
  let s = Math.max(...v.rgb.map((c, i) => C.deltaE(C.srgbToLab(...c), v.rgb_lab[i])));
  check(s < 0.05, `${id}: sRGB->Lab max dE ${s.toFixed(3)}`);
  // 4. flat colours: nearest printable never worse than the plain profile conversion
  let worse = 0, gain = [], lab = [0, 0, 0];
  v.rgb.slice(0, 400).concat([[91, 47, 201], [255, 0, 0], [0, 0, 255], [0, 255, 0], [255, 0, 255]]).forEach(rgb => {
    const t = C.bpcTarget(p, C.srgbToLab(...rgb)), plain = C.rgbToCmyk(p, ...rgb), f = C.flatColour(p, ...rgb, 'area');
    const d0 = C.deltaE(t, C.cmykToLab(p, ...plain));
    if (!C.isNeutral(...rgb)) { if (f.dE > d0 + 0.05) worse++; gain.push(d0 - f.dE); }
  });
  check(worse === 0, `${id}: nearest-printable never worse than profile (${worse} worse), mean gain ${(gain.reduce((a, b) => a + b) / gain.length).toFixed(2)} dE, best gain ${Math.max(...gain).toFixed(1)}`);
  const pu = C.flatColour(p, 91, 47, 201, 'area'), pl = C.rgbToCmyk(p, 91, 47, 201);
  console.log(`     ${id}: purple #5B2FC9 profile ${pl.map(x => Math.round(x / 2.55))} dE ${C.deltaE(C.bpcTarget(p, C.srgbToLab(91, 47, 201)), C.cmykToLab(p, ...pl)).toFixed(1)} -> ${pu.how} ${pu.cmyk.map(x => Math.round(x * 100))} dE ${pu.dE.toFixed(1)}`);
  const rd = C.flatColour(p, 212, 42, 20, 'area'); console.log(`     ${id}: Mosaic red -> ${rd.how} ${rd.cmyk.map(x => Math.round(x * 100))} dE ${rd.dE.toFixed(1)}`);
  // 5. greys: text black is 100% K only; area black is rich; mid greys black-only
  // black point compensation: in-gamut colours must need no search (profile result already on target)
  const dk = C.flatColour(p, 23, 38, 27, 'area'); check(dk.how === 'profile', `${id}: dark in-gamut green stays on profile result (${dk.how}, dE ${dk.dE.toFixed(2)})`);
  const tb = C.flatColour(p, 0, 0, 0, 'text').cmyk, ab = C.flatColour(p, 0, 0, 0, 'area').cmyk, mg = C.flatColour(p, 128, 128, 128, 'area').cmyk;
  check(tb.join() === '0,0,0,1' && ab[0] > 0 && ab[3] > 0.5 && mg[0] === 0 && mg[1] === 0 && mg[2] === 0, `${id}: greys text ${tb} | area black ${ab.map(x => Math.round(x * 100))} | mid grey ${mg.map(x => Math.round(x * 100))}`);
}
console.log(fail ? `${fail} FAILED` : 'ALL PASSED'); process.exit(fail ? 1 : 0);
