// Loads the browser engine into Node for tests.
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');
global.CMYK = {};
for (const f of ['src/color.js', 'src/luts/coated.js', 'src/luts/coated51.js', 'src/luts/uncoated.js'])
  vm.runInThisContext(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f });
module.exports = global.CMYK;
