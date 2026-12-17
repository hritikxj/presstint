// Convert generated fixtures; report audit + what the converter did. Renders are compared in score_fixtures.py.
import C from './node-env.mjs'; import fs from 'fs';
fs.mkdirSync('test/out/fxc', { recursive: true });
for (const f of fs.readdirSync('test/out/fx').filter((x) => x.endsWith('.pdf')).sort()) {
  try {
    const { bytes, report: r } = await C.convertPdf(new Uint8Array(fs.readFileSync('test/out/fx/' + f)), 'coated');
    fs.writeFileSync('test/out/fxc/' + f, bytes);
    console.log(f.padEnd(16), `clean ${r.clean} | colours ${r.colours} nearest ${r.nearest.length} imgs ${r.images} shadings ${r.shadings} inline ${r.inlineImages} | audit ${r.audit.total} | unsup [${r.unsupported.join('; ')}] | warn [${r.warnings.join('; ')}]`);
  } catch (e) { console.log(f, 'ERROR', e.stack.split('\n').slice(0, 3).join(' ')); }
}
