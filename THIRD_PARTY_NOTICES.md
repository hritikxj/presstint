# Third-party components

- **pdf-lib** 1.17.1, MIT License, (c) Andrew Dillon. https://github.com/Hopding/pdf-lib
- **pdf.js** (pdfjs-dist) 6.5.438, Apache License 2.0, (c) Mozilla Foundation. https://github.com/mozilla/pdf.js
- **Press measurements**: characterisation data FOGRA39, FOGRA51 and FOGRA52 by Fogra Research Institute for Media
  Technologies (https://fogra.org). Used to build the profiles in `src/profiles/`; the data files are not included.
  Fogra does not endorse this project.

- **lcms-wasm** 1.0.5 by Matt DesLauriers and **Little CMS** by Marti Maria Saguer, MIT.
  See `src/vendor/lcms/LICENSE.md` and `src/vendor/lcms/LICENSE-lcms.txt`.
- PDF.js offline image decoders include OpenJPEG and JBIG2. The build embeds their notices from
  `pdfjs-dist/wasm/LICENSE_*` in the HTML alongside the Little CMS notices.
