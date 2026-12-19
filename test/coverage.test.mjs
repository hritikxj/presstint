// Every fixture from test/fixtures/make_pdf_fixtures.mjs must convert cleanly: no RGB left, nothing reported as
// unsupported, and the printed result must look like the original (Ghostscript render, CIEDE2000 on the pixels).
// Usage: node test/coverage.test.mjs            (needs Ghostscript `gs` for the look check; skipped without it)
import C from './node-env.mjs'; import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dir = path.join(root, 'test/out/fx2');
execFileSync('node', [path.join(root, 'test/fixtures/make_pdf_fixtures.mjs'), dir]);
let gs = true; try { execFileSync('gs', ['-v']); } catch { gs = false; }
// render to raw pixels: the original as sRGB, the converted file as plain ink values (no colour management involved)
const render = (file, cmyk) => {
  const o = file.replace(/\.pdf$/, cmyk ? '.cmyk.pam' : '.rgb.pam');
  execFileSync('gs', ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=' + (cmyk ? 'pamcmyk32' : 'ppmraw'), '-r36', '-dTextAlphaBits=1', '-dGraphicsAlphaBits=1', '-o', o, file]);
  const b = fs.readFileSync(o), head = b.subarray(0, 200).toString('latin1');
  const end = cmyk ? head.indexOf('ENDHDR\n') + 7 : (() => { let at = 0, n = 0; while (n < 4) { while (/\s/.test(head[at])) at++; if (head[at] === '#') { at = head.indexOf('\n', at); continue; } while (!/\s/.test(head[at])) at++; n++; } return at + 1; })();
  return b.subarray(end);
};
const profile = path.join(root, 'src/profiles/coated.icc');
let fail = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.pdf') && !x.includes('.out.')).sort()) {
  const src = path.join(dir, f), { bytes, report: r } = await C.convertPdf(new Uint8Array(fs.readFileSync(src)), 'coated');
  const outFile = src.replace(/\.pdf$/, '.out.pdf'); fs.writeFileSync(outFile, bytes);
  const after = C.auditPdf(await PDFLib.PDFDocument.load(bytes, { updateMetadata: false }));
  let look = '';
  if (gs) {
    // compare the converted file's print simulation with what Presstint predicts for the original's screen colours,
    // so colours that ink simply can't reach don't count as errors
    // what the original's screen colours should become (Presstint's own table), against the ink actually in the file
    const a = render(src), b = render(outFile, true), p = C.profile('coated'), m = Math.min(a.length / 3, b.length / 4) | 0, cm = [0, 0, 0, 0];
    let sum = 0, n = 0, worst = 0;
    for (let i = 0; i < m; i++) {
      const R = a[3 * i], G = a[3 * i + 1], B = a[3 * i + 2];
      if (C.isNeutral(R, G, B)) { const v = Math.round((R + G + B) / 3) * 4; for (let k = 0; k < 4; k++) cm[k] = p.grey[v + k]; } else C.rgbToCmyk(p, R, G, B, cm);
      const d = C.deltaE(C.cmykToLab(p, ...cm), C.cmykToLab(p, b[4 * i], b[4 * i + 1], b[4 * i + 2], b[4 * i + 3]));
      sum += d; n++; worst = Math.max(worst, d);
    }
    look = (sum / n).toFixed(2);
    r.look = sum / n;
  }
  // mesh gradients blend between their points in CMYK after conversion (as in Illustrator), so only their points match exactly
  // the "Already CMYK" label: every fixture changes something, and converting the result again changes nothing
  const changed = (x) => !!(x.colours || x.images || x.shadings || x.other || x.groups || x.masksToClips);
  const again = (await C.convertPdf(bytes, 'coated')).report;
  const counted = changed(r) && !changed(again);
  const ok = counted && r.clean && after.total === 0 && (!gs || r.look < (f.startsWith('mesh') ? 10 : 3));
  if (!ok) fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + f.padEnd(30) + ` clean ${r.clean} | RGB left ${after.total} | look change ${look} dE` + (counted ? '' : ' | conversions miscounted') + (r.unsupported.length ? ' | unsupported: ' + r.unsupported.join('; ') : ''));
}
console.log(fail ? `${fail} FAILED` : 'COVERAGE PASS'); process.exit(fail ? 1 : 0);
